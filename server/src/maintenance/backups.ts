// Backups in the running server: a worker thread makes and checks the copy, old copies rotate.
// The directories with a manifest.json are the source of truth, not a table: restoring an old
// database must not bring back an old list of copies.
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Ctx } from '../app.ts';
import { dbPath } from '../app.ts';
import { nowSec } from '../clock.ts';
import type { Config } from '../config.ts';
import { logEvent } from '../system-events.ts';
import { SERVER_VERSION } from '../version.ts';
import type { Kind, Manifest, Verify } from './backup-core.ts';
import { readManifest, writeJsonAtomic } from './backup-core.ts';
import { inWorker } from './worker-run.ts';

export const backupRoot = (config: Config) => config.backupDir ?? join(config.dataDir, 'backups');

/** The directory name: creation time (UTC) and a random tail. */
export const newBackupId = (nowMs: number) =>
  `${new Date(nowMs).toISOString().replace(/[:.]/g, '-')}-${randomBytes(2).toString('hex')}`;
export const BACKUP_ID = '^\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-\\d{3}Z-[0-9a-f]{4}$';
const BACKUP_ID_RE = new RegExp(BACKUP_ID);
export const isBackupId = (id: string) => BACKUP_ID_RE.test(id);

export type BackupInfo = Manifest & { verify: Verify | null };

const verifyPath = (root: string, id: string) => join(root, id, 'verify.json');

export const recordVerify = (root: string, id: string, verify: Verify) =>
  writeJsonAtomic(verifyPath(root, id), verify);

/** The last check of a copy; unreadable is as good as none. */
function readVerify(root: string, id: string): Verify | null {
  try {
    return JSON.parse(readFileSync(verifyPath(root, id), 'utf8')) as Verify;
  } catch {
    return null;
  }
}

/** Finished copies (with a readable manifest), newest first; a damaged one is skipped. */
export function listBackups(config: Config): BackupInfo[] {
  const root = backupRoot(config);
  if (!existsSync(root)) return [];
  const found: BackupInfo[] = [];
  for (const id of readdirSync(root)) {
    if (!BACKUP_ID_RE.test(id)) continue;
    try {
      found.push({ ...readManifest(root, id), verify: readVerify(root, id) });
    } catch {}
  }
  return found.sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1));
}

/** One backup operation at a time: making a copy and rotating must not overlap. */
const queues = new WeakMap<Ctx, Promise<unknown>>();
function serial<T>(ctx: Ctx, fn: () => Promise<T>): Promise<T> {
  const run = (queues.get(ctx) ?? Promise.resolve()).catch(() => {}).then(fn);
  queues.set(ctx, run);
  return run;
}

async function verifyAndRecord(ctx: Ctx, id: string, actorId: number | null): Promise<Verify> {
  const root = backupRoot(ctx.config);
  const verify = await inWorker<Verify>({
    task: 'verify',
    args: { root, id, now: nowSec(ctx.clock) },
  });
  recordVerify(root, id, verify);
  logEvent(ctx, verify.ok ? 'backup.verified' : 'backup.verify_failed', actorId, {
    id,
    errors: verify.errors,
  });
  return verify;
}

/** Makes a copy and checks it at once; an auto copy is followed by rotation. */
export function runBackup(ctx: Ctx, kind: Kind, actorId: number | null): Promise<BackupInfo> {
  return serial(ctx, async () => {
    const id = newBackupId(ctx.clock.now());
    let manifest: Manifest;
    try {
      manifest = await inWorker<Manifest>({
        task: 'create',
        args: {
          dbPath: dbPath(ctx.config),
          root: backupRoot(ctx.config),
          id,
          kind,
          appVersion: SERVER_VERSION,
          now: nowSec(ctx.clock),
        },
      });
    } catch (e) {
      logEvent(ctx, 'backup.failed', actorId, { kind, error: (e as Error).message });
      throw e;
    }
    logEvent(ctx, 'backup.created', actorId, { id, kind, size: manifest.db.size });
    const verify = await verifyAndRecord(ctx, id, actorId);
    // A copy that failed its check is no reason to delete older ones.
    if (kind === 'auto' && verify.ok) rotate(ctx);
    return { ...manifest, verify };
  });
}

export function verifyBackupById(
  ctx: Ctx,
  id: string,
  actorId: number | null,
): Promise<BackupInfo> {
  return serial(ctx, async () => {
    const verify = await verifyAndRecord(ctx, id, actorId);
    return { ...readManifest(backupRoot(ctx.config), id), verify };
  });
}

/**
 * Only the newest LOOQ_BACKUP_KEEP auto copies stay; manual ones are the person's to delete.
 * The newest copy that passed its check is never deleted: it may be the only good one.
 */
export function rotate(ctx: Ctx): void {
  const root = backupRoot(ctx.config);
  const all = listBackups(ctx.config);
  const auto = all.filter((b) => b.kind === 'auto');
  const lastGood = all.find((b) => b.verify?.ok)?.id;
  for (const old of auto.slice(ctx.config.backupKeep)) {
    if (old.id === lastGood) continue;
    rmSync(join(root, old.id), { recursive: true, force: true });
    logEvent(ctx, 'backup.rotated', null, { id: old.id });
  }
}

/**
 * The daily copy: once the maintenance hour (UTC) has come, if there is no auto copy of today yet.
 * After downtime it catches up the same day.
 */
export async function scheduledBackup(ctx: Ctx): Promise<boolean> {
  const now = new Date(ctx.clock.now());
  if (now.getUTCHours() < ctx.config.maintenanceHour) return false;
  const today = now.toISOString().slice(0, 10);
  const done = listBackups(ctx.config).some(
    (b) => b.kind === 'auto' && new Date(b.createdAt * 1000).toISOString().slice(0, 10) === today,
  );
  if (done) return false;
  await runBackup(ctx, 'auto', null);
  return true;
}
