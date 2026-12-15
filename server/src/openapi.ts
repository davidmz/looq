import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { openDb } from './db/db.ts';

export const OPENAPI_FILE = join(import.meta.dirname, '..', 'openapi.json');

/** The API contract, built from the same schemas that validate requests. */
export async function generateOpenApi(): Promise<string> {
  // The key encrypts nothing: the database is empty and in memory.
  const config = loadConfig({
    LOOQ_PUBLIC_URL: 'http://localhost',
    LOOQ_SECRET_KEY: Buffer.alloc(32).toString('base64'),
  });
  const app = await createApp(config, { logger: false, db: openDb(':memory:') });
  await app.ready();
  const spec = app.swagger();
  await app.close();
  return `${JSON.stringify(spec, null, 2)}\n`;
}

if (import.meta.main) {
  writeFileSync(OPENAPI_FILE, await generateOpenApi());
  console.log(`Wrote ${OPENAPI_FILE}`);
}
