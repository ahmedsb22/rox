# Architecture

Kestrel is split into four layers with one rule: **each layer can be reasoned
about and tested without the layer above it.**

```
┌───────────────────────────────────────────────────────────────────────┐
│ React dashboard (web/)                                                │
│ planning · PFD · map · controls · telemetry · event log               │
└───────────────────────────────┬───────────────────────────────────────┘
                    REST /api   │   WebSocket /ws (snapshot + deltas)
┌───────────────────────────────▼───────────────────────────────────────┐
│ Kestrel hub (server/)                                                 │
│ StateHub · MissionStore · SafetyGuard · Recorder · Command dispatch    │
│ built-in Simulator  ◀── source selection ──▶  Ros2Link                │
└───────────────────────────────┬───────────────────────────────────────┘
                    WS client   │ ws://127.0.0.1:8765
┌───────────────────────────────▼───────────────────────────────────────┐
│ drone_gateway (ros2_ws, rclpy)                                        │
│ topic discovery · telemetry assembly · Offboard follower · commands   │
└───────────────────────────────┬───────────────────────────────────────┘
                    DDS         │ uXRCE-DDS (UDP 8888)
┌───────────────────────────────▼───────────────────────────────────────┐
│ PX4 SITL + Gazebo                                                    │
│ estimators · flight modes · failsafes · motor mixing                 │
└───────────────────────────────────────────────────────────────────────┘
```

## Why these boundaries

**PX4 is the flight controller.** It owns arming checks, estimators, control
loops, failsafes and actuators. Nothing in Kestrel writes motor commands; the
worst thing Kestrel can do is ask PX4 to change mode or fly a setpoint, and PX4
can always refuse.

**The gateway is the only ROS 2 process.** It translates between DDS and the
dashboard protocol. Keeping it separate means the hub has no rclpy dependency,
can run on Windows for demos, and can be tested without ROS. It also means a
firmware topic rename is handled in one place (`topics.py` + `TelemetryAssembler`).

**The hub is the operations authority.** It serves one browser origin, stores
missions, records flights and runs the safety supervisor. If the gateway dies,
the hub can still serve the UI, show the offline link and record the event. If
the hub dies, PX4 keeps flying and its own failsafes apply.

**The shared domain layer is the contract.** `shared/geo.js`, `mission.js`,
`safety.js`, `protocol.js` and `format.js` are pure ESM imported by the server,
the tests and the browser (via the `@shared` Vite alias). Mission validation and
safety thresholds cannot drift between the UI and the server.

## Data flow

1. PX4 publishes uORB topics; `uxrce_dds_client` exposes them as DDS topics under
   `/fmu/out/*`.
2. `drone_gateway` subscribes with best-effort QoS, assembles one frame at 10 Hz
   and broadcasts it over WebSocket.
3. `Ros2Link` forwards frames to the hub's `StateHub`, which keeps the latest
   snapshot, a short telemetry ring and the event log.
4. The hub broadcasts snapshots/deltas to browsers at 10 Hz and records at 5 Hz
   when the recorder is armed.
5. Operator commands travel the reverse path: REST/WebSocket → validated by
   `shared/protocol.js` → simulator or `Ros2Link` → gateway → PX4.

The telemetry frame (`shared/protocol.js` documents the wire contract) carries:
attitude and heading, local/global position, altitude AGL/MSL, NED velocity,
climb rate, battery (nullable), GNSS (nullable), EKF health, flight mode, arming
and failsafe state, home and mission progress. Nullable sensor fields are
deliberate: a real PX4 without a battery or GNSS must not display fabricated
values.

## Mission execution

```
operator            hub                    gateway                 PX4
   │ Start mission    │                       │                     │
   ├─────────────────►│ validate (shared)     │                     │
   │                  ├── cmd mission.start ─►│ stream setpoints    │
   │                  │                       ├────────────────────►│ (1 s pre-stream)
   │                  │                       ├── DO_SET_MODE ─────►│ Offboard
   │                  │                       │◄── nav_state 14 ────┤
   │                  │◄── telemetry progress ┤ 20 Hz setpoints     │
   │                  │                       ├────────────────────►│
```

