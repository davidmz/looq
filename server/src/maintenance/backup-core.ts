// Making and checking a backup copy. Synchronous: in the server it runs in a worker thread
// (worker.ts) so a long VACUUM INTO does not stop request handling; the CLI calls it directly.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** auto: the daily copy, rotated; manual: asked for by a person, never deleted by rotation. */
export type Kind = 'auto' | 'manual';

export type Manifest = {
  format: 1;
  id: string;
  kind: Kind;
  /** Unix seconds. */
  createdAt: number;
  appVersion: string;
  schemaVersion: number;
  db: { size: number; sha256: string };
  /** Rows of the main tables: a copy that lost rows fails the check. */
  counts: Record<(typeof COUNTED)[number], number>;
};

export type Verify = { at: number; ok: boolean; errors: string[] };

export const DB_FILE = 'hub.db';
const COUNTED = ['users', 'hosts', 'groups', 'graphs', 'series', 'alert_events'] as const;

export const manifestPath = (root: string, id: string) => join(root, id, 'manifest.json');
export const readManifest = (root: string, id: string) =>
  JSON.parse(readFileSync(manifestPath(root, id), 'utf8')) as Manifest;

/** A reader never sees half a file: written aside, then renamed over. */
export function writeJsonAtomic(path: string, data: unknown): void {
  const tmp = `${path}.tmp`;
  writeFileSync(
    tmp,
    `${JSON.stringify(data, null, 2)}
`,
  );
  renameSync(tmp, path);
}

const sha256File = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

function counts(db: DatabaseSync): Manifest['counts'] {
  return Object.fromEntries(
    COUNTED.map((t) => [
      t,
      (db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n,
    ]),
  ) as Manifest['counts'];
}

/**
 * A consistent snapshot of a running database (VACUUM INTO also compacts it), then the manifest,
 * written last: a directory without one is a copy that never finished.
 */
export function createBackup(o: {
  dbPath: string;
  root: string;
  id: string;
  kind: Kind;
  appVersion: string;
  now: number;
}): Manifest {
  const dir = join(o.root, o.id);
  mkdirSync(dir, { recursive: true });
  const snapshot = join(dir, DB_FILE);
  const live = new DatabaseSync(o.dbPath);
  try {
    live.exec('PRAGMA busy_timeout = 30000');
    live.exec(`VACUUM INTO '${snapshot.replaceAll("'", "''")}'`);
  } finally {
    live.close();
  }
  const db = new DatabaseSync(snapshot, { readOnly: true });
  let manifest: Manifest;
  try {
    manifest = {
      format: 1,
      id: o.id,
      kind: o.kind,
      createdAt: o.now,
      appVersion: o.appVersion,
      schemaVersion: (db.prepare('PRAGMA user_version').get() as { user_version: number })
        .user_version,
      db: { size: statSync(snapshot).size, sha256: sha256File(snapshot) },
      counts: counts(db),
    };
  } finally {
    db.close();
  }
  writeFileSync(manifestPath(o.root, o.id), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

/** The file is the one the manifest describes, the database is whole, its counts agree. */
export function verifyBackup(o: { root: string; id: string; now: number }): Verify {
  const errors: string[] = [];
  let manifest: Manifest;
  try {
    manifest = readManifest(o.root, o.id);
  } catch (e) {
    return {
      at: o.now,
      ok: false,
      errors: [`the manifest cannot be read: ${(e as Error).message}`],
    };
  }
  const snapshot = join(o.root, o.id, DB_FILE);
  if (!existsSync(snapshot)) errors.push('the database file is missing');
  else if (sha256File(snapshot) !== manifest.db.sha256) {
    errors.push('the database differs from the manifest');
  } else {
    let db: DatabaseSync | undefined;
    try {
      db = new DatabaseSync(snapshot, { readOnly: true });
      const integrity = db.prepare('PRAGMA integrity_check').all() as { integrity_check: string }[];
      if (integrity[0]?.integrity_check !== 'ok' || integrity.length !== 1) {
        errors.push(`integrity_check: ${integrity.map((r) => r.integrity_check).join('; ')}`);
      }
      if (db.prepare('PRAGMA foreign_key_check').all().length > 0) {
        errors.push('foreign_key_check: broken references');
      }
      const actual = counts(db);
      for (const t of COUNTED) {
        if (actual[t] !== manifest.counts[t]) {
          errors.push(`${t}: ${actual[t]} rows, the manifest says ${manifest.counts[t]}`);
        }
      }
    } catch (e) {
      errors.push(`the database cannot be opened: ${(e as Error).message}`);
    } finally {
      db?.close();
    }
  }
  return { at: o.now, ok: errors.length === 0, errors };
}
