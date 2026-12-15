import { Type } from 'typebox';
import type { Routes } from './app.ts';
import { API_VERSION, SERVER_VERSION } from './version.ts';

const Health = Type.Object({
  status: Type.Literal('ok'),
  version: Type.String(),
  apiVersion: Type.String(),
});

/** What the client needs before login. No secrets here. */
const ServerInfo = Type.Object({
  version: Type.String(),
  apiVersion: Type.String(),
  /** Mail is set up: password reset works and invites are emailed. */
  mail: Type.Boolean(),
  /** The bot's username when Telegram is set up. */
  telegram: Type.Union([Type.String(), Type.Null()]),
});

export const healthRoutes: Routes = (ctx) => async (app) => {
  app.get(
    '/healthz',
    { config: { public: true }, schema: { tags: ['system'], response: { 200: Health } } },
    async () => {
      // A broken database makes the container unhealthy instead of serving errors.
      ctx.db.prepare('SELECT 1').get();
      return { status: 'ok' as const, version: SERVER_VERSION, apiVersion: API_VERSION };
    },
  );
  app.get(
    '/server-info',
    { config: { public: true }, schema: { tags: ['system'], response: { 200: ServerInfo } } },
    async () => ({
      version: SERVER_VERSION,
      apiVersion: API_VERSION,
      mail: ctx.mailer !== undefined,
      telegram: ctx.telegram.username(),
    }),
  );
};
