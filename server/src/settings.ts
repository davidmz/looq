// Installation settings kept in the database (the `settings` table): small values the server
// writes itself, such as the bot token or the time of the last VACUUM.
import type { Db } from './db/db.ts';

export const getSetting = (db: Db, key: string) =>
  (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)
    ?.value;

export const setSetting = (db: Db, key: string, value: string) =>
  db
    .prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
    )
    .run(key, value);
