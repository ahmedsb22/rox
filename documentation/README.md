# Kestrel GCS Documentation

Complete, operator- and engineer-facing documentation for Kestrel GCS.

| Document | Contents |
| --- | --- |
| [01 — Architecture](01-architecture.md) | Layers, data flow, extension points, Mermaid diagrams |
| [02 — Workflows](02-workflows.md) | Step-by-step flight, mission, safety and enterprise workflows with sequence diagrams |
| [03 — Commands & WSL](03-commands-wsl.md) | Every install, build, run, test and verification command (Windows + WSL2) |
| [04 — Enterprise](04-enterprise.md) | Auth/RBAC, TLS, audit, fleet, MAVLink, PostgreSQL, Docker, Kubernetes, CI, SBOM, SDK |
| [05 — Safety model](05-safety.md) | Three-layer safety, rule table, state machine, failure modes |
| [06 — Troubleshooting](06-troubleshooting.md) | Symptom → cause → fix, WSL/PX4/ROS 2/MAVLink/Docker |

> All diagrams are [Mermaid](https://mermaid.js.org/) and render natively on GitHub.

## Quick links

- Demo (Node only): `npm install && npm run build && npm start` → <http://localhost:8080>
- Full SITL: see [03 — Commands & WSL](03-commands-wsl.md)
- Enterprise: see [04 — Enterprise](04-enterprise.md)
- API schema: [`openapi/openapi.json`](../openapi/openapi.json) served at `/api/openapi.json`