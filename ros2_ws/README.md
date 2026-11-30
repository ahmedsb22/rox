# Kestrel ROS 2 workspace

Two packages:

| Package | Type | Purpose |
| --- | --- | --- |
| `drone_msgs` | ament_cmake | `GatewayHealth` published at 1 Hz |
| `drone_gateway` | ament_python | PX4 uXRCE-DDS telemetry, Offboard follower, PX4 commands, WebSocket bridge |

## Build

```bash
source /opt/ros/jazzy/setup.bash
# px4_msgs must match the PX4 version (main for PX4 main)
git clone --depth 1 -b main https://github.com/PX4/px4_msgs.git src/px4_msgs
rosdep install --from-paths src --ignore-src -y
colcon build --symlink-install --packages-up-to drone_gateway
source install/setup.bash
```

`infra/setup/build-ros2.sh` performs these steps.

## Run

```bash
# Terminal 1: PX4 SITL with Gazebo
cd PX4-Autopilot && HEADLESS=1 make px4_sitl gz_x500

# Terminal 2: agent + gateway (the launch starts the agent by default)
ros2 launch drone_gateway gateway.launch.py
```

The gateway discovers `/fmu/out/*` topics continuously, so it can start before
PX4 finishes booting. Parameters live in `config/gateway.yaml`:

| Parameter | Default | Meaning |
| --- | --- | --- |
| `ws_host` / `ws_port` | `0.0.0.0` / `8765` | Bridge listened to by the hub |
| `telemetry_hz` | `10` | Dashboard telemetry rate |
| `control_hz` | `20` | Offboard setpoint stream |
| `dashboard_timeout_s` | `12` | RTL if the mission owner disappears |

## Topics

Subscribed (with fallbacks):

```
/fmu/out/vehicle_local_position
/fmu/out/vehicle_global_position
/fmu/out/vehicle_attitude
/fmu/out/vehicle_status
/fmu/out/battery_status
/fmu/out/home_position
/fmu/out/vehicle_land_detected
/fmu/out/vehicle_gnss            (falls back to /fmu/out/vehicle_gps_position)
/fmu/out/estimator_status_flags  (optional)
/fmu/out/vehicle_command_ack     (optional)
```

Published:

```
/fmu/in/offboard_control_mode
/fmu/in/trajectory_setpoint
/fmu/in/vehicle_command
/drone/gateway_health
```

## Command mapping

| Dashboard action | PX4 effect |
| --- | --- |
| `arm` / `disarm` | `VEHICLE_CMD_COMPONENT_ARM_DISARM` |
| `takeoff` | `VEHICLE_CMD_NAV_TAKEOFF` at home altitude + requested AGL |
| `land` / `rtl` | `VEHICLE_CMD_NAV_LAND` / `..._RETURN_TO_LAUNCH` |
| `hold` | `DO_SET_MODE` AUTO_LOITER |
| `goto` | Offboard position setpoint (pre-streamed 1 s before the mode switch) |
| `mission.start` | Offboard waypoint follower |
| `mission.pause` / `resume` | Loiter, then Offboard again |
| `set_mode` | POSCTL / ALTCTL / AUTO_LOITER / OFFBOARD |
| `terminate` | `VEHICLE_CMD_DO_FLIGHTTERMINATION` (requires `confirm: "TERMINATE"`) |

Missions are not uploaded to PX4: the gateway streams position setpoints and
PX4 stays in Offboard mode. PX4 failsafes remain active.

## Bridge protocol

Gateway → hub:

```json
{"t":"telemetry","data":{...}}
{"t":"bridge","data":{"px4":true,"armed":false,"mode":"OFFBOARD","topics":["..."]}}
{"t":"event","event":{"at":0,"severity":"info","code":"gateway...","title":"...","detail":"..."}}
{"t":"ack","id":"...","ok":true,"detail":"..."}
{"t":"pong","at":0,"serverTime":0}
```

Hub → gateway:

```json
{"t":"cmd","id":"...","action":"mission.start","params":{"mission":{...}}}
{"t":"mission.set","mission":{...}}
{"t":"ping","at":0}
{"t":"hello","protocol":1}
```

## Tests

The pure logic has no rclpy dependency:

```bash
cd src/drone_gateway
python3 -m unittest discover -s test -v
```

`npm run verify` at the repository root runs them when Python is available.
