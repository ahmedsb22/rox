# 02 — Workflows

Every operator and system workflow, with Mermaid diagrams.

## 1. First flight (demo)

```mermaid
sequenceDiagram
  participant O as Operator
  participant UI as Dashboard
  participant Hub
  participant Sim as Simulator
  O->>UI: Open http://localhost:8080
  UI->>Hub: WS /ws connect
  Hub-->>UI: hello (source=sim) + snapshot
  Hub->>Sim: tick 50 Hz
  Sim-->>Hub: telemetry
  Hub-->>UI: telemetry 10 Hz
  O->>UI: Arm (confirm)
  UI->>Hub: cmd arm
  Hub->>Sim: command arm
  O->>UI: Take off (confirm)
  UI->>Hub: cmd takeoff {altRel}
  O->>UI: Start mission (confirm)
  UI->>Hub: mission.run
  Hub->>Sim: mission.start
  Sim-->>Hub: progress
  Hub-->>UI: event log + progress
```

## 2. Full SITL flight

```mermaid
sequenceDiagram
  participant O as Operator
  participant Hub
  participant GW as Gateway
  participant PX4
  participant GZ as Gazebo
  O->>Hub: Arm
  Hub->>GW: cmd arm
  GW->>PX4: VEHICLE_CMD_COMPONENT_ARM_DISARM
  PX4-->>GW: VehicleCommandAck
  GW-->>Hub: ack
  O->>Hub: Take off
  Hub->>GW: cmd takeoff
  GW->>PX4: NAV_TAKEOFF
  O->>Hub: Start mission
  Hub->>GW: mission.set + mission.start
  loop 20 Hz
    GW->>PX4: TrajectorySetpoint
  end
  PX4->>GZ: motor commands
  GZ-->>PX4: sensors
  PX4-->>GW: uORB (10 Hz)
  GW-->>Hub: telemetry
  Hub-->>O: dashboard
```

## 3. Safety automation (RTL)

```mermaid
flowchart TD
  A[Telemetry frame] --> B{Link age > 3s?}
  B -->|yes| R1[RTL · link-lost]
  B -->|no| C{EKF healthy?}
  C -->|no, airborne| R2[RTL · ekf-unhealthy]
  C -->|yes| D{Battery <= 12%?}
  D -->|yes, airborne| R3[RTL · battery-critical]
  D -->|no| E{Outside geofence?}
  E -->|yes, airborne| R4[RTL · geofence-breach]
  E -->|no| F[Warnings only]
  R1 --> G[Rate limit 20s + de-dup]
  R2 --> G
  R3 --> G
  R4 --> G
  G --> H[Dispatch RTL via same path as operator]
  H --> I[Audit + event log]
```

## 4. Mission planning & validation

```mermaid
flowchart LR
  A[Add waypoint on map] --> B[Local validateMission]
  B -->|errors| C[Inline field errors]
  B -->|warnings| D[Advisory warnings]
  B -->|valid| E[Autosave draft 800ms]
  E --> F[POST /api/missions or WS mission.save]
  F --> G[Server normalize + validate]
  G --> H[Persist JSON or Postgres]
  H --> I[Broadcast mission + verdict]
```

## 5. Authentication & RBAC

```mermaid
sequenceDiagram
  participant O as Operator
  participant UI
  participant Hub
  participant DB as UserStore
  O->>UI: username + password
  UI->>Hub: POST /api/auth/login
  Hub->>DB: authenticate (scrypt)
  DB-->>Hub: user {id, role}
  Hub-->>UI: JWT (HS256, exp)
  UI->>Hub: WS /ws?token=JWT
  Hub-->>UI: hello {role}
  O->>UI: Arm
  UI->>Hub: cmd arm
  Hub->>Hub: authorize(role, command.arm)
  alt role < operator
    Hub-->>UI: 403 forbidden (audited)
  else role >= operator
    Hub->>Hub: dispatch + audit
  end
```

## 6. Multi-vehicle fleet

```mermaid
flowchart TD
  OP[Operator] --> FE[Fleet UI]
  FE --> FM[FleetManager]
  FM --> V1[Vehicle default · real link]
  FM --> V2[Vehicle alpha · sim]
  FM --> V3[Vehicle bravo · sim]
  V1 --> H1[StateHub + SafetyGuard]
  V2 --> H2[StateHub + SafetyGuard]
  V3 --> H3[StateHub + SafetyGuard]
  FE -->|GET /api/fleet| FM
  FE -->|GET /api/vehicles/:id/state| FM
  FE -->|POST /api/vehicles/:id/commands| FM
```

## 7. Recording & post-flight

```mermaid
flowchart LR
  A[Start recording] --> B[5 Hz NDJSON append]
  B --> C[Metadata JSON]
  C --> D[Stop recording]
  D --> E[GET /api/recordings]
  E --> F[Download ?download=1]
  F --> G[Analyse / replay]
```

## 8. CI / release

```mermaid
flowchart LR
  P[push/PR] --> CI[GitHub Actions]
  CI --> T[npm run verify]
  T --> S[SBOM CycloneDX]
  S --> D[docker build]
  D --> A[artifact + image]
```