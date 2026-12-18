#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { run } from './cli.ts';
import { startServer } from './main.ts';
import { SERVER_VERSION } from './version.ts';

try {
  process.loadEnvFile(process.env.LOOQ_ENV_FILE ?? '.env');
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}

const bundleDir = import.meta.dirname;
if (process.env.LOOQ_WEB_DIR === undefined && existsSync(join(bundleDir, 'web'))) {
  process.env.LOOQ_WEB_DIR = join(bundleDir, 'web');
}
if (process.env.LOOQ_AGENT_DIR === undefined && existsSync(join(bundleDir, 'agent'))) {
  process.env.LOOQ_AGENT_DIR = join(bundleDir, 'agent');
}

const args = process.argv.slice(2);
if (args.length === 0 || args[0] === 'serve') {
  await startServer();
} else if (args[0] === '--version' || args[0] === '-v') {
  console.log(SERVER_VERSION);
} else if (args[0] === '--help' || args[0] === '-h') {
  process.exitCode = await run(['help']);
} else {
  process.exitCode = await run(args);
}
