// Making and checking a backup copy. In the server it runs in a worker thread (worker.ts) so a
// long VACUUM INTO or integrity check does not stop request handling; the CLI calls it directly.
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';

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
export const DB_GZ_FILE = 'hub.db.gz';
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

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

/** Locates the database file of a backup: new copies are gzipped, older ones are plain hub.db. */
export function backupDbFile(
  root: string,
  id: string,
): { path: string; compressed: boolean } | null {
  const gz = join(root, id, DB_GZ_FILE);
  if (existsSync(gz)) return { path: gz, compressed: true };
  const plain = join(root, id, DB_FILE);
  if (existsSync(plain)) return { path: plain, compressed: false };
  return null;
}

function counts(db: DatabaseSync): Manifest['counts'] {
  return Object.fromEntries(
    COUNTED.map((t) => [
      t,
      (db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n,
    ]),
  ) as Manifest['counts'];
}

/**
 * A consistent snapshot of a running database (VACUUM INTO also compacts it), compressed with gzip,
 * then the manifest written last: a directory without one is a copy that never finished.
 */
export async function createBackup(o: {
  dbPath: string;
  root: string;
  id: string;
  kind: Kind;
  appVersion: string;
  now: number;
}): Promise<Manifest> {
  const dir = join(o.root, o.id);
  mkdirSync(dir, { recursive: true });
  const raw = join(dir, `${DB_FILE}.tmp`);
  const archive = join(dir, DB_GZ_FILE);
  try {
    const live = new DatabaseSync(o.dbPath);
    try {
      live.exec('PRAGMA busy_timeout = 30000');
      live.exec(`VACUUM INTO '${raw.replaceAll("'", "''")}'`);
    } finally {
      live.close();
    }
    const db = new DatabaseSync(raw, { readOnly: true });
    let schemaVersion: number;
    let tableCounts: Manifest['counts'];
    try {
      schemaVersion = (db.prepare('PRAGMA user_version').get() as { user_version: number })
        .user_version;
      tableCounts = counts(db);
    } finally {
      db.close();
    }
    await pipeline(createReadStream(raw), createGzip(), createWriteStream(archive));
    const manifest: Manifest = {
      format: 1,
      id: o.id,
      kind: o.kind,
      createdAt: o.now,
      appVersion: o.appVersion,
      schemaVersion,
      db: { size: statSync(archive).size, sha256: await sha256File(archive) },
      counts: tableCounts,
    };
    writeFileSync(manifestPath(o.root, o.id), `${JSON.stringify(manifest, null, 2)}\n`);
    return manifest;
  } finally {
    rmSync(raw, { force: true });
  }
}

/**
 * The file is the one the manifest describes, the database is whole, its counts agree.
 * When `extractTo` is provided and verification succeeds, the extracted database is kept at that
 * path so restore can verify and stage the file in one pass; otherwise temporary files are removed.
 */
export async function verifyBackup(o: {
  root: string;
  id: string;
  now: number;
  extractTo?: string;
}): Promise<Verify> {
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
  const file = backupDbFile(o.root, o.id);
  if (!file) errors.push('the database file is missing');
  else if ((await sha256File(file.path)) !== manifest.db.sha256) {
    errors.push('the database differs from the manifest');
  } else {
    let tmp: string | undefined;
    let db: DatabaseSync | undefined;
    try {
      let target = file.path;
      if (file.compressed) {
        tmp = o.extractTo ?? join(o.root, o.id, `${DB_FILE}.verify.${process.pid}.tmp`);
        await pipeline(createReadStream(file.path), createGunzip(), createWriteStream(tmp));
        target = tmp;
      } else if (o.extractTo) {
        tmp = o.extractTo;
        copyFileSync(file.path, tmp);
        target = tmp;
      }
      db = new DatabaseSync(target, { readOnly: true });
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
      if (tmp && (!o.extractTo || errors.length > 0)) rmSync(tmp, { force: true });
    }
  }
  return { at: o.now, ok: errors.length === 0, errors };
}
