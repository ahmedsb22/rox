# PX4 SITL setup (Ubuntu / WSL2)

Kestrel flies against **PX4 SITL with Gazebo**, reached over **ROS 2 Jazzy**
(Ubuntu 24.04) or **Humble** (22.04) through **uXRCE-DDS**. Everything here is
free and runs on a laptop.

## Storage and RAM budget

| Component | Approx. disk |
| --- | --- |
| Node modules + web build | 80 MB |
| ROS 2 `ros-base` + tools | 700 MB |
| Gazebo + PX4 build dependencies | 1.5 GB |
| PX4 checkout with submodules | 1.5–2 GB |
| PX4 SITL build output | 1–2 GB |

Plan for **6–8 GB free** and **4 GB RAM** (8 GB comfortable). The stack is
tested headless to keep GPU/desktop overhead low; `HEADLESS=1` is the default.
Set WSL limits in `C:\Users\<you>\.wslconfig`:

```ini
[wsl2]
memory=4GB
processors=2
swap=2GB
```

Then `wsl --shutdown` and restart Ubuntu.

## 1. Ubuntu

On Windows 11:

```powershell
wsl --install -d Ubuntu-24.04
wsl --update
```

Use WSL2 (`wsl -l -v`). Native Ubuntu works identically. WSLg is optional; only
needed for the Gazebo GUI.

## 2. Provision

From the repository root inside Ubuntu:

```bash
bash infra/setup/provision-ubuntu.sh
```

This installs Node 22, ROS 2 `ros-base`, build tools, `python3-websockets`, the
micro-ROS agent snap, and runs PX4's `Tools/setup/ubuntu.sh --no-nuttx` (Gazebo +
compiler toolchain). Set `WITH_NUTTX=1` if you also want the NuttX cross
toolchain; SITL does not need it. Open a new shell afterwards, or:

```bash
source /opt/ros/jazzy/setup.bash
```

## 3. PX4 with submodules

PX4 is heavily modular and several critical components are git submodules:
NuttX (the RTOS), `Micro-XRCE-DDS-Client` (the ROS 2 bridge), MAVLink, libevents
and the Gazebo models. **A copy without submodule content cannot build.**

The `PX4-Autopilot-main/` folder in this repository is a source snapshot with
empty submodule directories and no git metadata. Use the clone path:

```bash
bash infra/setup/build-px4.sh --clone
```

This clones `PX4/PX4-Autopilot` recursively (pinned submodules) into `.px4/`,
builds `px4_sitl_default`, and leaves the binary at:

```
.px4/build/px4_sitl_default/bin/px4
```

If you already have a clone with git metadata:

```bash
git clone --recursive --depth 1 https://github.com/PX4/PX4-Autopilot.git ~/PX4-Autopilot
PX4_DIR=~/PX4-Autopilot bash infra/setup/build-px4.sh
```

`build-px4.sh` runs `git submodule update --init --recursive --depth 1` before
building. Re-run it after switching PX4 branches.

Environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PX4_DIR` | bundled snapshot / `.px4` | Checkout to build and run |
| `JOBS` | `nproc` | Build parallelism |
| `WITH_NUTTX` | `0` | Install the NuttX cross toolchain |

## 4. ROS 2 gateway

```bash
bash infra/setup/build-ros2.sh
```

It sources ROS 2, clones `px4_msgs` (branch `main`; override with
`PX4_MSGS_BRANCH=release/1.15` or the branch matching your PX4 release), installs
dependencies and runs:

```bash
colcon build --symlink-install --packages-up-to drone_gateway
```

The gateway must be built against the **same PX4 version** as the SITL binary:
message definitions are generated from `px4_msgs` and a mismatch produces
missing fields or import errors.

## 5. Start the stack

```bash
bash infra/run/start-stack.sh
```

It starts, in order:

1. `MicroXRCEAgent udp4 -p 8888`
2. `make px4_sitl gz_x500` (headless by default)
3. `ros2 launch drone_gateway gateway.launch.py start_agent:=false`
4. the hub and dashboard on <http://localhost:8080>

Logs: `.data/logs/{agent,px4,gateway}.log`. Ctrl+C stops everything.

Useful overrides:

```bash
HEADLESS=0 bash infra/run/start-stack.sh          # Gazebo GUI (WSLg/desktop)
PX4_SIM_MODEL=gz_x500_depth bash infra/run/start-stack.sh
PX4_DIR=~/PX4-Autopilot bash infra/run/start-stack.sh
AGENT_PORT=9999 bash infra/run/start-stack.sh     # also set PX4_UXRCE_DDS_PORT
```

### Manual run

```bash
# terminal 1
MicroXRCEAgent udp4 -p 8888

