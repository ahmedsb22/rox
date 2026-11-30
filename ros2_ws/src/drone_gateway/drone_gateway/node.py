"""Kestrel ROS 2 gateway.

Plays three roles:
  1. Subscribes to PX4 uORB topics exposed over uXRCE-DDS and assembles the
     dashboard telemetry frame.
  2. Executes dashboard commands: arm/mode changes, Offboard waypoint missions
     and PX4-native RTL/Land.
  3. Owns the WebSocket transport so the Node hub stays ROS-agnostic.

Design notes:
  - Offboard setpoints are streamed at 20 Hz for at least one second before
    requesting Offboard mode; PX4 rejects the switch otherwise.
  - The mission owner is the dashboard. If no dashboard message arrives for
    `dashboard_timeout_s` while a mission runs, the gateway commands RTL.
  - Mission targets are computed relative to the current global/local position
    pair, so they do not depend on the EKF origin.
"""

from __future__ import annotations

import json
import math
import queue
import threading
import time
from collections import deque
from typing import Any, Deque, Dict, Optional

import rclpy
from rclpy.executors import ExternalShutdownException
from rclpy.node import Node
from rclpy.qos import DurabilityPolicy, HistoryPolicy, QoSProfile, ReliabilityPolicy

from px4_msgs.msg import (
    BatteryStatus,
    HomePosition,
    OffboardControlMode,
    TrajectorySetpoint,
    VehicleAttitude,
    VehicleCommand,
    VehicleCommandAck,
    VehicleGlobalPosition,
    VehicleLandDetected,
    VehicleLocalPosition,
    VehicleStatus,
)

from . import topics
from .model import (
    ARMING_STATE_ARMED,
    PX4_CUSTOM_MAIN_MODE_AUTO,
    PX4_CUSTOM_MAIN_MODE_OFFBOARD,
    PX4_CUSTOM_SUB_MODE_AUTO_LAND,
    PX4_CUSTOM_SUB_MODE_AUTO_LOITER,
    PX4_CUSTOM_SUB_MODE_AUTO_RTL,
    PX4_CUSTOM_SUB_MODE_AUTO_TAKEOFF,
    VEHICLE_CMD_COMPONENT_ARM_DISARM,
    VEHICLE_CMD_DO_FLIGHTTERMINATION,
    VEHICLE_CMD_DO_SET_MODE,
    VEHICLE_CMD_NAV_LAND,
    VEHICLE_CMD_NAV_RETURN_TO_LAUNCH,
    VEHICLE_CMD_NAV_TAKEOFF,
    MissionFollower,
    TelemetryAssembler,
    clamp,
    custom_mode,
    latlon_offset,
    wrap180,
    wrap360,
)
from .ws_server import GatewayWebSocket

try:  # PX4 main renamed this topic.
    from px4_msgs.msg import VehicleGnss
except ImportError:  # pragma: no cover - depends on the px4_msgs branch
    VehicleGnss = None
try:  # older px4_msgs trees
    from px4_msgs.msg import VehicleGpsPosition
except ImportError:  # pragma: no cover
    VehicleGpsPosition = None
try:
    from px4_msgs.msg import EstimatorStatusFlags
except ImportError:  # pragma: no cover
    EstimatorStatusFlags = None
try:
    from drone_msgs.msg import GatewayHealth
except ImportError:  # pragma: no cover - package built separately
    GatewayHealth = None

COMMAND_ACK_TEXT = {
    0: "Accepted",
    1: "Temporarily rejected",
    2: "Denied",
    3: "Unsupported",
    4: "Failed",
    5: "In progress",
    6: "Cancelled",
}

MODE_BY_NAME = {
    "POSCTL": (3, 0),
    "ALTCTL": (2, 0),
    "AUTO_LOITER": (PX4_CUSTOM_MAIN_MODE_AUTO, PX4_CUSTOM_SUB_MODE_AUTO_LOITER),
    "AUTO_MISSION": (PX4_CUSTOM_MAIN_MODE_AUTO, 4),
    "OFFBOARD": (PX4_CUSTOM_MAIN_MODE_OFFBOARD, 0),
}


