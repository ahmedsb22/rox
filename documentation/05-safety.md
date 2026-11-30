# 05 — Safety model

Two independent layers protect the flight, plus a gateway watchdog.

```mermaid
flowchart TD
  subgraph L1["Layer 1 — PX4 (flight controller)"]
    A[Arming checks] --> B[Estimators / modes]
    B --> C[Failsafes]
    C --> D[Motor mixing]
  end
  subgraph L2["Layer 2 — Kestrel supervisor (hub)"]
    E[Evaluate envelope 500 ms] --> F{Critical & airborne?}
    F -->|yes| G[RTL · rate-limited 20 s]
    F -->|no| H[Warnings only]
  end
  subgraph L3["Layer 3 — Gateway watchdog"]
    I{Mission active & no hub liveness 12 s?}
    I -->|yes| J[RTL]
  end
  D -.-> PX4[PX4 owns aircraft]
  G --> PX4
  J --> PX4
```

## Rule table

Evaluated every 500 ms by the hub, independent of PX4's own failsafes.

| Code | Severity | Condition | Automatic action |
| --- | --- | --- | --- |
| `link.lost` | critical | No telemetry 3 s or link offline | RTL |
| `link.degraded` | warning | No telemetry 1.5 s | — |
| `ekf.unhealthy` | critical if armed | EKF invalid | RTL when airborne |
| `gps.no-fix` | warning/info | Fix < 3D | — |
| `gps.few-satellites` | warning/info | Satellites < 6 | — |
| `battery.critical` | critical | ≤ 12% | RTL when airborne |
| `battery.low` | warning | ≤ 25% | RTL when airborne |
| `altitude.ceiling` | critical | Above 120 m AGL | — |
| `altitude.near-ceiling` | warning | Above 85% of ceiling | — |
| `speed.exceeded` | critical | Ground speed > 1.5× limit | — |
| `speed.high` | warning | Ground speed > limit | — |
| `geofence.breach` | critical | Beyond fence / 300 m | RTL when airborne |
| `geofence.near` | warning | Beyond 90% of fence | — |
| `fc.failsafe` | warning | PX4 failsafe | — |
| `fc.airborne-disarmed` | critical | Airborne while disarmed | — |
| `flight.rapid-descent` | warning | Descending > 6 m/s | — |

## Behaviour

- Actions are de-duplicated per code and globally rate-limited to one every 20 s.
- The automation budget resets on disarm, so every flight gets the same protection.
- Every raise, clear and automated action is written to the event log and audit trail.
- Warnings never move the aircraft; only the listed actions do.
- The supervisor cannot override a PX4 rejection; the ack is logged instead.

## Failure modes

| Failure | Behaviour |
| --- | --- |
| Gateway absent, `PX4_SOURCE=auto` | Hub starts the simulator, labelled DEMO TELEMETRY |
| Gateway absent, `PX4_SOURCE=ros2` | Offline link, no silent substitution |
| MAVLink absent, `PX4_SOURCE=mavlink` | Offline link until the endpoint appears |
| PX4 topics late | Gateway retries discovery every 5 s |
| PX4 disconnects | Link goes stale; supervisor raises link loss and can RTL |
| Gateway crashes during a mission | PX4 Offboard-loss failsafe applies |
| Hub crashes during a mission | Gateway watchdog commands RTL after 12 s |
| Browser disconnects | Flight continues; safety is telemetry-based |
| Corrupt mission file | Store backs it up and reseeds the demo survey |

## State machine (simplified)

```mermaid
stateDiagram-v2
  [*] --> Disarmed
  Disarmed --> Armed: arm
  Armed --> Takeoff: takeoff
  Takeoff --> Loiter: reached altitude
  Loiter --> Mission: mission.start
  Mission --> Paused: pause
  Paused --> Mission: resume
  Mission --> Loiter: stop / complete
  Loiter --> RTL: rtl / safety
  Mission --> RTL: rtl / safety
  RTL --> Landed: touchdown
  Loiter --> Landed: land
  Landed --> Disarmed: auto
  Armed --> Terminated: terminate
  Terminated --> Landed: fall
```