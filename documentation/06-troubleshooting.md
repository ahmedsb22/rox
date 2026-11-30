# 06 — Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| `Wsl/Service/CreateInstance/E_UNEXPECTED` | `wsl --shutdown`, then `wsl --update`. Enable virtualization in BIOS. Re-register the distro if it persists; native Ubuntu avoids it. |
| `make px4_sitl` fails: missing `Micro-XRCE-DDS-Client` / MAVLink | Submodules are empty. Use `bash infra/setup/build-px4.sh --clone`, or `git submodule update --init --recursive` in a real clone. |
| PX4 builds but gateway logs “Waiting for PX4 topics” | Agent not running or wrong port. Start `MicroXRCEAgent udp4 -p 8888`; check `.data/logs/agent.log`; the gateway retries every 5 s. |
| `ros2 topic list` has no `/fmu/*` | Start PX4 before/alongside the agent; confirm `uxrce_dds_client start` in the PX4 console. Set `PX4_UXRCE_DDS_PORT` if changed. |
| Gateway imports fail: `No module named websockets` | `sudo apt-get install -y python3-websockets`; use the system Python ROS uses. |
| Import errors mentioning `px4_msgs` fields | `px4_msgs` branch does not match PX4. Check out the matching branch and rebuild with `colcon`. |
| `Address already in use` on 8080 | `PORT=8090 npm start`. For `npm run dev`, keep 8080 or edit the Vite proxy target. |
| Gazebo exits with a display error | Use `HEADLESS=1` (default). For the GUI, ensure WSLg works (`echo $DISPLAY`) or use desktop Ubuntu. |
| Offboard mode rejected | Arm first, pass preflight, keep the 1 s setpoint pre-stream. The gateway reports the refusal in the event log. |
| Mission starts then immediately returns | Hub stopped sending liveness for 12 s, or PX4 left Offboard. Check `gateway.offboard-lost` / `gateway.dashboard-lost`. |
| Dashboard shows ROS 2 but no telemetry | Gateway connected but PX4 topics missing/stale. Check `/drone/gateway_health` and `.data/logs/gateway.log`. |
| MAVLink link never connects | Verify `MAVLINK_URL` (e.g. `tcp://127.0.0.1:5760`), the aircraft is streaming heartbeats, and the port is reachable. |
| 401 on every API call | Auth is enabled but no token. `POST /api/auth/login` then send `Authorization: Bearer <token>` (or `?token=` on WS). |
| 403 on a command | The role is too low (e.g. viewer). Use an operator/admin account. |
| `DATABASE_URL` set but app errors on start | PostgreSQL unreachable or `pg` not installed. Check the URL, or unset `DATABASE_URL` to use the JSON store. |
| TLS enabled but browser warns | Use a trusted certificate, or terminate TLS at a reverse proxy with a real cert. |
| Low disk | `rm -rf .px4/build` rebuilds; remove unused ROS/Gazebo packages deliberately, not the PX4 checkout. |
| `npm run verify` skips gateway tests | Python not installed; install `python3` to run them. |
| SBOM script fails | Requires npm 9+ (`npm sbom`). Upgrade npm or run in CI. |

## Where to look

| What | Where |
| --- | --- |
| Hub logs | stdout (`.data/logs` only for the SITL stack) |
| Gateway logs | `.data/logs/gateway.log` |
| PX4 logs | `.data/logs/px4.log` |
| Agent logs | `.data/logs/agent.log` |
| Audit trail | `.data/audit/audit.ndjson` or `GET /api/audit` |
| Event log | Dashboard right column, or `GET /api/state` |
| Recordings | `.data/recordings/` or `GET /api/recordings` |