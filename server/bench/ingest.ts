// Ingest load: N hosts × M series sending every 10 s, written straight through ingest (no HTTP).
// pnpm bench [hosts] [series] [minutes]
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Ctx } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/db/db.ts';
import { createHost } from '../src/hosts/hosts.ts';
import { createIngest } from '../src/ingest/ingest.ts';
import { parse } from '../src/ingest/parse.ts';
import { createQueue } from '../src/notify/queue.ts';
import { runRollups } from '../src/rollups/rollups.ts';
import { createStates } from '../src/states/states.ts';

const [hosts = 100, series = 50, minutes = 60] = process.argv.slice(2).map(Number);
const dir = mkdtempSync(join(tmpdir(), 'looq-bench-'));
const db = openDb(join(dir, 'hub.db'));
const config = loadConfig({
  LOOQ_PUBLIC_URL: 'http://localhost',
  LOOQ_SECRET_KEY: Buffer.alloc(32).toString('base64'),
});
let benchNow = 0;
const clock = { now: () => benchNow * 1000 };
const queue = createQueue(db, clock, () => ({ email: false, telegram: false }));
const states = createStates(db, config, clock, queue);
const ingest = createIngest(db, config, states, queue);
const start = 1793630000;
const ids = Array.from({ length: hosts }, (_, i) => createHost(db, `h${i}`, start).id);

/** One sample: graphs of 5 fields, half of them counters, as built-in metrics look. */
function body(ts: number): string {
  const lines = [`@ts ${ts}`, '@plugin bench'];
  for (let g = 0; g < series / 5; g++) {
    lines.push(`graph g${g}`, 'title Bench', 'category system');
    for (let f = 0; f < 5; f++) {
      const counter = f % 2 === 0;
      if (counter) lines.push(`f${f}.type COUNTER`);
      lines.push(`f${f}.value ${counter ? ts * 100 : Math.random() * 100}`);
    }
  }
  return lines.join('\n');
}

const times: number[] = [];
const rounds = (minutes * 60) / 10;
const began = performance.now();
for (let r = 0; r < rounds; r++) {
  const ts = start + r * 10;
  const text = body(ts);
  for (const id of ids) {
    benchNow = ts;
    const t = performance.now();
    ingest.write(id, parse(text, ts), ts);
    times.push(performance.now() - t);
  }
}
const total = (performance.now() - began) / 1000;
times.sort((a, b) => a - b);
const at = (q: number) => (times[Math.floor(q * (times.length - 1))] ?? 0).toFixed(2);
// Rollups over the same data, as the job would run them after the hour.
benchNow = start + minutes * 60 + 120;
// Rollups read only db, clock and config.
const ctx = { db, ingest, states, clock, config, queue } as unknown as Ctx;
const rollStart = performance.now();
runRollups(ctx);
const rollMs = performance.now() - rollStart;
const rows = (db.prepare('SELECT count(*) AS n FROM samples').get() as { n: number }).n;
db.close();
// Closing checkpoints the WAL into the main file.
const size = statSync(join(dir, 'hub.db')).size;
console.log(`${hosts} hosts × ${series} series, ${minutes} min of data (${times.length} packets)`);
console.log(`packet: median ${at(0.5)} ms, p99 ${at(0.99)} ms, max ${at(1)} ms`);
console.log(`load: ${((total / (minutes * 60)) * 100).toFixed(2)}% of one core in real time`);
console.log(`rollups of the hour: ${rollMs.toFixed(0)} ms`);
console.log(`${rows} samples, ${(size / 1024 / 1024).toFixed(1)} MB (${(size / rows) | 0} B/row)`);
rmSync(dir, { recursive: true, force: true });
