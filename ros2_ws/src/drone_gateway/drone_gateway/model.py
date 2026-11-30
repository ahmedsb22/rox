"""Pure gateway logic: conversions, telemetry assembly and mission sequencing.

Nothing here imports rclpy, so the behaviour that matters in flight can be unit
tested on any machine with a plain Python interpreter.
"""

from __future__ import annotations

import math
import time
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple

EARTH_RADIUS_M = 6371008.8

# MAVLink / PX4 command identifiers used by the gateway.
VEHICLE_CMD_NAV_LAND = 21
VEHICLE_CMD_NAV_TAKEOFF = 22
VEHICLE_CMD_NAV_RETURN_TO_LAUNCH = 20
VEHICLE_CMD_DO_SET_MODE = 176
VEHICLE_CMD_DO_FLIGHTTERMINATION = 185
VEHICLE_CMD_COMPONENT_ARM_DISARM = 400

# PX4 custom main modes: (main << 16) | sub
PX4_CUSTOM_MAIN_MODE_AUTO = 4
PX4_CUSTOM_MAIN_MODE_OFFBOARD = 6
PX4_CUSTOM_SUB_MODE_AUTO_TAKEOFF = 2
PX4_CUSTOM_SUB_MODE_AUTO_LOITER = 3
PX4_CUSTOM_SUB_MODE_AUTO_RTL = 5
PX4_CUSTOM_SUB_MODE_AUTO_LAND = 6

ARMING_STATE_DISARMED = 1
ARMING_STATE_ARMED = 2

NAVIGATION_STATES = [
    "MANUAL",
    "ALTCTL",
    "POSCTL",
    "AUTO_MISSION",
    "AUTO_LOITER",
    "AUTO_RTL",
    "POSITION_SLOW",
    "GUIDED_COURSE",
    "ALTITUDE_CRUISE",
    "MANUAL_PARKING",
    "ACRO",
    "FREE2",
    "DESCEND",
    "TERMINATION",
    "OFFBOARD",
    "STAB",
    "FREE1",
    "AUTO_TAKEOFF",
    "AUTO_LAND",
    "AUTO_FOLLOW_TARGET",
    "AUTO_PRECLAND",
    "ORBIT",
    "AUTO_VTOL_TAKEOFF",
]

MODE_NAMES = {index: name for index, name in enumerate(NAVIGATION_STATES)}


def custom_mode(main_mode: int, sub_mode: int = 0) -> int:
    """Combine PX4 main/sub modes into the DO_SET_MODE parameter."""
    return ((main_mode & 0xFF) << 16) | (sub_mode & 0xFF)


def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def wrap360(degrees: float) -> float:
    return ((degrees % 360.0) + 360.0) % 360.0


def wrap180(radians: float) -> float:
    """Normalise an angle in radians to (-pi, pi]."""
    value = math.fmod(radians + math.pi, 2.0 * math.pi)
    if value <= 0.0:
        value += 2.0 * math.pi
    return value - math.pi


def quaternion_to_euler(w: float, x: float, y: float, z: float) -> Tuple[float, float, float]:
    """Convert a Hamilton quaternion (FRD -> NED) to roll, pitch, yaw radians."""
    sin_roll = 2.0 * (w * x + y * z)
    cos_roll = 1.0 - 2.0 * (x * x + y * y)
    roll = math.atan2(sin_roll, cos_roll)

    sin_pitch = 2.0 * (w * y - z * x)
    pitch = math.asin(clamp(sin_pitch, -1.0, 1.0))

    sin_yaw = 2.0 * (w * z + x * y)
    cos_yaw = 1.0 - 2.0 * (y * y + z * z)
    yaw = math.atan2(sin_yaw, cos_yaw)
    return roll, pitch, yaw


def latlon_offset(lat0: float, lon0: float, lat1: float, lon1: float) -> Tuple[float, float]:
    """Approximate (north, east) metres from point 0 to point 1.

    Equirectangular on purpose: missions are short, and this avoids importing a
    geodesy library into the real-time-adjacent gateway path.
    """
    north = math.radians(lat1 - lat0) * EARTH_RADIUS_M
    east = math.radians(lon1 - lon0) * EARTH_RADIUS_M * math.cos(math.radians(lat0))
    return north, east


def _finite(value: Any, default: Optional[float] = None) -> Optional[float]:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    if math.isfinite(number):
        return number
    return default


