# Looq Hub web client

React 19, Vite, Mantine, TanStack Query, uPlot. Contributing and checks: [CONTRIBUTING.md](../CONTRIBUTING.md).

| Command | |
|---|---|
| `pnpm dev` | Dev server on :5173, proxies `/api` to the Hub on `localhost:3000` (`LOOQ_API` overrides) |
| `pnpm build` | Production build into `dist/` |
| `pnpm api-types` | Regenerate `src/api/schema.d.ts` from `../server/openapi.json` (a test compares it) |
| `pnpm check` | `tsc` + Biome + Vitest |
| `pnpm e2e` | Playwright against the real `../server` on a temporary data directory (phone and desktop) |

Development: in `../server` copy `.env.example` to `.env`, set `LOOQ_SECRET_KEY`, run `pnpm dev`
(it logs the first administrator's invite link); then `pnpm dev` here.
