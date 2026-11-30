# Kestrel GCS SDK

Dependency-free JavaScript/TypeScript client for the Kestrel REST + WebSocket API.

## Install

Copy `kestrel-client.mjs` into your project, or import it directly:

```js
import { KestrelClient } from "./sdk/kestrel-client.mjs";
```

## Usage

```js
const kestrel = new KestrelClient({ baseUrl: "http://localhost:8080" });

// Optional: authenticate (when AUTH_ENABLED=true)
await kestrel.login("admin", "change-me-now");

// Live telemetry
kestrel.connect();
kestrel.onTelemetry((frame) => console.log(frame.altRel, frame.groundSpeed));

// Commands (over WebSocket when connected, else REST)
await kestrel.command("arm");
await kestrel.command("takeoff", { altRel: 20 });
await kestrel.runMission?.(mission); // use saveMission + command("mission.start")

// REST helpers
const health = await kestrel.health();
const missions = await kestrel.missions();
const fleet = await kestrel.fleet();
const audit = await kestrel.audit(50);
const env = await kestrel.environment();
```

## Methods

| Method | Description |
| --- | --- |
| `login(username, password)` | Obtain a JWT (when auth is enabled) |
| `health()` | `GET /api/health` |
| `state()` | `GET /api/state` |
| `missions()` | `GET /api/missions` |
| `saveMission(mission)` | `POST /api/missions` |
| `command(action, params)` | Send a command (WS or REST) |
| `fleet()` | `GET /api/fleet` |
| `audit(limit)` | `GET /api/audit` |
| `environment()` | `GET /api/environment` |
| `connect()` / `close()` | Manage the WebSocket |
| `onTelemetry(fn)` / `onEvent(fn)` | Subscribe to live data |