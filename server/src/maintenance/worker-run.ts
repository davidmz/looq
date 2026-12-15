// Runs a job of worker.ts in a thread and waits for its answer.
import { Worker } from 'node:worker_threads';

export function inWorker<T>(job: { task: string; args: object }): Promise<T> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { workerData: job });
    worker.once('message', (m: { ok: boolean; result?: T; error?: string }) =>
      m.ok ? resolve(m.result as T) : reject(new Error(m.error)),
    );
    worker.once('error', reject);
    worker.once(
      'exit',
      (code) => code !== 0 && reject(new Error(`the ${job.task} thread exited with code ${code}`)),
    );
  });
}
