# 01 — Architecture

Kestrel is split into layers with one rule: **each layer can be reasoned about and
tested without the layer above it.**

## Layer diagram

```mermaid
flowchart TD
  subgraph Web["web/ — React 19 + TypeScript (Vite)"]
    UI[Dashboard: planning, PFD, map, controls, telemetry, event log]
    I18N[i18n EN/FR · PWA · role-gated UI]
  end
  subgraph Server["server/ — Node 22 hub"]
    HTTP[HTTP(S) + auth gate]
    WS[WebSocket fan-out]
    ROUTES[REST routes]
    CORE[Composition root]
    HUB[StateHub]
    MISSION[MissionStore]
    SAFETY[SafetyGuard]
    REC[Recorder]
    SIM[Simulator]
    ROS[Ros2Link]
    MAV[MavlinkLink]
  end
  subgraph Enterprise["enterprise/"]
    AUTH[Auth/RBAC · Audit]
    FLEET[FleetManager]
    STORE[Postgres store]
    PLUG[Plugins · Scenarios]
    PROV[Weather/ADS-B/UTM]
    MET[Metrics]
  end
  subgraph ROS2["ros2_ws/ — rclpy"]
    GW[drone_gateway: telemetry, Offboard follower, commands]
  end
  PX4[PX4 SITL + Gazebo]

  UI -->|REST /api · WS /ws| HTTP
  HTTP --> ROUTES
  WS --> CORE
  ROUTES --> CORE
  CORE --> HUB
  CORE --> MISSION
  CORE --> SAFETY
  CORE --> REC
  CORE --> SIM
  CORE --> ROS
  CORE --> MAV
  AUTH --> CORE
  FLEET --> CORE
  STORE --> MISSION
  PROV --> ROUTES
  MET --> ROUTES
  ROS -->|WS 8765| GW
  MAV -->|MAVLink| PX4
  GW -->|uXRCE-DDS| PX4
  PX4 --> GZ[Gazebo]
```

## Why these boundaries

- **PX4 is the flight controller.** It owns arming checks, estimators, control loops,
  failsafes and actuators. Nothing in Kestrel writes motor commands; the worst Kestrel
  can do is ask PX4 to change mode or fly a setpoint, and PX4 can always refuse.
- **The gateway is the only ROS 2 process.** It translates between DDS and the dashboard
  protocol, so the hub has no rclpy dependency and runs on Windows for demos.
- **The hub is the operations authority.** It serves one browser origin, stores
  missions, records flights, authenticates operators and runs the safety supervisor.
- **The shared domain layer is the contract.** `shared/geo.js`, `mission.js`,
  `safety.js`, `protocol.js`, `mavlink.js` and `format.js` are pure ESM imported by the
  server, the tests and the browser (via the `@shared` Vite alias).

## Data flow

```mermaid
sequenceDiagram
  participant PX4
  participant GW as drone_gateway
  participant Hub
  participant UI
  PX4->>GW: uORB topics (10 Hz)
  GW->>Hub: telemetry frame (WS 8765)
  Hub->>Hub: StateHub + SafetyGuard
  Hub->>UI: snapshot / telemetry (WS /ws, 10 Hz)
  UI->>Hub: command (REST or WS)
  Hub->>GW: validated command
  GW->>PX4: PX4 command / setpoint
  PX4-->>GW: command ack
  GW-->>Hub: ack + event
  Hub-->>UI: ack + event log
```

## Telemetry frame

The wire contract is documented in `shared/protocol.js`. It carries attitude and
heading, local/global position, altitude AGL/MSL, NED velocity, climb rate, battery
(nullable), GNSS (nullable), EKF health, flight mode, arming and failsafe state, home
and mission progress. **Nullable sensor fields are deliberate**: a real PX4 without a
battery or GNSS must not display fabricated values.

## Mission execution

Missions are flown as **Offboard trajectory setpoints** because this PX4 tree exposes
uXRCE-DDS topics but no DDS mission-upload service. The laptop streams the path; PX4
still enforces its own failsafes. With the MAVLink source, `encodeMission()` uploads a
`MISSION_COUNT` + `MISSION_ITEM_INT` sequence so the aircraft can enforce the plan.

## Extension points

| To add… | Do this |
| --- | --- |
| A PX4 topic | Add a candidate in `topics.py`, a subscription type and a field in `TelemetryAssembler.frame` |
| A command | Extend `shared/protocol.js` allowlist, the simulator, the gateway `_execute` and the UI control |
| A telemetry source | Implement the `Ros2Link` event interface (`telemetry`, `state`, `ack`, `gateway-event`) and wire it in `createApp` |
| A plugin | `plugins.register({ name, type, init, read })` |
| A provider | Add a provider with `async snapshot()` to `EnvironmentService` |
| A new locale | Extend the dictionary in `web/src/lib/i18n.ts` |

## Durability

| Path / backend | Contents |
| --- | --- |
| `.data/missions.json` (default) | Mission library, atomic writes, corrupt-file backup and reseed |
| PostgreSQL (`DATABASE_URL`) | Same mission API, `missions`/`recordings`/`audit_events` tables |
| `.data/recordings/<id>.ndjson` | 5 Hz telemetry samples + JSON metadata |
| `.data/audit/audit.ndjson` | Append-only security audit trail |
| `.data/logs/*.log` | PX4, agent and gateway logs from `start-stack.sh` |