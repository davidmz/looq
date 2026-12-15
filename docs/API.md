# Hub API and Agent Protocol

**English** · [Русский](API.ru.md)

All Hub routes live under `/api/v1`. The exact machine-readable schema for all requests and responses is generated from code in [`server/openapi.json`](../server/openapi.json).

## General API Rules

- **Error format:** `{ "error": { "code": "...", "message": "...", "details": ... } }`. Unknown fields in JSON bodies return `400`.
- **Lists:** `{ "items": [...], "total": N }` with `limit` and `offset` parameters.
- **Web client auth:** `looq_session` cookie. All mutating requests require `Content-Type: application/json` and an `X-Requested-With` header.
- **Agent auth:** `Authorization: Bearer <token>` (`POST /api/v1/metrics` only).
- **Access control:** inaccessible hosts, groups, categories, or graphs return `404`.
- **Optimistic concurrency:** `PATCH` on hosts, groups, users, and thresholds requires `If-Match: "<version>"` (`428` if missing, `412` on version mismatch).
- **Maintenance:** during database `VACUUM`, all mutating requests (including `POST /api/v1/metrics`) return `503` with `Retry-After`; reads continue to work.
- **Timestamps:** graph data and event timestamps are Unix seconds.

## Route Groups

| Group | Example paths | Purpose |
|---|---|---|
| Service | `GET /healthz`, `GET /server-info` | Health check, versions, mail/Telegram availability |
| Auth | `POST /auth/login`, `/auth/logout`, `/auth/invite/*`, `/auth/password-reset*` | Sessions, invites, password reset |
| Agent | `POST /metrics` | Ingest a batch of metrics and reports |
| Hosts & groups | `/hosts`, `/hosts/:id`, `/hosts/:id/token`, `/groups` | Manage hosts, tokens, archive, trash, and groups |
| Graphs & data | `GET /hosts/:id/graphs/:key`, `GET /hosts/:id/data` | Graph metadata, data points, thresholds, alert bands |
| States | `GET /alerts`, `GET /events` | Active problems and state transition history |
| Users & profile | `/me`, `/me/mutes`, `/users`, `/invites` | Profile, mutes, user management, and permissions |
| Admin | `/admin/telegram`, `/admin/backups`, `/admin/events` | Telegram bot, backups, system journal |

See [`server/openapi.json`](../server/openapi.json) for full parameters and response schemas.

## Agent Protocol (`POST /api/v1/metrics`)

```http
POST /api/v1/metrics
Authorization: Bearer <token>
Content-Type: text/plain; charset=utf-8
```

### Body Format

The request body is raw plugin output (see [PLUGINS.md](PLUGINS.md)) separated by control lines starting with `@`:

```text
@version 0.4.6
@os linux
@os_version Ubuntu 24.04.1 LTS, kernel 6.8.0
@arch amd64
@hostname web1
@ts 1793630000
@plugin cpu
graph cpu
title CPU usage
stack yes
user.type COUNTER
user.value 1234567
system.type COUNTER
system.value 345678
@plugin load
load.value 0.42
@plugin apt_updates
report package_updates
cols Package	Current	Available	STATUS
row curl	8.5.0	8.5.1	WARN
```

| Control line | Purpose |
|---|---|
| `@ts <unix-seconds>` | Starts a sample. A single request may contain multiple `@ts` blocks (e.g. when flushing a buffer after a network outage). |
| `@plugin <name>` | Starts a plugin's output. Sets the default graph ID and is part of the report snapshot key. |
| `@version`, `@os`, `@os_version`, `@arch`, `@hostname` | Agent and host metadata (optional). |

### Limits and Responses

- Maximum body size: `LOOQ_MAX_BODY` (1 MiB by default).
- Maximum series per host: `LOOQ_MAX_SERIES` (500 by default).
- `200` response: `{ "accepted": <count of new graph points>, "warnings": [{ "line": N, "message": "..." }] }`. Parser warnings are visible on the host page in the UI.
- Points with timestamps outside the accepted window (`now + LOOQ_MAX_FUTURE_SEC` and `now - LOOQ_RETAIN_RAW_HOURS` with margin) are dropped with a warning.

| Status | Reason | Expected agent behavior |
|---|---|---|
| `2xx` | Accepted | Remove sent samples from buffer |
| `401`, `403` | Unknown or revoked token | Keep buffer, retry every 5 minutes |
| `429`, `503` | Rate limit or maintenance (`VACUUM`) | Keep buffer, wait `Retry-After` (default 10 s) |
| `400`, `413`, `422` | Bad payload or body too large | Drop batch, log error |
| Network error, `5xx` | Transient failure | Keep buffer, retry with backoff (1 → 60 s) |
