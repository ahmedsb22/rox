# 04 — Enterprise

Enterprise features are **opt-in** and default to the single-node lab behaviour, so the
demo and existing tests are unaffected unless enabled.

## Feature map

| Capability | Flag / config | Module |
| --- | --- | --- |
| Authentication (JWT) | `AUTH_ENABLED`, `AUTH_SECRET`, `AUTH_TTL_SECONDS` | `enterprise/auth` |
| RBAC (viewer/operator/admin) | derived from auth | `enterprise/auth/rbac.js` |
| TLS / wss | `TLS_CERT`, `TLS_KEY` | `server/src/http/server.js` |
| Audit trail | `AUDIT_ENABLED` (defaults to auth) | `enterprise/audit` |
| Multi-vehicle fleet | `FLEET_ENABLED` | `enterprise/fleet` |
| Direct MAVLink | `PX4_SOURCE=mavlink`, `MAVLINK_URL` | `server/src/bridge/mavlink-link.js`, `shared/mavlink.js` |
| PostgreSQL durable store | `DATABASE_URL` | `enterprise/store` |
| Plugins | API | `enterprise/plugins` |
| Scenarios (chaos) | API | `enterprise/scenarios` |
| Weather / ADS-B / UTM | `WEATHER_API_KEY`, `ADSB_URL` | `enterprise/providers` |
| Metrics (Prometheus) | API | `enterprise/obs/metrics.js` |
| OpenAPI | static | `openapi/openapi.json` |
| Docker / K8s | — | `Dockerfile`, `docker-compose.yml`, `k8s/` |
| CI + SBOM | — | `.github/workflows/ci.yml` |
| SDK | — | `sdk/` |

## Authentication & RBAC

```mermaid
flowchart LR
  L[POST /api/auth/login] --> V[scrypt verify]
  V --> J[Issue JWT HS256]
  J --> C[Client stores token]
  C --> R[REST: Authorization: Bearer]
  C --> W[WS: /ws?token=...]
  R --> G{authorize role}
  W --> G
  G -->|allow| A[dispatch + audit]
  G -->|deny| F[403 + audit]
```

Roles are ordered **viewer < operator < admin**. Capabilities (e.g. `command.arm`,
`mission.write`, `user.manage`, `fleet.write`) map to a minimum role in
`enterprise/auth/rbac.js`. The UI gates flight controls for viewers.

Bootstrap admin (first run only):

```dotenv
AUTH_ENABLED=true
AUTH_SECRET=<long random>
AUTH_ADMIN_USER=admin
AUTH_ADMIN_PASSWORD=<strong password>
```

## TLS

Provide both files to enable HTTPS + wss:

```dotenv
TLS_CERT=./certs/server.crt
TLS_KEY=./certs/server.key
```

For production, terminate TLS at a reverse proxy and keep the hub behind a VPN.

## Audit

Append-only NDJSON at `.data/audit/audit.ndjson`, queryable via `GET /api/audit`
(operator+). Records logins, authorization failures, commands, safety automation and
user/fleet changes.

## Fleet

```dotenv
FLEET_ENABLED=true
```

`GET /api/fleet` lists vehicles; `POST /api/fleet {id,label}` adds a simulator vehicle;
`GET /api/vehicles/:id/state` and `POST /api/vehicles/:id/commands` operate per vehicle.
The primary application is registered as the `default` vehicle.

## MAVLink

```dotenv
PX4_SOURCE=mavlink
MAVLINK_URL=tcp://127.0.0.1:5760
```

`shared/mavlink.js` implements MAVLink v2 framing, CRC and a message subset
(HEARTBEAT, COMMAND_LONG, MISSION_ITEM_INT, MISSION_COUNT, SET_GPS_GLOBAL_ORIGIN,
GLOBAL_POSITION_INT, ATTITUDE, GPS_RAW_INT, BATTERY_STATUS, VFR_HUD). `MavlinkLink`
speaks the same event interface as `Ros2Link` and supports mission + geofence upload.

## PostgreSQL

```dotenv
DATABASE_URL=postgres://kestrel:kestrel@localhost:5432/kestrel
```

`PostgresMissionStore` is a drop-in replacement for the JSON store. Schema:
`enterprise/store/schema.sql` (missions, recordings, audit_events). `pg` is loaded
lazily, so the dependency is optional.

## Docker & Kubernetes

```bash
docker compose up --build        # app + PostgreSQL
kubectl apply -f k8s/kestrel.yaml
```

## CI, SBOM, SDK

- CI: `.github/workflows/ci.yml` runs `npm run verify`, generates a CycloneDX SBOM and
  builds the container image.
- SBOM: `npm run sbom` → `sbom.cyclonedx.json`.
- SDK: `sdk/kestrel-client.mjs` (dependency-free REST + WS client).

## Certification & reliability

Kestrel does **not** claim DO-178C/DO-254 certification. It provides the engineering
scaffolding an airworthiness case needs: deterministic tests, a fault-injection
scenario runner, an audit trail, a verification pipeline and this documentation. A real
certification programme would add formal methods, HIL/CHAOS campaigns and an
independent safety assessment.