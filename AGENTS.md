# Development Guidelines

## Language & Documentation

- Write code comments and commit messages in English.
- Primary documentation (`README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `docs/*.md`) is in English. Keep the corresponding `*.ru.md` Russian translations in sync when editing docs.
- The web UI supports English and Russian; keep both locales in sync when adding or changing UI text.

## Repository Layout

- `server/` — Hub API, SQLite storage, and background jobs (Node.js 24+, TypeScript run directly without a build step, Fastify, `node:sqlite`).
- `web/` — Web client (React 19, Vite, Mantine, TanStack Query, uPlot).
- `agent/` — Go agent (`cmd/looq-agent`, `cmd/fakehub`, built-in collectors in `internal/builtin/`) and packaging/plugins in `agent/dist/`.
- `deploy/` — Docker Compose stack, Caddyfile example, and offsite backup scripts.
- `scripts/` — Local dev launcher (`dev.mjs`) and deployment config tests.

## Testing & Verification

Every code change must be accompanied by tests. Run the checks covering your changes before finishing:

- **Server:** `pnpm --dir server check` (typecheck, Biome lint/format, tests with coverage)
- **Web:** `pnpm --dir web check` (typecheck, Biome lint/format, Vitest)
- **Both Hub packages:** `just check`
- **Go agent:** `cd agent && go test ./...`
- **Agent scripts & deploy tests:** `node --test agent/dist/` and `node --test scripts/`

## OpenAPI & Client Types

When changing server routes or request/response schemas, regenerate the OpenAPI spec and client types (tests fail if they drift):

```bash
pnpm --dir server openapi
pnpm --dir web api-types
```

## Versioning

- **Hub:** when asked to bump the version, run `just bump <version>` (e.g. `just bump 0.4.0`). It updates `server/package.json`, `web/package.json`, and `deploy/docker-compose.yml`, and commits the change automatically.
- **Agent:** versioned independently in `agent/VERSION`. Only bump it when the agent itself changes.
