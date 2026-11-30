# Kestrel GCS

Mission control for a PX4 drone: plan a survey on a map, fly it through PX4 SITL
(PX4 + Gazebo over ROS 2 / uXRCE-DDS), and supervise every flight with a second,
independent safety layer that can return the aircraft home on its own.

The dashboard is a React 19 SPA served by a small Node 22 hub. Missions are
validated by one shared domain layer used by the server, the tests and the UI, so
what the operator sees is exactly what the safety supervisor evaluates.

> **Demo works anywhere.** With no ROS 2 gateway running, the hub starts a
> deterministic 50 Hz flight model automatically. You get the full UI, missions,
> safety automation and flight recordings without installing PX4. The top bar
> says **DEMO TELEMETRY** so simulated data is never mistaken for a live aircraft.

---

## What is in the box

| Area | Capability |
| --- | --- |
| Mission planning | Click-to-add waypoints, altitude/speed/hold per item, geofence and altitude ceilings, instant validation, autosaved drafts, seeded demo survey |
| Flight | Arm, takeoff, hold, return-to-launch, land, offboard goto, start/pause/resume/stop mission, confirmed flight termination |
| Safety | Independent supervisor for link loss, EKF health, GNSS fix/satellites, battery, altitude/speed envelope, geofence, PX4 failsafe and airborne-disarmed, with automatic RTL and event-log audit trail |
| PX4 integration | uXRCE-DDS telemetry, PX4-native commands, Offboard setpoint streaming at 20 Hz, command acknowledgements forwarded to the log |
| ROS 2 | `drone_msgs` interfaces + `drone_gateway` (rclpy) with late topic discovery, dashboard-liveness watchdog and `/drone/gateway_health` |
| Operations | 5 Hz NDJSON flight recorder with metadata, event log, simulator fault injection (GPS loss, link loss, wind gust, battery drop) |
| UX | Mission-control dark theme, primary flight display, pan/zoom/follow map, sparklines, keyboard shortcuts, onboarding, responsive layout, accessible dialogs |

## 60-second demo

Requires **Node.js 22.12+** only.

```bash
npm install
npm run build
npm start                 # http://localhost:8080
```

No `.env` is needed. To develop with hot reload:

```bash
npm run dev               # hub :8080, UI :5173
```

Open the dashboard, press **Arm**, confirm, **Take off**, then **Start mission**.
Press **?** for shortcuts. `npm run verify` runs the tests, typecheck, production
build, shell syntax check, optional gateway tests and a live REST/WebSocket smoke
test.

## Full PX4 SITL stack

Needs **Ubuntu 22.04/24.04** (native or WSL2), about **6–8 GB** of disk for PX4,
Gazebo and ROS 2, and a **recursive PX4 clone** (the bundled folder is a source
snapshot whose submodule directories are empty).

```bash
bash infra/setup/provision-ubuntu.sh
bash infra/setup/build-px4.sh --clone      # ~2 GB clone + SITL build
bash infra/setup/build-ros2.sh             # px4_msgs + drone_gateway
bash infra/run/start-stack.sh              # Gazebo + PX4 + agent + gateway + hub
```

Then open <http://localhost:8080>; the top bar switches to **ROS 2** when the
gateway is connected. Step-by-step instructions, headless Gazebo settings and
troubleshooting are in [docs/SETUP-SITL.md](docs/SETUP-SITL.md).

> The scripts detect the empty-submodule snapshot and explain the fix instead of
> failing inside a PX4 build. `--clone` is the one-command path.

## Architecture at a glance

```
Gazebo physics
    │ sensors / motors
PX4 SITL  ──uORB──►  uxrce_dds_client  ──UDP 8888──►  MicroXRCEAgent
                                                             │ DDS
                                                    drone_gateway (rclpy)
                                                      │         ▲
                                           telemetry  │         │ commands
                                                      ▼         │
                                              Kestrel hub (Node) ──► REST + WS ──► React dashboard
                                                      │
                                    mission store · safety guard · recorder
```

* **PX4 owns the aircraft**: arming checks, mode logic, estimators, failsafes and
  motor output. Kestrel never talks to motors.
* **The gateway owns ROS 2**: topic discovery, uORB→JSON telemetry, Offboard
  setpoints, PX4 command mapping and a WebSocket bridge on port 8765.
