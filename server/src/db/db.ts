import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type Db = DatabaseSync;

/** How long a write waits for a lock; zero during VACUUM (maintenance/idle.ts). */
export const BUSY_TIMEOUT_MS = 5000;

const defaultMigrationsDir = join(import.meta.dirname, 'migrations');

/** The schema version this code expects: the number of migrations. */
export const codeSchemaVersion = (dir = defaultMigrationsDir) =>
  readdirSync(dir).filter((f) => f.endsWith('.sql')).length;

export function openDb(file: string, migrationsDir = defaultMigrationsDir): Db {
  const db = new DatabaseSync(file);
  // busy_timeout first: switching the journal mode already takes a lock, and the CLI may run
  // next to a live server.
  db.exec(`
    PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA synchronous = NORMAL;
  `);
  try {
    migrate(db, migrationsDir);
  } catch (e) {
    db.close();
    throw e;
  }
  return db;
}

/**
 * Runs fn in a transaction; a nested call joins the outer one.
 * fn must be synchronous: no network calls or await inside a transaction.
 */
export function tx<T>(db: Db, fn: () => T): T {
  if (db.isTransaction) return fn();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/** Migrations are NNNN_name.sql files; the applied number lives in PRAGMA user_version. */
export function migrate(db: Db, dir: string): void {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  files.forEach((f, i) => {
    if (Number.parseInt(f, 10) !== i + 1) {
      throw new Error(
        `Migrations must be numbered from 0001 without gaps: expected ${i + 1}, found ${f}`,
      );
    }
  });

  const current = schemaVersion(db);
  if (current > files.length) {
    throw new Error(
      `Database schema version ${current} is newer than the code (${files.length}). Upgrade the server or restore a matching backup.`,
    );
  }
  if (current === files.length) return;

  tx(db, () => {
    for (const f of files.slice(current)) {
      db.exec(readFileSync(join(dir, f), 'utf8'));
    }
    db.exec(`PRAGMA user_version = ${files.length}`);
  });
}

export function schemaVersion(db: Db): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  return row.user_version;
}
