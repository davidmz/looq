// A pid file tells the CLI that the server is running: restoring a backup under a live server
// would corrupt it, and SQLite alone cannot say whether another process has the file open.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const file = (dataDir: string) => join(dataDir, 'hub.pid');

export const writePid = (dataDir: string) => writeFileSync(file(dataDir), String(process.pid));
export const removePid = (dataDir: string) => rmSync(file(dataDir), { force: true });

/** The pid of a live server using this data directory, or null (no file, or a stale one). */
export function runningPid(dataDir: string): number | null {
  let pid: number;
  try {
    pid = Number(readFileSync(file(dataDir), 'utf8'));
  } catch {
    return null;
  }
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    process.kill(pid, 0);
    return pid;
  } catch (e) {
    // EPERM: the process exists but belongs to someone else
    return (e as NodeJS.ErrnoException).code === 'EPERM' ? pid : null;
  }
}