class DroneGateway(Node):
    def __init__(self) -> None:
        super().__init__("kestrel_gateway")
        self.declare_parameter("ws_host", "0.0.0.0")
        self.declare_parameter("ws_port", 8765)
        self.declare_parameter("telemetry_hz", 10.0)
        self.declare_parameter("control_hz", 20.0)
        self.declare_parameter("dashboard_timeout_s", 12.0)

        self._lock = threading.RLock()
        self._assembler = TelemetryAssembler()
        self._follower = MissionFollower()
        self._commands: "queue.Queue[Dict[str, Any]]" = queue.Queue(maxsize=200)
        self._outbox: list = []
        self._client_count = 0
        self._last_client_at = 0.0
        self._stream_offboard = False
        self._offboard_since = 0.0
        self._last_mode_request = 0.0
        self._offboard_requested_at = 0.0
        self._offboard_engaged = False
        self._mission_active = False
        self._goto: Optional[Dict[str, float]] = None
        self._telemetry_times: Deque[float] = deque(maxlen=200)
        self._ws: Optional[GatewayWebSocket] = None
        self._resolved: Dict[str, str] = {}
        self._subscribed_keys: set = set()
        self._required_ready = False
        self._discovery_timer = None

        qos = QoSProfile(
            history=HistoryPolicy.KEEP_LAST,
            depth=1,
            reliability=ReliabilityPolicy.BEST_EFFORT,
            durability=DurabilityPolicy.VOLATILE,
        )
        self._qos = qos
        self._offboard_pub = self.create_publisher(
            OffboardControlMode, "/fmu/in/offboard_control_mode", qos
        )
        self._setpoint_pub = self.create_publisher(
            TrajectorySetpoint, "/fmu/in/trajectory_setpoint", qos
        )
        self._command_pub = self.create_publisher(
            VehicleCommand, "/fmu/in/vehicle_command", qos
        )
        self._health_pub = (
            self.create_publisher(GatewayHealth, "/drone/gateway_health", 10)
            if GatewayHealth
            else None
        )

        self._subscriptions = []
        available = topics.discover(self)
        self._resolved = topics.resolve(available)
        self._subscribe_px4(self._resolved)
        missing_required = [key for key in topics.REQUIRED if key not in self._resolved]
        if missing_required:
            self.get_logger().warn(
                "Waiting for PX4 topics: "
                + ", ".join(topics.TOPIC_CANDIDATES[key][0] for key in missing_required)
                + ". Is PX4 SITL running and MicroXRCEAgent connected? The gateway keeps retrying."
            )
            self._discovery_timer = self.create_timer(5.0, self._retry_discovery)
        else:
            self._required_ready = True
            self.get_logger().info(
                "PX4 connected over uXRCE-DDS: "
                + ", ".join(sorted(self._resolved.values()))
            )

        control_hz = float(self.get_parameter("control_hz").value)
        self.create_timer(1.0 / max(5.0, control_hz), self._control_loop)
        self.create_timer(1.0, self._publish_health)

    # ------------------------------------------------------------------
    # PX4 plumbing
    # ------------------------------------------------------------------
    def _subscribe_px4(self, resolved: Dict[str, str]) -> None:
        subscriptions = [
            ("local", VehicleLocalPosition),
            ("global_position", VehicleGlobalPosition),
            ("attitude", VehicleAttitude),
            ("status", VehicleStatus),
            ("battery", BatteryStatus),
            ("home", HomePosition),
            ("land_detected", VehicleLandDetected),
        ]
        if "gnss" in resolved:
            gnss_type = VehicleGnss if VehicleGnss is not None else VehicleGpsPosition
            if gnss_type is not None:
                subscriptions.append(("gnss", gnss_type))
        if "ekf_flags" in resolved and EstimatorStatusFlags is not None:
            subscriptions.append(("ekf_flags", EstimatorStatusFlags))

        for key, message_type in subscriptions:
            topic = resolved.get(key)
            if not topic or key in self._subscribed_keys:
                continue
            self._subscriptions.append(
                self.create_subscription(
                    message_type, topic, self._make_callback(key), self._qos
                )
            )
            self._subscribed_keys.add(key)

        if "command_ack" in resolved and "command_ack" not in self._subscribed_keys:
            self._subscriptions.append(
                self.create_subscription(
                    VehicleCommandAck,
                    resolved["command_ack"],
                    self._on_command_ack,
                    self._qos,
                )
            )
            self._subscribed_keys.add("command_ack")

    def _retry_discovery(self) -> None:
        """Subscribe late: PX4 may finish booting after the gateway starts."""
        if self._required_ready:
            return
        available = topics.discover(self, timeout_s=0.2)
        self._resolved.update(topics.resolve(available))
        self._subscribe_px4(self._resolved)
        missing = [key for key in topics.REQUIRED if key not in self._resolved]
        if not missing:
            self._required_ready = True
            self.get_logger().info(
                "PX4 connected over uXRCE-DDS: "
                + ", ".join(sorted(self._resolved.values()))
            )
            if self._discovery_timer is not None:
                self._discovery_timer.cancel()
                self._discovery_timer = None
        else:
            self.get_logger().warn(
                "Still waiting for PX4 topics: "
                + ", ".join(topics.TOPIC_CANDIDATES[key][0] for key in missing),
                throttle_duration_sec=20,
            )

    def _make_callback(self, key: str):
        def callback(message) -> None:
            self._on_px4(key, message)

        return callback

    def _on_px4(self, key: str, message) -> None:
        with self._lock:
            self._assembler.update(key, message)
        if key == "status":
            self._check_mode_transition(message)

    def _check_mode_transition(self, status) -> None:
        nav_state = int(getattr(status, "nav_state", 0))
        was_engaged = self._offboard_engaged
        if nav_state == 14:
            # Only treat Offboard as ours when we are actively streaming setpoints.
            self._offboard_engaged = self._stream_offboard
            return
        if not was_engaged:
            return
        self._offboard_engaged = False
        if self._mission_active:
            self._mission_active = False
            self._follower.stop()
            self._stream_offboard = False
            self._event(
                "warning",
                "gateway.offboard-lost",
                "Offboard mode ended",
                "PX4 left Offboard mode; the mission was stopped. Check the flight mode and failsafes.",
            )

    def _on_command_ack(self, message) -> None:
        result = int(getattr(message, "result", -1))
        command = int(getattr(message, "command", 0))
        severity = "info" if result == 0 else "warning"
        self._event(
            severity,
            "px4.command-ack",
            f"PX4 command {command}: {COMMAND_ACK_TEXT.get(result, f'result {result}')}",
            "",
        )

    def _now_us(self) -> int:
        return int(self.get_clock().now().nanoseconds // 1000)

    def _send_vehicle_command(self, command: int, **params: float) -> None:
        message = VehicleCommand()
        message.timestamp = self._now_us()
        message.command = int(command)
        message.target_system = 1
        message.target_component = 1
        message.source_system = 1
        message.source_component = 1
        message.from_external = True
        for name, value in params.items():
            setattr(message, name, float(value))
        self._command_pub.publish(message)

    def _send_mode(self, main_mode: int, sub_mode: int = 0) -> None:
        self._send_vehicle_command(
            VEHICLE_CMD_DO_SET_MODE, param1=1.0, param2=float(custom_mode(main_mode, sub_mode))
        )

    def _publish_setpoint(self, target: Dict[str, float]) -> None:
        mode = OffboardControlMode()
        mode.timestamp = self._now_us()
        mode.position = True
        mode.velocity = False
        mode.acceleration = False
        mode.attitude = False
        mode.body_rate = False
        mode.thrust_and_torque = False
        mode.direct_actuator = False
        self._offboard_pub.publish(mode)

        setpoint = TrajectorySetpoint()
        setpoint.timestamp = self._now_us()
        setpoint.position = [
            float(target["n"]),
            float(target["e"]),
            float(target["d"]),
        ]
        nan = float("nan")
        setpoint.velocity = [nan, nan, nan]
        setpoint.acceleration = [nan, nan, nan]
        setpoint.jerk = [nan, nan, nan]
        setpoint.yaw = float(wrap180(float(target.get("yaw", 0.0))))
        setpoint.yawspeed = nan
        self._setpoint_pub.publish(setpoint)

    def _current_yaw(self) -> float:
        return math.radians(self._assembler.heading())

    def _local_hold_target(self) -> Optional[Dict[str, float]]:
        local = self._assembler.local
        if local is None:
            return None
        return {
            "n": float(local.x),
            "e": float(local.y),
            "d": float(local.z),
            "yaw": self._current_yaw(),
            "speed": 0.0,
        }

    def _current_target(self, now_s: float) -> Optional[Dict[str, float]]:
        local = self._assembler.local
        global_position = self._assembler.global_position
        if self._follower.active:
            target = self._follower.target(
                now_s, local, global_position, self._current_yaw()
            )
            if target is None and self._follower.state == "done":
                self._finish_mission()
            return target

        if self._goto and local is not None and global_position is not None:
            lat = getattr(global_position, "lat", None)
            lon = getattr(global_position, "lon", None)
            if lat is not None and lon is not None:
                dn, de = latlon_offset(lat, lon, self._goto["lat"], self._goto["lon"])
                north = float(local.x) + dn
                east = float(local.y) + de
                if math.hypot(dn, de) < 2.5:
                    return {
                        "n": north,
                        "e": east,
                        "d": -self._goto["altRel"],
                        "yaw": self._current_yaw(),
                        "speed": 0.0,
                    }
                return {
                    "n": north,
                    "e": east,
                    "d": -self._goto["altRel"],
                    "yaw": wrap180(math.atan2(de, dn)),
                    "speed": 8.0,
                }
        return self._local_hold_target()

    # ------------------------------------------------------------------
    # Control loop
    # ------------------------------------------------------------------
    def _control_loop(self) -> None:
        self._drain_commands()
        now_s = time.time()

        status = self._assembler.status
        nav_state = int(getattr(status, "nav_state", 0)) if status is not None else 0

        if self._offboard_engaged and nav_state == 14:
            target = self._current_target(now_s)
            if target is not None and target.get("land"):
                self._send_vehicle_command(VEHICLE_CMD_NAV_LAND)
                self._event(
                    "info",
                    "gateway.land",
                    "Landing at mission item",
                    "Handing the final descent to PX4's land controller.",
                )
                self._stop_stream()
                self._mission_active = False
                self._goto = None
            elif target is not None:
                self._publish_setpoint(target)
        elif self._stream_offboard:
            target = self._current_target(now_s) or self._local_hold_target()
            if target is not None:
                self._publish_setpoint(target)
            if now_s - self._offboard_since > 1.0:
                if now_s - self._last_mode_request > 1.0:
                    self._send_mode(PX4_CUSTOM_MAIN_MODE_OFFBOARD)
                    self._last_mode_request = now_s
                    if not self._offboard_requested_at:
                        self._offboard_requested_at = now_s
                if (
                    self._offboard_requested_at
                    and now_s - self._offboard_requested_at > 6.0
                ):
                    self._event(
                        "warning",
                        "gateway.offboard-timeout",
                        "Offboard mode not granted",
                        "PX4 refused Offboard. Verify the vehicle is armed, preflight checks pass and the agent is connected.",
                    )
                    self._mission_active = False
                    self._follower.stop()
                    self._goto = None
                    self._stop_stream()

        self._check_dashboard_watchdog(now_s)

    def _check_dashboard_watchdog(self, now_s: float) -> None:
        timeout = float(self.get_parameter("dashboard_timeout_s").value)
        if not self._mission_active:
            return
        if self._client_count == 0:
            return
        if now_s - self._last_client_at <= timeout:
            return
        self._event(
            "critical",
            "gateway.dashboard-lost",
            "Dashboard link lost during mission",
            "Returning to launch because the mission owner stopped responding.",
        )
        self._send_vehicle_command(VEHICLE_CMD_NAV_RETURN_TO_LAUNCH)
        self._mission_active = False
        self._follower.stop()
        self._goto = None
        self._stop_stream()

    def _start_stream(self) -> None:
        self._stream_offboard = True
        self._offboard_since = time.time()
        self._offboard_requested_at = 0.0
        self._last_mode_request = 0.0
        self._offboard_engaged = False

    def _stop_stream(self) -> None:
        self._stream_offboard = False
        self._offboard_since = 0.0
        self._offboard_requested_at = 0.0
        self._last_mode_request = 0.0
        self._offboard_engaged = False

    def _finish_mission(self) -> None:
        self._mission_active = False
        self._follower.stop()
        self._stop_stream()
        self._send_mode(PX4_CUSTOM_MAIN_MODE_AUTO, PX4_CUSTOM_SUB_MODE_AUTO_LOITER)
        self._event(
            "info",
            "gateway.mission-complete",
            "Mission complete",
            "Holding position in PX4 Loiter mode.",
        )

    # ------------------------------------------------------------------
    # Dashboard commands
    # ------------------------------------------------------------------
    def submit(self, message: Dict[str, Any]) -> None:
        try:
            self._commands.put_nowait(message)
        except queue.Full:  # pragma: no cover - only under command flooding
            self._event("warning", "gateway.busy", "Command queue full", "Command dropped.")

    def _drain_commands(self) -> None:
        while True:
            try:
                message = self._commands.get_nowait()
            except queue.Empty:
                return
            try:
                self._handle(message)
            except Exception as error:  # noqa: BLE001 - never kill the timer
                self.get_logger().error(f"Command failed: {error}")
                self._ack(
                    message.get("id"),
                    {
                        "ok": False,
                        "error": {"code": "gateway-error", "message": str(error)},
                    },
                )

    def _handle(self, message: Dict[str, Any]) -> None:
        message_type = message.get("t")
        identifier = message.get("id")

        # The hub's liveness traffic is answered by the WebSocket layer.
        if message_type in ("hello", "ping", "pong"):
            return

        if message_type == "mission.set":
            mission = message.get("mission")
            if self._follower.set_mission(mission):
                self._ack(identifier, {"ok": True, "detail": "Mission stored."})
            else:
                self._ack(
                    identifier,
                    {
                        "ok": False,
                        "error": {"code": "invalid-mission", "message": "Mission has no usable waypoints."},
                    },
                )
            return

        if message_type != "cmd":
            self._ack(
                identifier,
                {
                    "ok": False,
                    "error": {"code": "unsupported", "message": f"Unsupported message '{message_type}'."},
                },
            )
            return

        action = message.get("action")
        params = message.get("params") or {}
        result = self._execute(action, params)
        self._ack(identifier, result)

    def _execute(self, action: str, params: Dict[str, Any]) -> Dict[str, Any]:
        status = self._assembler.status
        armed = bool(status and getattr(status, "arming_state", 0) == ARMING_STATE_ARMED)
        home = self._assembler.home
        global_position = self._assembler.global_position

        if action == "arm":
            self._send_vehicle_command(VEHICLE_CMD_COMPONENT_ARM_DISARM, param1=1.0)
            return {"ok": True, "detail": "Arm request sent to PX4."}

        if action == "disarm":
            self._send_vehicle_command(VEHICLE_CMD_COMPONENT_ARM_DISARM, param1=0.0)
            return {"ok": True, "detail": "Disarm request sent to PX4."}

        if action == "takeoff":
            if not armed:
                return {
                    "ok": False,
                    "error": {"code": "not-armed", "message": "Arm before takeoff."},
                }
            alt_rel = clamp(float(params.get("altRel", 15)), 1.0, 120.0)
            base_alt = 0.0
            if home is not None and getattr(home, "valid_alt", False):
                base_alt = float(home.alt)
            elif global_position is not None:
                base_alt = float(getattr(global_position, "alt", 0.0))
            self._send_vehicle_command(
                VEHICLE_CMD_NAV_TAKEOFF,
                param4=float("nan"),
                param7=base_alt + alt_rel,
            )
            return {"ok": True, "detail": f"Takeoff to {alt_rel:.0f} m requested."}

        if action in ("land", "rtl"):
            self._mission_active = False
            self._follower.stop()
            self._goto = None
            self._stop_stream()
            command = VEHICLE_CMD_NAV_LAND if action == "land" else VEHICLE_CMD_NAV_RETURN_TO_LAUNCH
            self._send_vehicle_command(command)
            return {"ok": True, "detail": "Land" if action == "land" else "Return to launch"}

        if action == "hold":
            self._mission_active = False
            self._follower.stop()
            self._goto = None
            self._stop_stream()
            self._send_mode(PX4_CUSTOM_MAIN_MODE_AUTO, PX4_CUSTOM_SUB_MODE_AUTO_LOITER)
            return {"ok": True, "detail": "Holding position."}

        if action == "goto":
            if not armed:
                return {
                    "ok": False,
                    "error": {"code": "not-armed", "message": "Arm before commanding a goto."},
                }
            self._goto = {
                "lat": float(params["lat"]),
                "lon": float(params["lon"]),
                "altRel": clamp(float(params.get("altRel", 25)), 1.0, 120.0),
            }
            self._mission_active = False
            self._follower.stop()
            self._start_stream()
            return {"ok": True, "detail": "Offboard target accepted."}

        if action == "mission.start":
            mission = params.get("mission")
            if mission is not None and not self._follower.set_mission(mission):
                return {
                    "ok": False,
                    "error": {"code": "invalid-mission", "message": "Mission has no usable waypoints."},
                }
            if not self._follower.start():
                return {
                    "ok": False,
                    "error": {"code": "no-mission", "message": "No mission is loaded."},
                }
            if not armed:
                self._follower.stop()
                return {
                    "ok": False,
                    "error": {"code": "not-armed", "message": "Arm before starting a mission."},
                }
            self._mission_active = True
            self._goto = None
            self._start_stream()
            return {"ok": True, "detail": "Mission started in Offboard mode."}

        if action == "mission.pause":
            if not self._follower.active:
                return {
                    "ok": False,
                    "error": {"code": "no-mission", "message": "No mission is running."},
                }
            self._follower.pause()
            self._mission_active = False
            self._stop_stream()
            self._send_mode(PX4_CUSTOM_MAIN_MODE_AUTO, PX4_CUSTOM_SUB_MODE_AUTO_LOITER)
            return {"ok": True, "detail": "Mission paused, holding position."}

        if action == "mission.resume":
            if not self._follower.resume():
                return {
                    "ok": False,
                    "error": {"code": "no-mission", "message": "No mission is running."},
                }
            self._mission_active = True
            self._start_stream()
            return {"ok": True, "detail": "Mission resumed."}

        if action == "mission.stop":
            self._follower.stop()
            self._mission_active = False
            self._goto = None
            self._stop_stream()
            self._send_mode(PX4_CUSTOM_MAIN_MODE_AUTO, PX4_CUSTOM_SUB_MODE_AUTO_LOITER)
            return {"ok": True, "detail": "Mission stopped, holding position."}

        if action == "set_mode":
            mode = params.get("mode")
            if mode not in MODE_BY_NAME:
                return {
                    "ok": False,
                    "error": {"code": "invalid-mode", "message": "Unsupported mode."},
                }
            main_mode, sub_mode = MODE_BY_NAME[mode]
            self._send_mode(main_mode, sub_mode)
            if mode == "OFFBOARD":
                self._start_stream()
            else:
                self._mission_active = False
                self._stop_stream()
            return {"ok": True, "detail": f"{mode} requested."}

        if action == "terminate":
            if params.get("confirm") != "TERMINATE":
                return {
                    "ok": False,
                    "error": {"code": "confirm-required", "message": "Termination requires confirmation."},
                }
            self._send_vehicle_command(VEHICLE_CMD_DO_FLIGHTTERMINATION, param1=1.0)
            self._mission_active = False
            self._follower.stop()
            self._stop_stream()
            return {"ok": True, "detail": "Flight termination command sent."}

        if action in ("set_camera", "set_gimbal", "set_payload"):
            # Payload/gimbal control is vendor-specific; acknowledge and log.
            self._event("info", f"gateway.{action}", f"{action} requested", str(params))
            return {"ok": True, "detail": f"{action} acknowledged."}

        return {
            "ok": False,
            "error": {"code": "unsupported", "message": f"Unsupported action '{action}'."},
        }

    # ------------------------------------------------------------------
    # Transport API
    # ------------------------------------------------------------------
    def start_ws(self) -> None:
        self._ws = GatewayWebSocket(
            self,
            host=str(self.get_parameter("ws_host").value),
            port=int(self.get_parameter("ws_port").value),
            hz=float(self.get_parameter("telemetry_hz").value),
        )
        self._ws.start()

    def note_client(self) -> None:
        self._last_client_at = time.time()

    def set_client_count(self, count: int) -> None:
        self._client_count = max(0, int(count))
        if count > 0:
            self.note_client()

    def snapshot_json(self) -> str:
        now_ms = int(time.time() * 1000)
        with self._lock:
            frame = self._assembler.frame(now_ms, self._follower.progress())
        self._telemetry_times.append(time.time())
        return json.dumps({"t": "telemetry", "data": frame}, separators=(",", ":"), allow_nan=False)

    def bridge_status(self) -> Dict[str, Any]:
        status = self._assembler.status
        return {
            "px4": self._assembler.local is not None,
            "armed": bool(status and getattr(status, "arming_state", 0) == ARMING_STATE_ARMED),
            "mode": self._assembler.frame(int(time.time() * 1000))["mode"],
            "offboard": self._offboard_engaged,
            "clients": self._client_count,
            "topics": sorted(self._resolved.values()),
        }

    def drain_outbox(self):
        with self._lock:
            messages = list(self._outbox)
            self._outbox.clear()
        return messages

    def _ack(self, identifier: Optional[str], result: Dict[str, Any]) -> None:
        payload = {"t": "ack", "ok": bool(result.get("ok", True))}
        if identifier is not None:
            payload["id"] = identifier
        if "detail" in result:
            payload["detail"] = result["detail"]
        if "error" in result:
            payload["error"] = result["error"]
        with self._lock:
            self._outbox.append(payload)

    def _event(self, severity: str, code: str, title: str, detail: str = "") -> None:
        event = {
            "at": int(time.time() * 1000),
            "severity": severity,
            "code": code,
            "title": title,
            "detail": detail,
        }
        with self._lock:
            self._outbox.append({"t": "event", "event": event})
        log = self.get_logger().info if severity == "info" else self.get_logger().warn
        log(f"{title}: {detail}" if detail else title)

    def _publish_health(self) -> None:
        if self._health_pub is None:
            return
        now_s = time.time()
        recent = [stamp for stamp in self._telemetry_times if now_s - stamp <= 1.0]
        status = self._assembler.status
        message = GatewayHealth()
        message.timestamp = self._now_us()
        message.connected = self._assembler.local is not None and self._assembler.is_fresh(now_s)
        message.clients = min(255, self._client_count)
        message.telemetry_hz = float(len(recent))
        message.offboard = self._offboard_engaged
        message.mission_active = self._mission_active
        with self._lock:
            message.mode = self._assembler.frame(int(now_s * 1000))["mode"]
        message.armed = bool(status and getattr(status, "arming_state", 0) == ARMING_STATE_ARMED)
        self._health_pub.publish(message)

    def destroy_node(self) -> bool:
        if self._ws is not None:
            self._ws.stop()
        return super().destroy_node()


def main(args=None) -> None:
    rclpy.init(args=args)
    node = DroneGateway()
    node.start_ws()
    try:
        rclpy.spin(node)
    except (KeyboardInterrupt, ExternalShutdownException):
        pass
    finally:
        node.destroy_node()
        if rclpy.ok():
            rclpy.shutdown()


if __name__ == "__main__":
    main()
