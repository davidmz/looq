import { createApp } from './app.ts';
import { ensureFirstAdminInvite } from './auth/invites.ts';
import { type Config, ConfigError, loadConfig } from './config.ts';
import { hubJobs, startJobs } from './jobs.ts';
import { removePid, writePid } from './lock.ts';

export async function startServer() {
  let config: Config;
  try {
    config = loadConfig();
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    console.error(e.message);
    process.exitCode = 1;
    return;
  }

  const app = await createApp(config);
  writePid(config.dataDir);
  await app.listen({ host: config.host, port: config.port });

  const firstAdminLink = ensureFirstAdminInvite(app.ctx);
  if (firstAdminLink) {
    app.log.warn(`No users yet. Create the first administrator at: ${firstAdminLink}`);
  }

  const stopJobs = startJobs(hubJobs(app.ctx), app.log);
  app.ctx.telegram.startPolling(app.ctx);
  void app.ctx.geoip.update().catch((e) => app.log.error(e, 'geoip initial update failed'));

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, async () => {
      app.log.info(`${signal}: shutting down`);
      stopJobs();
      await app.close();
      removePid(config.dataDir);
      process.exit(0);
    });
  }
}

if (import.meta.main) await startServer();
