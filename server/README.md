# Looq Hub server

Node 24, Fastify, `node:sqlite`; TypeScript runs without a build step. Routes and agent protocol: [docs/API.md](../docs/API.md); contributing: [CONTRIBUTING.md](../CONTRIBUTING.md).

## Development

```sh
pnpm install
cp .env.example .env   # set LOOQ_SECRET_KEY: openssl rand -base64 32
pnpm dev                       # logs a link for the first administrator
pnpm looq host add my-laptop   # prints the agent token
looq-agent --hub http://localhost:3000 --token-file token.txt
```

| Command | |
|---|---|
| `pnpm dev` | Server with restart on change |
| `pnpm start` | Server |
| `pnpm test` | Tests |
| `pnpm check` | Types, Biome, tests with coverage |
| `pnpm openapi` | Regenerate `openapi.json` (a test compares it with the code) |
| `pnpm looq …` | Service commands: `host add <name>`, `host list`, `create-admin <email>` |
| `pnpm bench [hosts] [series] [minutes]` | Ingest load without HTTP |

Docker images and installation: [docs/INSTALL.md](../docs/INSTALL.md).
