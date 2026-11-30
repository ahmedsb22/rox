# Kestrel GCS

**Mission control for a PX4 drone.** Plan a survey on a map, fly it through PX4 SITL
(PX4 + Gazebo over ROS 2 / uXRCE-DDS) or a direct MAVLink link, and supervise every
flight with a second, independent safety layer that can return the aircraft home on
its own.

The dashboard is a **React 19** SPA served by a small **Node 22** hub. Missions are
validated by one shared domain layer used by the server, the tests and the UI, so what
the operator sees is exactly what the safety supervisor evaluates.

> **Demo works anywhere.** With no ROS 2 gateway running, the hub starts a deterministic
> 50 Hz flight model automatically. You get the full UI, missions, safety automation and
> flight recordings without installing PX4. The top bar says **DEMO TELEMETRY** so
> simulated data is never mistaken for a live aircraft.

---

## Highlights

| Area | Capability |
| --- | --- |
| Mission planning | Click-to-add waypoints, altitude/speed/hold per item, geofence and altitude ceilings, instant validation, autosaved drafts, seeded demo survey |
| Flight | Arm, takeoff, hold, return-to-launch, land, offboard goto, start/pause/resume/stop mission, confirmed flight termination |
| Safety | Independent supervisor for link loss, EKF health, GNSS fix/satellites, battery, altitude/speed envelope, geofence, PX4 failsafe and airborne-disarmed, with automatic RTL and an audit trail |
| PX4 integration | uXRCE-DDS telemetry, PX4-native commands, Offboard setpoint streaming at 20 Hz, command acknowledgements forwarded to the log |
| MAVLink | Direct MAVLink v2 codec + link (TCP/UDP) with mission and geofence upload — no gateway required |
| ROS 2 | `drone_msgs` interfaces + `drone_gateway` (rclpy) with late topic discovery, liveness watchdog and `/drone/gateway_health` |
| Fleet | Multi-vehicle manager with per-vehicle state, safety and routing |
| Security | JWT auth, role-based access control (viewer/operator/admin), TLS/wss, append-only audit log |
| Operations | 5 Hz NDJSON flight recorder, event log, simulator fault injection, weather/ADS-B/UTM providers |
| UX | Mission-control dark theme, primary flight display, pan/zoom/follow map, sparklines, keyboard shortcuts, onboarding, i18n (EN/FR), PWA, accessible dialogs |
| Enterprise | PostgreSQL durable store, Docker/Compose, Kubernetes manifests, OpenAPI, CI, SBOM, SDK |

## Architecture

```mermaid
flowchart LR
  subgraph PX4["PX4 SITL + Gazebo"]
    GZ[Gazebo physics]
  end
  subgraph Bridge["Transport"]
    GW[drone_gateway rclpy]
    MAV[MavlinkLink]
  end
  subgraph Hub["Kestrel hub (Node 22)"]
    SH[StateHub]
    MS[MissionStore]
    SG[SafetyGuard]
    RC[Recorder]
    AU[Auth/RBAC]
    FL[FleetManager]
  end
  UI["React 19 dashboard"]

  GZ -->|uORB| GW
  GW -->|DDS / WS 8765| SH
  MAV -->|MAVLink TCP/UDP| SH
  SH --> MS
  SH --> SG
  SH --> RC
  AU --> SH
  FL --> SH
  SH -->|REST /api + WS /ws| UI
  UI -->|commands| AU
```

Full design notes: [`documentation/01-architecture.md`](documentation/01-architecture.md).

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
build, shell syntax check, optional gateway tests and a live REST/WebSocket smoke test.

## Full PX4 SITL stack (Ubuntu / WSL2)

Needs **Ubuntu 22.04/24.04** and about **6–8 GB** of disk. See
[`documentation/03-commands-wsl.md`](documentation/03-commands-wsl.md) for the complete,
copy-paste command reference.

```bash
bash infra/setup/provision-ubuntu.sh
bash infra/setup/build-px4.sh --clone      # ~2 GB clone + SITL build
bash infra/setup/build-ros2.sh             # px4_msgs + drone_gateway
bash infra/run/start-stack.sh              # Gazebo + PX4 + agent + gateway + hub
```