# terminal 2
cd .px4 && HEADLESS=1 make px4_sitl gz_x500

# terminal 3
source /opt/ros/jazzy/setup.bash
source ros2_ws/install/setup.bash
ros2 launch drone_gateway gateway.launch.py start_agent:=false

# terminal 4
npm run build && PORT=8080 node server/src/index.js
```

## 6. Verify the connection

```bash
source /opt/ros/jazzy/setup.bash
ros2 topic list | grep /fmu/out
ros2 topic echo /fmu/out/vehicle_status --once
```

Expected topics include `vehicle_local_position`, `vehicle_global_position`,
`vehicle_attitude`, `vehicle_status`, `vehicle_gnss`, `battery_status` and
`home_position`. The gateway also publishes `drone_msgs/msg/GatewayHealth`:

```bash
ros2 topic echo /drone/gateway_health
```

Dashboard checks:

* Top bar source switches from **DEMO** to **ROS 2**.
* Telemetry age is under 1 s, mode shows **Position**/`POSCTL` at boot.
* `curl -s localhost:8080/api/health` returns `"source": "ros2"`.

## Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| `Wsl/Service/CreateInstance/E_UNEXPECTED` when starting Ubuntu | Run `wsl --shutdown`, then `wsl --update`. Check that virtualization is enabled in BIOS/Task Manager. Re-register the distro if it persists; native Ubuntu avoids the problem. |
| `make px4_sitl` fails with missing `Micro-XRCE-DDS-Client` / MAVLink | Submodules are empty. Use `bash infra/setup/build-px4.sh --clone`, or `git submodule update --init --recursive` in a real clone. |
| PX4 builds but the gateway logs “Waiting for PX4 topics” | Agent not running or wrong port. Start `MicroXRCEAgent udp4 -p 8888`; check `.data/logs/agent.log`; the gateway retries every 5 s, no restart needed. |
| `ros2 topic list` has no `/fmu/*` | Start PX4 before/alongside the agent; confirm `uxrce_dds_client start` appears in the PX4 console. Set `PX4_UXRCE_DDS_PORT` if you changed the port. |
| Gateway imports fail: `No module named websockets` | `sudo apt-get install -y python3-websockets`; run with the system Python that ROS uses, not a separate venv. |
| Import errors mentioning `px4_msgs` fields | `px4_msgs` branch does not match PX4. Check out the matching branch, rebuild `colcon`. |
| `Address already in use` on 8080 | Another process owns the port: `PORT=8090 npm start`. For `npm run dev`, keep 8080 or edit the Vite proxy target. |
| Gazebo exits with a display error | Use `HEADLESS=1` (default). For the GUI, ensure WSLg works (`echo $DISPLAY`) or run on desktop Ubuntu. |
| Offboard mode is rejected | Arm first, pass preflight checks, and keep the 1 s setpoint pre-stream. The gateway reports the refusal in the event log. |
| Mission starts then immediately returns | The hub stopped sending liveness traffic for 12 s, or PX4 left Offboard. Check the event log (`gateway.offboard-lost`, `gateway.dashboard-lost`). |
| Dashboard shows ROS 2 but no telemetry | The gateway is connected but PX4 topics are missing or stale. Check `/drone/gateway_health` and `.data/logs/gateway.log`. |
| Low disk | `rm -rf .px4/build` rebuilds; remove unused ROS/Gazebo packages deliberately, not the PX4 checkout. |

## Rebuilding and cleaning

```bash
# PX4
make -C .px4 px4_sitl_default -j$(nproc)
make -C .px4 clean

# Gateway
cd ros2_ws && colcon build --symlink-install --packages-up-to drone_gateway
rm -rf build install log
```

## Version notes

This repository was validated against a **PX4 main-style tree** whose relevant
topics are `vehicle_gnss`, `home_position`, `vehicle_local_position` and
`vehicle_status`; `VehicleCommand` lives in `msg/versioned/`. On older releases
the gateway falls back to `/fmu/out/vehicle_gps_position`, and the `VehicleGnss`
import is optional. If you change PX4 branches, rebuild both PX4 and `px4_msgs`.