* A mission is a list of latitude/longitude/altitude-relative waypoints, each
  with speed, hold time and an optional LAND action.
* The gateway converts each target from the **current** global/local position
  pair, so it does not depend on the EKF origin chosen by PX4.
* Arrival uses a distance and altitude tolerance; hold time pauses at the
  waypoint; the last item completes into AUTO_LOITER, or hands a LAND item to
  PX4's land controller.
* Pause switches to AUTO_LOITER and stops setpoints. Resume re-enters Offboard
  from the current state.
* The hub's safety supervisor can issue RTL through the same dispatch path as
  the operator, so every automated action is validated and logged identically.

## Gateway concurrency

rclpy runs on the main thread. The WebSocket server runs its own asyncio thread.
Shared state is narrow and explicit:

* PX4 callbacks update the assembler under an `RLock`.
* Browser messages go into a bounded `queue.Queue`; the 20 Hz control timer
  drains it. This keeps command handling on the ROS executor thread.
* Acks/events go into an outbox that the WebSocket broadcaster drains, so the
  control loop never blocks on a slow client.
* Telemetry is built on demand from the latest message cache, with `allow_nan=False`
  so invalid floats cannot poison the wire format.

Late discovery matters in practice: PX4 and Gazebo can take minutes to build and
boot. If `/fmu/out/*` topics are missing, the gateway keeps a 5 s discovery timer
and subscribes as soon as they appear instead of requiring a restart.

## Safety supervisor

`shared/safety.js` is a pure function of telemetry, mission, link age and limits.
`server/src/safety/guard.js` adds operational memory: alerts are emitted once on
raise/clear, actions are de-duplicated per code and globally rate-limited (20 s),
and the automation budget resets when the vehicle disarms.

The envelope (`SAFETY_*` in `.env`) is independent of PX4 parameters on purpose:
it protects the operator's mission, not only the airframe. The trade-off is that
the hub must stay connected for envelope enforcement; PX4's own failsafes cover
the aircraft if it does not.

## Data and durability

| Path | Contents |
| --- | --- |
| `.data/missions.json` | Mission library, atomic writes, corrupt-file backup and reseed |
| `.data/recordings/<id>.ndjson` | 5 Hz telemetry samples + JSON metadata |
| `.data/logs/*.log` | PX4, agent and gateway logs from `start-stack.sh` |

The recorder caps samples (`RECORD_MAX_SAMPLES`) and writes metadata at stop so
files remain self-describing. Recordings are downloadable from the API.

## Failure modes

| Failure | Behaviour |
| --- | --- |
| Gateway absent, `PX4_SOURCE=auto` | Hub starts the built-in simulator and labels it DEMO TELEMETRY |
| Gateway absent, `PX4_SOURCE=ros2` | Hub serves the UI with an offline link; no simulator, no silent substitution |
| PX4 topics late | Gateway retries discovery every 5 s |
| PX4 disconnects | Gateway telemetry goes stale; hub supervisor raises link loss and can RTL (commands will fail while PX4 is gone) |
| Gateway crashes during a mission | PX4 loses the Offboard stream and applies its Offboard-loss failsafe |
| Hub crashes during a mission | Gateway sees no liveness traffic for 12 s and commands RTL |
| Browser disconnects | Flight continues; safety is based on telemetry, not the browser. Reconnect restores the snapshot |
| Corrupt mission file | Store backs it up and reseeds the demo survey |

## Security and scope

The hub and gateway bind to `0.0.0.0` and have **no authentication**. They are
intended for a lab LAN or a single operator laptop. Do not expose ports 8080 or
8765 to an untrusted network. For field use, put both behind a VPN or an
authenticating reverse proxy and restrict the gateway's `ws_host`.

## Extension points

* Add a PX4 topic: add a candidate in `topics.py`, a subscription type and a
  field in `TelemetryAssembler.frame`.
* Add a command: extend `shared/protocol.js` allowlist, the simulator, the
  gateway `_execute`, and the UI control.
* Replace the source: implement the small event interface used by `Ros2Link`
  (`telemetry`, `state`, `ack`, `gateway-event`) and wire it in `createApp`.
* Persist elsewhere: `MissionStore` and `Recorder` are isolated and injected.