@dataclass
class MissionFollower:
    """Sequences a mission plan in PX4 local NED coordinates.

    The target is computed relative to the *current* global and local position
    pairs, which makes it independent of the EKF origin the autopilot chose.
    """

    mission: Optional[Dict[str, Any]] = None
    active: bool = False
    index: int = 0
    state: str = "idle"
    hold_until: float = 0.0

    def set_mission(self, mission: Optional[Dict[str, Any]]) -> bool:
        if not isinstance(mission, dict):
            return False
        waypoints = mission.get("waypoints") or []
        valid = [
            waypoint
            for waypoint in waypoints
            if isinstance(waypoint, dict)
            and _finite(waypoint.get("lat")) is not None
            and _finite(waypoint.get("lon")) is not None
            and _finite(waypoint.get("altRel")) is not None
        ]
        self.mission = {**mission, "waypoints": valid}
        return bool(valid)

    def start(self) -> bool:
        if not self.mission or not self.mission.get("waypoints"):
            return False
        self.active = True
        self.index = 0
        self.state = "transit"
        self.hold_until = 0.0
        return True

    def pause(self) -> bool:
        if not self.active:
            return False
        self.state = "paused"
        return True

    def resume(self) -> bool:
        if not self.active:
            return False
        self.state = "transit"
        return True

    def stop(self) -> None:
        self.active = False
        self.state = "idle"

    @property
    def total(self) -> int:
        return len(self.mission.get("waypoints", [])) if self.mission else 0

    def progress(self) -> Dict[str, Any]:
        return {
            "active": self.active,
            "currentSeq": self.index if self.active else -1,
            "total": self.total,
            "state": self.state,
        }

    def target(
        self,
        now_s: float,
        local: Any,
        global_position: Any,
        current_yaw: float = 0.0,
    ) -> Optional[Dict[str, Any]]:
        """Return the next setpoint, or None when nothing should be streamed."""
        if not self.active or not self.mission or local is None:
            return None
        waypoints: List[Dict[str, Any]] = self.mission.get("waypoints", [])
        if not waypoints or self.index >= len(waypoints):
            self._finish()
            return None

        waypoint = waypoints[self.index]
        lat = _finite(getattr(global_position, "lat", None))
        lon = _finite(getattr(global_position, "lon", None))
        if lat is None or lon is None:
            return None

        dn, de = latlon_offset(lat, lon, waypoint["lat"], waypoint["lon"])
        north = float(local.x) + dn
        east = float(local.y) + de
        alt_rel = max(0.0, float(waypoint["altRel"]))
        down = -alt_rel

        distance = math.hypot(dn, de)
        altitude_error = abs(alt_rel + float(local.z))
        speed = max(1.0, _finite(waypoint.get("speed"), 6.0) or 6.0)
        acceptance = max(2.5, speed * 0.6)

        if self.state == "hold":
            if now_s >= self.hold_until:
                self._advance(now_s)
                return self.target(now_s, local, global_position, current_yaw)
            return {
                "n": north,
                "e": east,
                "d": down,
                "yaw": current_yaw,
                "seq": self.index,
                "speed": 0.0,
            }

        if distance < acceptance and altitude_error < 1.2:
            if waypoint.get("action") == "LAND":
                self.active = False
                self.state = "land"
                return {
                    "n": north,
                    "e": east,
                    "d": 0.0,
                    "yaw": current_yaw,
                    "seq": self.index,
                    "speed": 0.0,
                    "land": True,
                }
            hold = _finite(waypoint.get("hold"), 0.0) or 0.0
            if hold > 0:
                self.state = "hold"
                self.hold_until = now_s + hold
                return {
                    "n": north,
                    "e": east,
                    "d": down,
                    "yaw": current_yaw,
                    "seq": self.index,
                    "speed": 0.0,
                }
            self._advance(now_s)
            return self.target(now_s, local, global_position, current_yaw)

        yaw = current_yaw
        if distance > 3.0:
            yaw = wrap180(math.atan2(de, dn))
        return {
            "n": north,
            "e": east,
            "d": down,
            "yaw": yaw,
            "seq": self.index,
            "speed": speed,
        }

    def _advance(self, now_s: float) -> None:
        self.index += 1
        self.state = "transit"
        self.hold_until = 0.0
        if self.index >= self.total:
            self._finish()

    def _finish(self) -> None:
        self.active = False
        self.state = "done"


