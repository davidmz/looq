// Restoring a backup (looq restore <id>): the server is stopped, the copy is checked first, the
// current data are set aside, never deleted.
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { dbPath } from '../app.ts';
import type { Config } from '../config.ts';
import { codeSchemaVersion, openDb } from '../db/db.ts';
import { runningPid } from '../lock.ts';
import { DB_FILE, readManifest, verifyBackup } from './backup-core.ts';
import { backupRoot, isBackupId, newBackupId } from './backups.ts';

export async function restoreBackup(config: Config, id: string, nowMs: number) {
  // The id becomes a path: only the names this server gives are accepted.
  if (!isBackupId(id)) throw new Error(`"${id}" is not a backup id (see: looq backup list)`);
  const pid = runningPid(config.dataDir);
  if (pid !== null) {
    throw new Error(
      `The server is running (pid ${pid}). Stop it first; if it is not running, delete ${join(config.dataDir, 'hub.pid')}.`,
    );
  }
  const root = backupRoot(config);
  const file = dbPath(config);
  mkdirSync(config.dataDir, { recursive: true });
  const staged = `${file}.restore.tmp`;
  try {
    // Extract and verify into a temporary file on the target volume before touching the live DB.
    const verify = await verifyBackup({
      root,
      id,
      now: Math.floor(nowMs / 1000),
      extractTo: staged,
    });
    if (!verify.ok) {
      throw new Error(`The backup failed the check:\n  ${verify.errors.join('\n  ')}`);
    }
    const manifest = readManifest(root, id);
    if (manifest.schemaVersion > codeSchemaVersion()) {
      throw new Error(
        `The backup was made by a newer server (schema ${manifest.schemaVersion}, this one knows ${codeSchemaVersion()}). Upgrade the server.`,
      );
    }
    const aside = join(config.dataDir, `pre-restore-${newBackupId(nowMs)}`);
    mkdirSync(aside, { recursive: true });
    for (const suffix of ['', '-wal', '-shm']) {
      if (existsSync(file + suffix)) renameSync(file + suffix, join(aside, `${DB_FILE}${suffix}`));
    }
    renameSync(staged, file);
    openDb(file).close(); // migrations newer than the copy
    return { manifest, aside };
  } finally {
    rmSync(staged, { force: true });
  }
}
