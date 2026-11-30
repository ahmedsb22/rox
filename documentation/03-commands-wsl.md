# 03 — Commands & WSL

Complete command reference. Run the **demo** path anywhere (Windows or WSL2). The
**full PX4 SITL** path requires **WSL2 Ubuntu 22.04/24.04**.

## 0. Prerequisites

- **Demo:** Node.js **22.12+** (`node --version`).
- **SITL:** WSL2 Ubuntu 22.04/24.04, ~6–8 GB disk, 4 GB RAM (8 GB comfortable).

## 1. Install WSL2 (Windows 11, PowerShell)

```powershell
wsl --install -d Ubuntu-24.04
wsl --update
wsl -l -v
```

Optional `.wslconfig` at `C:\Users\<you>\.wslconfig`:

```ini
[wsl2]
memory=4GB
processors=2
swap=2GB
```

Then `wsl --shutdown` and reopen Ubuntu.

## 2. Demo (no ROS/PX4) — inside WSL or Windows

```bash
cd /mnt/c/Users/user/Desktop/Drone
npm install
npm run build
npm start            # http://localhost:8080
```

Hot reload:

```bash
npm run dev          # hub :8080, UI :5173
```

## 3. Full PX4 SITL stack (WSL2 Ubuntu)

```bash
cd /mnt/c/Users/user/Desktop/Drone
bash infra/setup/provision-ubuntu.sh
source /opt/ros/jazzy/setup.bash        # or humble on 22.04
bash infra/setup/build-px4.sh --clone   # ~2 GB recursive clone + SITL build
bash infra/setup/build-ros2.sh          # px4_msgs + drone_gateway
bash infra/run/start-stack.sh           # Gazebo + PX4 + agent + gateway + hub
```

Open <http://localhost:8080>; the top bar switches to **ROS 2** when connected.

### Manual multi-terminal run

```bash
# T1
MicroXRCEAgent udp4 -p 8888
# T2
cd .px4 && HEADLESS=1 make px4_sitl gz_x500
# T3
source /opt/ros/jazzy/setup.bash && source ros2_ws/install/setup.bash
ros2 launch drone_gateway gateway.launch.py start_agent:=false
# T4
npm run build && PORT=8080 node server/src/index.js
```

### Useful overrides

```bash
HEADLESS=0 bash infra/run/start-stack.sh          # Gazebo GUI (WSLg)
PX4_SIM_MODEL=gz_x500_depth bash infra/run/start-stack.sh
PX4_DIR=~/PX4-Autopilot bash infra/run/start-stack.sh
AGENT_PORT=9999 bash infra/run/start-stack.sh
```

## 4. Direct MAVLink (no ROS 2)

```bash
# .env
# PX4_SOURCE=mavlink
# MAVLINK_URL=tcp://127.0.0.1:5760
npm run build && npm start
```

## 5. Enterprise (Docker)

```bash
docker compose up --build     # app :8080 + PostgreSQL
docker compose down
```

## 6. Kubernetes

```bash
docker build -t kestrel-gcs:latest .
kustomize build k8s | kubectl apply -f -   # or: kubectl apply -f k8s/kestrel.yaml
```

## 7. Test, typecheck, build, verify

```bash
npm test                 # node --test server/test/*.test.js
npm run typecheck        # tsc --noEmit
npm run build            # vite production build
npm run verify           # tests + typecheck + build + shell/python + live smoke
npm run sbom             # CycloneDX SBOM -> sbom.cyclonedx.json

# Gateway logic tests (Python only)
cd ros2_ws/src/drone_gateway && python3 -m unittest discover -s test -v

# ROS 2 topic checks
source /opt/ros/jazzy/setup.bash
ros2 topic list | grep /fmu/out
ros2 topic echo /fmu/out/vehicle_status --once
ros2 topic echo /drone/gateway_health
```

## 8. Rebuild & clean

```bash
# PX4
make -C .px4 px4_sitl_default -j$(nproc)
make -C .px4 clean

# Gateway
cd ros2_ws && colcon build --symlink-install --packages-up-to drone_gateway
rm -rf build install log

# Web
rm -rf web/dist && npm run build
```

## 9. URLs to test

| URL | Purpose |
| --- | --- |
| <http://localhost:8080> | Dashboard |
| <http://localhost:8080/api/health> | Health / source / auth status |
| <http://localhost:8080/api/state> | Full snapshot (`?history=1`) |
| <http://localhost:8080/api/config> | Version, source, home, limits |
| <http://localhost:8080/api/missions> | Mission library |
| <http://localhost:8080/api/fleet> | Fleet vehicles |
| <http://localhost:8080/api/audit> | Audit trail |
| <http://localhost:8080/api/environment> | Weather / traffic / airspace |
| <http://localhost:8080/api/metrics> | Prometheus metrics |
| <http://localhost:8080/api/openapi.json> | OpenAPI schema |
| <http://localhost:8080/api/recordings> | Flight recordings |
| <http://localhost:5173> | Vite dev UI (`npm run dev`) |
| `ws://127.0.0.1:8080/ws` | Dashboard WebSocket |
| `ws://127.0.0.1:8765` | ROS 2 gateway bridge |

```bash
curl -s localhost:8080/api/health
curl -s localhost:8080/api/state | head
```