// A worker thread for the slow database jobs: node:sqlite is synchronous, so VACUUM or VACUUM INTO
// in the main thread would stop every request for as long as it takes. One job, one thread.
import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';
import { createBackup, verifyBackup } from './backup-core.ts';

type Job =
  | { task: 'create'; args: Parameters<typeof createBackup>[0] }
  | { task: 'verify'; args: Parameters<typeof verifyBackup>[0] }
  | { task: 'vacuum'; args: { dbPath: string } };

async function run(job: Job): Promise<unknown> {
  switch (job.task) {
    case 'create':
      return await createBackup(job.args);
    case 'verify':
      return await verifyBackup(job.args);
    case 'vacuum': {
      const db = new DatabaseSync(job.args.dbPath);
      try {
        db.exec('PRAGMA busy_timeout = 60000');
        db.exec('VACUUM');
        db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      } finally {
        db.close();
      }
      return null;
    }
  }
}

try {
  parentPort?.postMessage({ ok: true, result: await run(workerData as Job) });
} catch (e) {
  parentPort?.postMessage({ ok: false, error: (e as Error).message });
}
