# Contributing to Looq

**English** · [Русский](CONTRIBUTING.ru.md)

## Repository Layout

- `server/` — Hub API, SQLite storage, and background jobs (Node.js 24+, TypeScript run directly without a build step, Fastify, `node:sqlite`).
- `web/` — web client (React 19, Vite, Mantine, TanStack Query, uPlot).
- `agent/` — Go agent (`cmd/looq-agent`, `cmd/fakehub`, built-in collectors in `internal/builtin/`) and packaging/plugins in `agent/dist/`.
- `deploy/` — Docker Compose files, Caddyfile example, and offsite backup scripts.
- `scripts/` — local dev environment (`dev.mjs`) and configuration tests.

## Requirements

- Node.js 24+ and pnpm (`pnpm@12`)
- Go 1.26+ (to build and test the agent)
- [just](https://just.systems) (optional, convenient for common recipes)

## Local Development

The fastest way to run everything together (Hub, web UI on `:5173`, and a local agent):

```bash
pnpm --dir server install
pnpm --dir web install
just dev
```

Local state (database, keys, tokens, logs) lives in `.dev/` and is gitignored.

For running components individually, see [server/README.md](server/README.md), [web/README.md](web/README.md), and [agent/README.md](agent/README.md).

## Checks

Run checks before submitting changes:

```bash
just check                    # server (tsc, Biome, tests with coverage) and web (tsc, Biome, Vitest)
cd agent && go test ./...     # Go agent tests
pnpm --dir web e2e            # Playwright end-to-end tests (requires installed browsers)
```

## Updating the OpenAPI Schema

If you change server routes or response schemas, regenerate `server/openapi.json` and the client types (tests check that they stay in sync):

```bash
pnpm --dir server openapi
pnpm --dir web api-types
```

## Conventions

- Code comments and commit messages are written in English.
- Every code change is accompanied by tests.
- Bumping the Hub version (`server/package.json`, `web/package.json`, and `deploy/docker-compose.yml`) is done with `just bump <version>`. The agent is versioned independently in `agent/VERSION` and is only bumped when the agent itself changes.