class TelemetryAssembler:
    """Merges PX4 uORB messages into one Kestrel telemetry frame."""

    def __init__(self) -> None:
        self.local: Any = None
        self.global_position: Any = None
        self.attitude: Any = None
        self.status: Any = None
        self.battery: Any = None
        self.home: Any = None
        self.land_detected: Any = None
        self.gnss: Any = None
        self.ekf_flags: Any = None
        self.updated_at_s = 0.0
        self.last_lat: Optional[float] = None
        self.last_lon: Optional[float] = None

    def update(self, key: str, msg: Any) -> None:
        if hasattr(self, key):
            setattr(self, key, msg)
            self.updated_at_s = time.monotonic()

    def is_fresh(self, now_s: Optional[float] = None, timeout_s: float = 3.0) -> bool:
        if not self.updated_at_s:
            return False
        current = time.monotonic() if now_s is None else now_s
        return (current - self.updated_at_s) < timeout_s

    def heading(self) -> float:
        if self.attitude is None:
            return 0.0
        quaternion = list(getattr(self.attitude, "q", []))
        if len(quaternion) != 4:
            return 0.0
        _, _, yaw = quaternion_to_euler(*quaternion)
        return wrap360(math.degrees(yaw))

    def frame(self, now_ms: int, mission_progress: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        local = self.local
        global_position = self.global_position
        status = self.status
        battery = self.battery
        home = self.home

        roll = pitch = yaw = 0.0
        if self.attitude is not None:
            quaternion = list(getattr(self.attitude, "q", []))
            if len(quaternion) == 4:
                roll, pitch, yaw = quaternion_to_euler(*quaternion)

        alt_rel = -float(getattr(local, "z", 0.0)) if local is not None else 0.0
        alt_msl = None
        lat = self.last_lat
        lon = self.last_lon
        if global_position is not None and getattr(global_position, "lat_lon_valid", False):
            lat = _finite(getattr(global_position, "lat", None), lat)
            lon = _finite(getattr(global_position, "lon", None), lon)
            if lat is not None and lon is not None:
                self.last_lat, self.last_lon = lat, lon
            alt_msl = _finite(getattr(global_position, "alt", None))
        if alt_msl is None:
            home_alt = _finite(getattr(home, "alt", None)) if home is not None else None
            alt_msl = (home_alt + alt_rel) if home_alt is not None else alt_rel
        if lat is None:
            lat = 0.0
        if lon is None:
            lon = 0.0

        home_dict = None
        if home is not None and getattr(home, "valid_hpos", getattr(home, "valid", False)):
            home_dict = {
                "lat": _finite(home.lat, 0.0),
                "lon": _finite(home.lon, 0.0),
                "altMsl": _finite(getattr(home, "alt", 0.0), 0.0),
            }

        voltage = _finite(getattr(battery, "voltage_v", None)) if battery else None
        if voltage is not None and voltage <= 0:
            voltage = None
        current = _finite(getattr(battery, "current_a", None)) if battery else None
        if current is not None and current < 0:
            current = None
        battery_dict = {
            "voltage": voltage,
            "current": current,
            "temperature": _finite(getattr(battery, "temperature", None)) if battery else None,
            "remaining": None,
        }
        if battery is not None:
            remaining = _finite(getattr(battery, "remaining", None))
            if remaining is not None and 0.0 <= remaining <= 1.0:
                battery_dict["remaining"] = remaining

        fix = None
        satellites = None
        eph = None
        if self.gnss is not None:
            receiver = getattr(self.gnss, "receiver", self.gnss)
            fix_number = _finite(getattr(receiver, "fix_type", None))
            if fix_number is not None:
                fix = int(fix_number)
                if fix > 2:
                    # PX4 fix_type uses 0..5; the UI wants the same scale.
                    fix = min(5, fix)
            eph_value = _finite(getattr(receiver, "eph", None))
            if eph_value is not None:
                eph = eph_value
            for attribute in ("num_sats", "satellites_used", "num_sv", "satellites"):
                value = getattr(receiver, attribute, None)
                if value is not None:
                    satellites = int(value)
                    break

        armed = bool(status is not None and getattr(status, "arming_state", 0) == ARMING_STATE_ARMED)
        nav_state = int(getattr(status, "nav_state", 0)) if status is not None else 0
        failsafe = bool(getattr(status, "failsafe", False)) if status is not None else False
        landed = bool(getattr(self.land_detected, "landed", alt_rel < 0.2)) if self.land_detected else alt_rel < 0.2

        xy_valid = bool(getattr(local, "xy_valid", False)) if local is not None else False
        z_valid = bool(getattr(local, "z_valid", False)) if local is not None else False
        ekf_ok = xy_valid and z_valid
        if self.ekf_flags is not None:
            ekf_ok = ekf_ok and bool(getattr(self.ekf_flags, "cs_tilt_align", True))

        frame: Dict[str, Any] = {
            "t": now_ms,
            "source": "ros2",
            "sim": False,
            "armed": armed,
            "mode": MODE_NAMES.get(nav_state, "UNKNOWN"),
            "navState": nav_state,
            "landed": landed,
            "failsafe": failsafe,
            "lat": lat,
            "lon": lon,
            "altMsl": alt_msl,
            "altRel": alt_rel,
            "altAgl": alt_rel,
            "vn": _finite(getattr(local, "vx", 0.0), 0.0),
            "ve": _finite(getattr(local, "vy", 0.0), 0.0),
            "vd": _finite(getattr(local, "vz", 0.0), 0.0),
            "groundSpeed": math.hypot(
                _finite(getattr(local, "vx", 0.0), 0.0) or 0.0,
                _finite(getattr(local, "vy", 0.0), 0.0) or 0.0,
            ),
            "airSpeed": 0.0,
            "roll": roll,
            "pitch": pitch,
            "yaw": yaw,
            "heading": wrap360(math.degrees(yaw)),
            "climbRate": -(_finite(getattr(local, "vz", 0.0), 0.0) or 0.0),
            "battery": battery_dict,
            "gps": {"fix": fix, "satellites": satellites, "eph": eph},
            "ekf": {"ok": ekf_ok, "flags": 0},
            "home": home_dict,
            "position": {
                "x": _finite(getattr(local, "x", 0.0), 0.0),
                "y": _finite(getattr(local, "y", 0.0), 0.0),
                "z": _finite(getattr(local, "z", 0.0), 0.0),
            },
            "mission": mission_progress
            or {"active": False, "currentSeq": -1, "total": 0, "state": "idle"},
        }
        return frame