Then open <http://localhost:8080>; the top bar switches to **ROS 2** (or **MAVLink**)
when a link is connected.

## Enterprise mode

All enterprise features are **opt-in** and default to the single-node lab behaviour.
Copy `.env.example` to `.env` and enable what you need:

```dotenv
AUTH_ENABLED=true
AUTH_SECRET=change-me-to-a-long-random-secret
AUTH_ADMIN_USER=admin
AUTH_ADMIN_PASSWORD=change-me-now
FLEET_ENABLED=true
DATABASE_URL=postgres://kestrel:kestrel@localhost:5432/kestrel
```

Or run the full stack with Docker:

```bash
docker compose up --build   # app on :8080 + PostgreSQL
```

Details: [`documentation/04-enterprise.md`](documentation/04-enterprise.md).

## Repository layout

```
shared/                 Pure domain layer: geo, mission, safety, protocol, mavlink, format
server/                 Node hub: simulator, links, mission store, recorder, safety, REST/WS
enterprise/             Auth/RBAC, audit, fleet, durable store, plugins, scenarios, providers, metrics
web/                    React + TypeScript dashboard (Vite) with PWA and i18n
ros2_ws/src/            drone_msgs + drone_gateway (PX4 uXRCE-DDS, Offboard follower, WS bridge)
infra/                  Ubuntu provisioning, PX4 and ROS 2 builds, one-command SITL stack
openapi/                OpenAPI 3.0 description
sdk/                    Dependency-free JavaScript client
k8s/                    Kubernetes manifests
documentation/          Architecture, workflows, commands, enterprise and safety docs
scripts/                dev runner and full verification pipeline
.data/                  Runtime missions, recordings, logs (gitignored)
```

## Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Hub with `--watch` plus Vite dev server |
| `npm run build` | Production dashboard into `web/dist` |
| `npm start` | Serve the built dashboard and API on port 8080 |
| `npm test` | Hub/domain/enterprise tests (`node:test`) |
| `npm run typecheck` | TypeScript, no emit |
| `npm run verify` | Tests + typecheck + build + shell/Python checks + live smoke test |
| `npm run sbom` | Generate a CycloneDX SBOM |
| `bash infra/run/start-stack.sh` | PX4 SITL, agent, gateway and hub together |

## Testing

- `server/test/` covers the shared domain, simulator, safety, mission store, recorder,
  HTTP API, WebSocket hub and the enterprise modules (auth, RBAC, audit, fleet,
  scenarios, providers, metrics, MAVLink codec).
- `ros2_ws/src/drone_gateway/test/test_model.py` covers quaternion/coordinate
  conversions, telemetry assembly and mission sequencing (Python only).
- `npm run verify` additionally boots a real hub and checks REST, the seeded mission
  library, static hosting and a WebSocket snapshot.

## Security & scope

The hub and gateway bind to `0.0.0.0`. In **lab mode** (default) there is no
authentication — keep ports 8080/8765 on a trusted LAN/VPN. In **enterprise mode**
enable `AUTH_ENABLED`, set a strong `AUTH_SECRET`, and terminate TLS at the hub
(`TLS_CERT`/`TLS_KEY`) or at an authenticating reverse proxy. The supervisor's
envelope is enforced by the hub, not the flight controller; PX4's own failsafes remain
the last line of defence. SITL is a simulation, not a certified flight manual.

## Documentation

- [Architecture](documentation/01-architecture.md)
- [Workflows](documentation/02-workflows.md)
- [Commands & WSL](documentation/03-commands-wsl.md)
- [Enterprise](documentation/04-enterprise.md)
- [Safety model](documentation/05-safety.md)
- [Troubleshooting](documentation/06-troubleshooting.md)

## Limitations

- The built-in simulator is a behaviour model, not aerodynamics; use SITL for
  controller-level work.
- Offboard missions require a continuous link. On link loss the gateway returns home,
  but a real aircraft should also carry an RC link and PX4 failsafes.
- No DO-178C/DO-254 certification is claimed; the repository provides evidence
  templates and a verification pipeline, not a certified airworthiness case.
- SITL on Windows requires WSL2; Docker is provided for the hub, not the multi-GB
  PX4/Gazebo stack.