* **The hub owns operations**: browser-facing origin, mission library, safety
  supervisor, recorder and source fallback.
* **The dashboard owns the operator experience**: planning, confirmation,
  situation awareness and an honest indication of the telemetry source.

Missions are flown as **Offboard trajectory setpoints**, because this PX4 tree
exposes uXRCE-DDS topics but no DDS mission-upload service. The laptop streams
the path; PX4 still enforces its own failsafes.

More detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) ·
[docs/OPERATIONS.md](docs/OPERATIONS.md)

## Repository layout

```
shared/                 Pure domain layer: geo, mission validation, safety rules, protocol, formatting
server/                 Node hub: simulator, ROS 2 link, mission store, recorder, safety guard, REST/WS
web/                    React + TypeScript dashboard (Vite)
ros2_ws/src/drone_msgs  GatewayHealth interface package
ros2_ws/src/drone_gateway  PX4 uXRCE-DDS telemetry + Offboard follower + WS bridge
infra/setup/            Ubuntu provisioning, PX4 and ROS 2 builds
infra/run/start-stack.sh  One command for the whole SITL stack
scripts/dev.mjs         Hub + Vite development runner
scripts/verify.mjs      Full verification pipeline
docs/                   Architecture, SITL setup, operations
.data/                  Runtime missions, recordings, logs (gitignored)
```

## Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Hub with `--watch` plus Vite dev server |
| `npm run build` | Production dashboard into `web/dist` |
| `npm start` | Serve the built dashboard and API on port 8080 |
| `npm test` | Hub/domain tests (`node:test`) |
| `npm run typecheck` | TypeScript, no emit |
| `npm run verify` | Tests + typecheck + build + shell/Python checks + live smoke test |
| `bash infra/run/start-stack.sh` | PX4 SITL, agent, gateway and hub together |

## Configuration

Copy `.env.example` to `.env`. The important switches:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8080` | Hub HTTP/WebSocket port |
| `PX4_SOURCE` | `auto` | `auto` (gateway if reachable, else simulator), `sim`, `ros2` (no silent fallback) |
| `ROS2_WS_URL` | `ws://127.0.0.1:8765` | Gateway WebSocket |
| `DATA_DIR` | `.data` | Missions, recordings, logs |
| `SAFETY_*` | see `.env.example` | Altitude, speed, geofence, battery and auto-RTL envelope |
| `HEADLESS` | `1` | Gazebo server only (set `0` with WSLg/desktop) |
| `PX4_DIR` | bundled folder | PX4 checkout used by the infra scripts |

## Safety model

Two layers protect the flight:

1. **PX4** enforces arming checks, mode-specific failsafes, battery and RC/data
   link behaviour, and its own return/land actions.
2. **Kestrel's supervisor** evaluates the operator's envelope independently. On
   a critical, airborne condition it records the cause and dispatches RTL
   (rate-limited and de-duplicated, with a 20 s cooldown). Link loss, EKF
   failure, critical battery and geofence breach are actionable; warnings are
   surfaced without moving the aircraft.

The gateway adds a third guard: if a mission is running and the hub stops
sending liveness traffic for 12 s, the aircraft is commanded home. Details and
the complete rule table are in [docs/OPERATIONS.md](docs/OPERATIONS.md).

## Testing

* `server/test/` covers the shared domain, simulator, safety rules, mission
  store (including corrupt files), recorder, HTTP API (including forced-ROS 2
  offline behaviour) and the WebSocket hub.
* `ros2_ws/src/drone_gateway/test/test_model.py` covers quaternion/coordinate
  conversions, telemetry assembly, invalid sensor handling and mission
  sequencing. It needs Python only; `npm run verify` runs it when available.
* `npm run verify` additionally boots a real hub and checks REST, the seeded
  mission library, static hosting and a WebSocket snapshot.

## Limitations

* The built-in simulator is a behaviour model, not aerodynamics; use SITL for
  controller-level work.
* Offboard missions require a continuous laptop link. On link loss the gateway
  returns home, but a real aircraft should also carry an RC link and PX4
  failsafes.
* No MAVLink, no mission upload to PX4, no geofence upload: the supervisor's
  envelope is enforced by the hub, not the flight controller.
* SITL on Windows requires WSL2; there is no Docker path in this repo (multi-GB
  images conflict with the intended low-storage setup).
