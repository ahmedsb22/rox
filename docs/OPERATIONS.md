# Operations

How to fly a mission in Kestrel, what the safety layer does, and what to check
when behaviour is unexpected. This is a lab/SITL operations guide, not a
certified flight manual.

## Roles

* **Operator**: plans, arms, starts missions, can always RTL, land or terminate.
* **PX4**: owns the aircraft, accepts or rejects every command, applies failsafes.
* **Kestrel supervisor**: independently enforces the operator's envelope and can
  return the aircraft home.
* **Gateway**: keeps PX4 and the dashboard connected; returns home if the
  dashboard disappears during a mission.

## Preflight

The checklist in **Flight controls** must be fully green before arming:

| Check | Passes when |
| --- | --- |
| Command link | Hub WebSocket to the gateway is open (or simulator is running) |
| GNSS 3D fix | PX4 fix ≥ 3D; satellite count, when reported, ≥ `SAFETY_MIN_SATELLITES` (default 6) |
| Estimator | EKF reports valid local XY and Z (and tilt alignment when flags are available) |
| Battery | Remaining > low-battery threshold (default 25%) |
| Mission | The active plan validates with no errors |

Also confirm the source badge: **DEMO TELEMETRY** means no aircraft is flying.
For SITL, the badge must read **ROS 2** and the telemetry age must be under 1 s.

## Flying

1. **Arm** — click Arm, confirm the dialog. PX4 runs its own arming checks; a
   rejection appears in the event log via `vehicle_command_ack`.
2. **Take off** — set the AGL altitude (default 15 m) and confirm. The gateway
   sends PX4 `NAV_TAKEOFF` at home altitude + AGL.
3. **Start mission** — only enabled when armed and the plan is valid. The
   gateway pre-streams setpoints for one second, then requests Offboard.
4. **Monitor** — mission progress shows the current waypoint; PFD, map trail,
   battery, link age and alerts update at 10 Hz.
5. **Pause / Resume** — pause switches to AUTO_LOITER and stops setpoints;
   resume re-enters Offboard.
6. **Stop** — stops the mission and holds in Loiter.
7. **Return / Land** — PX4-native RTL or land. Both stop the Offboard stream.
8. **Disarm** — only when landed.

Keyboard: `A` arm/disarm, `T` takeoff, `H` hold, `R` return, `L` land, `P` plan
mode, `F` follow, `?` help, `Esc` cancel. Destructive actions (takeoff, RTL,
land, termination) require confirmation.

### Emergency termination

**Emergency → Terminate flight** sends `VEHICLE_CMD_DO_FLIGHTTERMINATION` after
an explicit confirmation. This stops motors immediately and is intended only for
immediate danger to people or property. It is not a landing.

## Safety supervisor rules

Evaluated every 500 ms by the hub, independent of PX4's own failsafes.

| Code | Severity | Condition | Automatic action |
| --- | --- | --- | --- |
| `link.lost` | critical | No telemetry for `linkLostMs` (3 s) or link offline | RTL |
| `link.degraded` | warning | No telemetry for `linkWarnMs` (1.5 s) | — |
| `ekf.unhealthy` | critical if armed | EKF flags/validity say the estimate is bad | RTL when airborne |
| `gps.no-fix` | warning/info | Fix < 3D | — |
| `gps.few-satellites` | warning/info | Satellites < 6 (only when reported) | — |
| `battery.critical` | critical | ≤ 12% | RTL when airborne |
| `battery.low` | warning | ≤ 25% | RTL when airborne |
| `altitude.ceiling` | critical | Above 120 m AGL (configurable) | — |
| `altitude.near-ceiling` | warning | Above 85% of ceiling | — |
| `speed.exceeded` | critical | Ground speed > 1.5× limit | — |
| `speed.high` | warning | Ground speed > limit | — |
| `geofence.breach` | critical | Beyond the mission fence / 300 m | RTL when airborne |
| `geofence.near` | warning | Beyond 90% of the fence | — |
| `fc.failsafe` | warning | PX4 reports a failsafe | — |
| `fc.airborne-disarmed` | critical | Airborne while disarmed | — |
| `flight.rapid-descent` | warning | Descending faster than 6 m/s | — |

Behaviour details:

* Actions are de-duplicated per code and globally rate-limited to one every 20 s.
* The action budget resets on disarm, so every flight gets the same protection.
* Every raise, clear and automated action is written to the event log with its
  cause and the resulting command.
* Warnings never move the aircraft. Only the actions listed above do.
* The supervisor cannot override a PX4 rejection; the ack is logged instead.

The **gateway watchdog** is separate: while a mission is active, if the hub sends
no liveness traffic for 12 s, the gateway commands RTL and stops the mission.
The hub pings every 5 s, so two missed pings trigger it.

PX4's own failsafes (RC loss, datalink loss, Offboard loss, battery, geofence if
configured in PX4) remain active throughout and are the last line of defence.

## Event log and recordings

The event log records system startup, mission changes, commands, PX4 acks,
safety raises/clears, gateway events and recorder state. Use it as the flight
audit trail.

Recording captures 5 Hz telemetry to `.data/recordings/<id>.ndjson` with JSON
metadata (start/end, source, limits). Start/stop from the top bar or
`POST /api/recordings/start|stop`; list and download from `/api/recordings`.

## Simulator faults

Available only in demo mode (**Flight controls → Simulation faults**):

| Fault | Effect |
| --- | --- |
| Battery drop | Forces a rapid discharge; exercises low/critical rules and auto-RTL |
| GPS loss | Fix drops to 0 and satellite count falls; exercises GNSS alerts |
| Link loss | Simulated telemetry stalls; exercises link-loss rules |
| Wind gust | Adds velocity disturbance for map/PFD behaviour |
| Reset sim | Restores a clean, disarmed aircraft at home |

Use them to rehearse the supervisor before flying SITL.

## Post-flight

1. Confirm disarm and landed state.
2. Stop the recorder; download the NDJSON if analysis is needed.
3. Review the event log for warnings and any automated actions.
4. For SITL, stop the stack with Ctrl+C and check `.data/logs/gateway.log` for
   command rejections or reconnects.

## Limits and responsibilities

* Missions are streamed as Offboard setpoints. The laptop is part of the control
  loop; a link loss triggers RTL, but a real aircraft should also carry an RC
  link and PX4 failsafes.
* The hub's envelope is not uploaded to PX4. If the hub dies, PX4 does not know
  the mission fence; PX4's own parameters still apply.
* No authentication. Keep ports 8080 and 8765 on a trusted LAN/VPN.
* SITL is a simulation. Validate any real-aircraft procedure with the appropriate
  regulations, hardware checks and a qualified pilot.
