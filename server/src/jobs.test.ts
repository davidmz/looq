import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startJobs } from './jobs.ts';

test('jobs run on their interval, never overlap, and a failure is logged', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const errors: string[] = [];
  let runs = 0;
  let release: () => void = () => {};
  const stop = startJobs(
    [
      {
        name: 'slow',
        everyMs: 1000,
        run: () => {
          runs++;
          return new Promise<void>((resolve) => {
            release = resolve;
          });
        },
      },
      {
        name: 'broken',
        everyMs: 1000,
        run: () => {
          throw new Error('boom');
        },
      },
    ],
    { error: (_e, msg) => errors.push(msg) },
  );
  t.mock.timers.tick(1000);
  t.mock.timers.tick(1000);
  t.mock.timers.tick(1000);
  assert.equal(runs, 1, 'a run does not start while the previous one goes');
  release();
  await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(1000);
  assert.equal(runs, 2);
  assert.deepEqual(errors, [
    'job broken failed',
    'job broken failed',
    'job broken failed',
    'job broken failed',
  ]);
  stop();
  t.mock.timers.tick(5000);
  assert.equal(runs, 2);
});
