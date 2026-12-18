import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import swagger from '@fastify/swagger';
import type {
  FastifyPluginAsyncTypebox,
  TypeBoxTypeProvider,
} from '@fastify/type-provider-typebox';
import Fastify, { LogController } from 'fastify';
import type { Transporter } from 'nodemailer';
import { resolveAccess } from './access.ts';
import { passwordResetRoutes } from './auth/password-reset.ts';
import { authRoutes } from './auth/routes.ts';
import { guard } from './auth/sessions.ts';
import { type Clock, systemClock } from './clock.ts';
import type { Config } from './config.ts';
import { type Db, openDb } from './db/db.ts';
import { errorHandler, notFoundHandler } from './errors.ts';
import { createGeoIp, type GeoIp } from './geoip.ts';
import { graphRoutes } from './graphs/routes.ts';
import { groupRoutes } from './groups/routes.ts';
import { healthRoutes } from './health.ts';
import { enrollRoutes } from './hosts/enroll.ts';
import { hostRoutes } from './hosts/routes.ts';
import { createIngest, type Ingest } from './ingest/ingest.ts';
import { ingestRoutes } from './ingest/routes.ts';
import { createMaintenance, type Maintenance, maintenanceGate } from './maintenance/maintenance.ts';
import { maintenanceRoutes } from './maintenance/routes.ts';
import { createMailer, type Mailer } from './notify/mail.ts';
import { createQueue, type Queue } from './notify/queue.ts';
import { notifyRoutes } from './notify/routes.ts';
import { createTelegramBot, proxiedFetch, type TelegramBot } from './notify/telegram.ts';
import { stateRoutes } from './states/routes.ts';
import { createStates, type States } from './states/states.ts';
import { staticRoutes } from './static.ts';
import { systemEventRoutes } from './system-events.ts';
import { userRoutes } from './users/routes.ts';
import { API_VERSION } from './version.ts';

/** Dependencies shared by route modules and jobs. */
export type Ctx = {
  config: Config;
  db: Db;
  clock: Clock;
  ingest: Ingest;
  states: States;
  /** Undefined without LOOQ_SMTP_URL and LOOQ_MAIL_FROM. */
  mailer?: Mailer;
  telegram: TelegramBot;
  queue: Queue;
  maintenance: Maintenance;
  geoip: GeoIp;
};

/** A route module; it gets ctx when registered. */
export type Routes = (ctx: Ctx) => FastifyPluginAsyncTypebox;

export type AppOptions = {
  clock?: Clock;
  logger?: boolean | { stream: { write(line: string): void } };
  /** A ready database instead of <dataDir>/hub.db (OpenAPI generation). */
  db?: Db;
  /** Mail transport instead of LOOQ_SMTP_URL (tests collect letters). */
  mailTransport?: Transporter;
  /** The fetch the Telegram client uses (tests answer in place of the Bot API). */
  fetch?: typeof fetch;
  /** The fetch the GeoIP updater uses (tests serve a local MMDB instead of the network). */
  geoipFetch?: typeof fetch;
};

/** Believe X-Forwarded-For only for this many proxies from our side (Fastify's number form). */
const trustHops = (hops: number) => (hops > 0 ? (_addr: string, i: number) => i < hops : false);

export const dbPath = (config: Config) => join(config.dataDir, 'hub.db');

export function openCtx(config: Config, opts: AppOptions = {}): Ctx {
  let db = opts.db;
  if (!db) {
    mkdirSync(config.dataDir, { recursive: true });
    db = openDb(dbPath(config));
  }
  const clock = opts.clock ?? systemClock;
  const mailer = createMailer(config, opts.mailTransport);
  const telegram = createTelegramBot(
    db,
    config.secretKey,
    opts.fetch ?? (config.telegramProxy ? proxiedFetch(config.telegramProxy) : undefined),
  );
  const queue = createQueue(db, clock, () => ({
    email: mailer !== undefined,
    telegram: telegram.api() !== undefined,
  }));
  const states = createStates(db, config, clock, queue);
  return {
    config,
    db,
    clock,
    states,
    mailer,
    telegram,
    queue,
    maintenance: createMaintenance(),
    ingest: createIngest(db, config, states, queue),
    geoip: createGeoIp({ db, clock, dataDir: config.dataDir, fetch: opts.geoipFetch }),
  };
}

export async function createApp(config: Config, opts: AppOptions = {}) {
  const ctx = openCtx(config, opts);
  const app = Fastify({
    logger: opts.logger ?? true,
    // Agents send every few seconds: a line per request filled the disk. Errors are still logged (errors.ts).
    logController: new LogController({ disableRequestLogging: true }),
    // Hops of trusted proxies, not "the whole X-Forwarded-For chain" (LOOQ_TRUST_PROXY).
    trustProxy: trustHops(config.trustProxy),
    // Extra body fields are a 400, not silently dropped data: client typos stay visible.
    ajv: { customOptions: { removeAdditional: false } },
  }).withTypeProvider<TypeBoxTypeProvider>();
  app.decorate('ctx', ctx);
  app.addHook('onClose', async () => {
    ctx.telegram.stopPolling();
    ctx.db.close();
  });
  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler(notFoundHandler);

  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: { title: 'Looq API', version: `${API_VERSION}.0.0` },
      components: { securitySchemes: { token: { type: 'http', scheme: 'bearer' } } },
    },
  });
  await app.register(
    async (api) => {
      api.addHook('onRequest', maintenanceGate(ctx));
      // Again after the body is read: a request may have waited for it while a VACUUM started.
      api.addHook('preHandler', maintenanceGate(ctx));
      api.addHook('onRequest', guard(ctx));
      api.addHook('onRequest', resolveAccess(ctx));
      for (const routes of [
        healthRoutes,
        ingestRoutes,
        authRoutes,
        passwordResetRoutes,
        userRoutes,
        hostRoutes,
        enrollRoutes,
        groupRoutes,
        graphRoutes,
        stateRoutes,
        notifyRoutes,
        maintenanceRoutes,
        systemEventRoutes,
      ]) {
        await api.register(routes(ctx));
      }
    },
    { prefix: `/api/v${API_VERSION}` },
  );
  if (config.webDir || config.agentDir) {
    await app.register(staticRoutes({ webDir: config.webDir, agentDir: config.agentDir }));
  }
  return app;
}

declare module 'fastify' {
  interface FastifyInstance {
    ctx: Ctx;
  }
}
