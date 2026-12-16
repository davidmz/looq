import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { fakeClock, loginAs, REQUIRED_ENV, tempDir, testApp } from '../../test/helpers.ts';
import { dbPath } from '../app.ts';
import { run } from '../cli.ts';
import { hubJobs } from '../jobs.ts';
import { getSetting, setSetting } from '../settings.ts';
import { createBackup, manifestPath, readManifest, verifyBackup } from './backup-core.ts';
import {
  backupRoot,
  listBackups,
  newBackupId,
  recordVerify,
  rotate,
  scheduledBackup,
} from './backups.ts';
import { setVacuuming } from './idle.ts';
import { runMaintenance } from './maintenance.ts';
import { purgeTrash } from './trash.ts';
import { runVacuum, vacuumDue } from './vacuum.ts';

const T = 1793630000;
const at = (day: number, hour: number, min = 0) => Date.UTC(2026, 0, day, hour, min);

const disk = (v: number) =>
  `graph disk\ntitle Disk\ncategory disk\nused.value ${v}\nused.warning >80\nused.critical >90\n`;

async function setup(t: TestContext, env: Record<string, string> = {}) {
  const clock = fakeClock(at(2, 4));
  const dir = tempDir();
  const app = await testApp(
    t,
    { LOOQ_DATA_DIR: dir, LOOQ_ALERT_DELAY_SEC: '0', ...env },
    { clock },
  );
  const admin = await loginAs(app, 'admin', 'admin@example.com');
  const host = async (name: string) => {
    const { host, token } = (await admin.post('/hosts', { name })).json();
    const send = async (ts: number, body: string) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/metrics',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain' },
        payload: `@ts ${ts}\n${body}`,
      });
      assert.equal(res.statusCode, 200, res.body);
    };
    return { id: host.id as string, send };
  };
  const journal = () =>
    (
      app.ctx.db.prepare('SELECT kind FROM system_events ORDER BY id').all() as { kind: string }[]
    ).map((r) => r.kind);
  return { app, clock, dir, admin, host, journal, root: backupRoot(app.ctx.config) };
}

test('a manual backup is made and checked; the list and the check are for administrators', async (t) => {
  const s = await setup(t);
  const user = await loginAs(s.app);
  for (const res of [
    await user.get('/admin/backups'),
    await user.post('/admin/backups'),
    await user.post('/admin/backups/2026-01-02T04-00-00-000Z-abcd/verify'),
    await user.get('/admin/events'),
  ]) {
    assert.equal(res.statusCode, 403);
  }

  const created = await s.admin.post('/admin/backups');
  assert.equal(created.statusCode, 201, created.body);
  const b = created.json();
  assert.equal(b.kind, 'manual');
  assert.equal(b.createdAt, Math.floor(s.clock.now() / 1000));
  assert.equal(b.counts.users, 2);
  assert.ok(b.size > 0);
  assert.equal(b.verify.ok, true);
  assert.ok(existsSync(join(s.root, b.id, 'hub.db.gz')));
  assert.deepEqual(readdirSync(join(s.root, b.id)).sort(), [
    'hub.db.gz',
    'manifest.json',
    'verify.json',
  ]);

  const list = (await s.admin.get('/admin/backups')).json();
  assert.deepEqual(
    list.items.map((i: { id: string }) => i.id),
    [b.id],
  );

  s.clock.advance(60_000);
  const again = (await s.admin.post(`/admin/backups/${b.id}/verify`)).json();
  assert.equal(again.verify.ok, true);
  assert.equal(again.verify.at, b.createdAt + 60);
  assert.equal(
    (await s.admin.post('/admin/backups/2026-01-02T04-00-00-000Z-abcd/verify')).statusCode,
    404,
  );
  assert.equal((await s.admin.post('/admin/backups/..%2Fx/verify')).statusCode, 400);
  assert.deepEqual(s.journal(), ['backup.created', 'backup.verified', 'backup.verified']);
});

test('a directory without a manifest is an unfinished copy and is not listed', async (t) => {
  const s = await setup(t);
  mkdirSync(join(s.root, newBackupId(s.clock.now())), { recursive: true });
  assert.deepEqual(listBackups(s.app.ctx.config), []);
});

test('the check finds a changed file, wrong counts, broken references and a missing file', async (t) => {
  const s = await setup(t);
  const now = T;
  const make = async (extra?: () => void) => {
    extra?.();
    const id = newBackupId(s.clock.now() + Math.random() * 1000);
    await createBackup({
      dbPath: dbPath(s.app.ctx.config),
      root: s.root,
      id,
      kind: 'manual',
      appVersion: 'x',
      now,
    });
    return id;
  };
  const verify = (id: string) => verifyBackup({ root: s.root, id, now });

  const good = await make();
  assert.deepEqual(await verify(good), { at: now, ok: true, errors: [] });

  appendFileSync(join(s.root, good, 'hub.db.gz'), 'x');
  assert.match((await verify(good)).errors[0] ?? '', /differs from the manifest/);

  const counts = await make();
  const m = readManifest(s.root, counts);
  m.counts.users += 1;
  writeFileSync(manifestPath(s.root, counts), JSON.stringify(m));
  assert.match((await verify(counts)).errors[0] ?? '', /users: 1 rows, the manifest says 2/);

  const refs = await make(() => {
    s.app.ctx.db.exec('PRAGMA foreign_keys = OFF');
    s.app.ctx.db.exec('INSERT INTO mutes (user_id, host_id, created_at) VALUES (999, 999, 0)');
    s.app.ctx.db.exec('PRAGMA foreign_keys = ON');
  });
  assert.match((await verify(refs)).errors.join(), /foreign_key_check/);
  s.app.ctx.db.exec('DELETE FROM mutes');

  // A damaged file whose manifest was made to match still fails the database's own check.
  const damaged = await make();
  const file = join(s.root, damaged, 'hub.db.gz');
  truncateSync(file, Math.floor(statSync(file).size / 2));
  const dm = readManifest(s.root, damaged);
  dm.db.sha256 = createHash('sha256').update(readFileSync(file)).digest('hex');
  writeFileSync(manifestPath(s.root, damaged), JSON.stringify(dm));
  assert.equal((await verify(damaged)).ok, false);

  const gone = await make();
  writeFileSync(join(s.root, gone, 'hub.db.gz'), '');
  assert.equal((await verify(gone)).ok, false);
  assert.match(
    (await verifyBackup({ root: s.root, id: 'nope', now })).errors[0] ?? '',
    /manifest cannot be read/,
  );
  rmSync(join(s.root, gone, 'hub.db.gz'));
  assert.match((await verify(gone)).errors[0] ?? '', /file is missing/);
});

test('the daily backup runs after the maintenance hour, once a day, and old ones rotate', async (t) => {
  const s = await setup(t, { LOOQ_BACKUP_KEEP: '2' });
  const manual = (await s.admin.post('/admin/backups')).json();
  s.clock.set(at(3, 2, 59));
  assert.equal(await scheduledBackup(s.app.ctx), false, 'before the hour');
  s.clock.set(at(3, 3, 1));
  assert.equal(await scheduledBackup(s.app.ctx), true);
  assert.equal(await scheduledBackup(s.app.ctx), false, 'one a day');
  s.clock.set(at(4, 5));
  assert.equal(await scheduledBackup(s.app.ctx), true, 'catches up later in the day');
  s.clock.set(at(5, 3));
  assert.equal(await scheduledBackup(s.app.ctx), true);
  const kept = listBackups(s.app.ctx.config);
  assert.deepEqual(
    kept.map((b) => b.kind),
    ['auto', 'auto', 'manual'],
  );
  assert.equal(kept[2]?.id, manual.id, 'a manual copy is never rotated away');
  assert.equal(s.journal().filter((k) => k === 'backup.rotated').length, 1);
});

test('a failed backup is journaled and rejects', async (t) => {
  const s = await setup(t, { LOOQ_BACKUP_DIR: tempDir() });
  s.app.ctx.config.dataDir = join(s.dir, 'missing');
  const res = await s.admin.post('/admin/backups');
  assert.equal(res.statusCode, 500);
  assert.deepEqual(s.journal(), ['backup.failed']);
});

test('maintenance runs the backup and PRAGMA optimize once a day, only after the hour', async (t) => {
  const s = await setup(t);
  s.clock.set(at(3, 2));
  await runMaintenance(s.app.ctx);
  assert.deepEqual(listBackups(s.app.ctx.config), []);
  assert.equal(getSetting(s.app.ctx.db, 'optimize_day'), undefined);
  s.clock.set(at(3, 3, 30));
  await runMaintenance(s.app.ctx);
  assert.equal(listBackups(s.app.ctx.config).length, 1);
  assert.equal(getSetting(s.app.ctx.db, 'optimize_day'), '2026-01-03');
  setSetting(s.app.ctx.db, 'optimize_day', 'marker');
  setSetting(s.app.ctx.db, 'optimize_day', '2026-01-03');
  await runMaintenance(s.app.ctx);
  assert.equal(listBackups(s.app.ctx.config).length, 1, 'nothing more the same day');
});

test('VACUUM is due every LOOQ_VACUUM_DAYS, at night, once a day', async (t) => {
  const s = await setup(t, { LOOQ_VACUUM_DAYS: '10' });
  const { ctx } = s.app;
  s.clock.set(at(3, 3, 10));
  assert.equal(vacuumDue(ctx), false, 'the first look only starts the count');
  assert.equal(getSetting(ctx.db, 'last_vacuum'), String(Math.floor(at(3, 3, 10) / 1000)));
  s.clock.set(at(12, 3, 10));
  assert.equal(vacuumDue(ctx), false, 'nine days');
  s.clock.set(at(13, 2, 59));
  assert.equal(vacuumDue(ctx), false, 'not yet night');
  s.clock.set(at(13, 6, 0));
  assert.equal(vacuumDue(ctx), false, 'the night is over');
  s.clock.set(at(13, 3, 10));
  assert.equal(vacuumDue(ctx), true);
  setSetting(ctx.db, 'vacuum_tried', '2026-01-13');
  assert.equal(vacuumDue(ctx), false, 'tried today');
});

test('VACUUM: writes answer 503 meanwhile, reads go on, and silence counts from its end', async (t) => {
  const s = await setup(t);
  const { ctx } = s.app;
  const h = await s.host('db1');
  await h.send(T, disk(50));
  let resumed = 0;
  const resume = ctx.states.resume;
  ctx.states.resume = () => {
    resumed++;
    resume();
  };
  const jobsRan: string[] = [];
  ctx.states.tick = () => {
    jobsRan.push('tick');
  };

  const vacuum = runVacuum(ctx);
  assert.equal(ctx.maintenance.vacuuming, true);
  const metrics = await s.app.inject({
    method: 'POST',
    url: '/api/v1/metrics',
    headers: { authorization: 'Bearer x', 'content-type': 'text/plain' },
    payload: 'a.value 1',
  });
  assert.equal(metrics.statusCode, 503);
  assert.equal(metrics.headers['retry-after'], '30');
  assert.equal(metrics.json().error.code, 'maintenance');
  assert.equal((await s.admin.post('/auth/logout')).statusCode, 503, 'any change waits');
  assert.equal((await s.admin.get('/hosts')).statusCode, 200, 'reads go on');
  await hubJobs(ctx)
    .find((j) => j.name === 'states')
    ?.run();
  assert.deepEqual(jobsRan, [], 'background writers stand still');

  assert.equal(await vacuum, 'done');
  assert.equal(ctx.maintenance.vacuuming, false);
  assert.equal(resumed, 1);
  await hubJobs(ctx)
    .find((j) => j.name === 'states')
    ?.run();
  assert.deepEqual(jobsRan, ['tick']);
  await h.send(T + 10, disk(50));
  assert.equal(getSetting(ctx.db, 'last_vacuum'), String(Math.floor(s.clock.now() / 1000)));
  assert.deepEqual(s.journal(), ['vacuum.done']);
});

test('VACUUM is skipped, and journaled, without free space for a copy of the database', async (t) => {
  const s = await setup(t);
  const { ctx } = s.app;
  ctx.maintenance.freeBytes = () => 100;
  assert.equal(await runVacuum(ctx), 'skipped');
  assert.equal(ctx.maintenance.vacuuming, false);
  const event = ctx.db
    .prepare("SELECT data FROM system_events WHERE kind = 'vacuum.skipped'")
    .get() as {
    data: string;
  };
  const data = JSON.parse(event.data);
  assert.equal(data.free, 100);
  assert.equal(data.need, statSync(dbPath(ctx.config)).size);
  assert.ok(getSetting(ctx.db, 'vacuum_tried'), 'not tried again today');
});

test('the default free space reading gives a number', async (t) => {
  const s = await setup(t);
  assert.ok(s.app.ctx.maintenance.freeBytes(s.dir) > 0);
});

test('maintenance runs VACUUM when due', async (t) => {
  const s = await setup(t, { LOOQ_VACUUM_DAYS: '1' });
  setSetting(s.app.ctx.db, 'last_vacuum', String(Math.floor(at(1, 3) / 1000)));
  s.clock.set(at(3, 3, 10));
  await runMaintenance(s.app.ctx);
  assert.ok(s.journal().includes('vacuum.done'));
});

test('a host in the trash is erased with its history after LOOQ_TRASH_DAYS, in portions', async (t) => {
  const s = await setup(t, { LOOQ_TRASH_DAYS: '7', LOOQ_INGEST_BURST: '1000' });
  const { ctx } = s.app;
  const base = at(2, 4) / 1000; // samples must not be from the future
  const gone = await s.host('gone');
  const kept = await s.host('kept');
  const user = await loginAs(s.app, 'user', 'ann@example.com');
  for (let i = 0; i < 20; i++) {
    await gone.send(base + i * 10, disk(i % 2 ? 95 : 50));
    await kept.send(base + i * 10, disk(50));
  }
  await gone.send(base + 300, `${disk(50)}graph load\ncategory system\nload1.value 1\n`);
  await s.admin.put(`/hosts/${gone.id}/access/${user.id}`, { categories: ['*'] });
  await user.post('/me/mutes', { host: gone.id, until: null });
  // rolled-up levels and a dirty mark
  ctx.db.exec(`INSERT INTO rollup_5m SELECT series_id, 0, 1, 1, 1, 1 FROM samples GROUP BY series_id;
    INSERT INTO rollup_1h SELECT series_id, 0, 1, 1, 1, 1 FROM samples GROUP BY series_id;
    INSERT INTO rollup_1d SELECT series_id, 0, 1, 1, 1, 1 FROM samples GROUP BY series_id;
    INSERT INTO rollup_dirty SELECT '5m', series_id, 0 FROM samples GROUP BY series_id;
    INSERT INTO outbox (dedup_key, user_id, channel, host_id, payload, next_attempt_at, created_at)
      SELECT 'k', ${user.id}, 'email', id, '{}', 0, 0 FROM hosts WHERE public_id = '${gone.id}'`);

  await s.admin.delete(`/hosts/${gone.id}`, { confirmName: 'gone' });
  const count = (table: string) =>
    (ctx.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
  const before = {
    samples: count('samples'),
    series: count('series'),
    events: count('alert_events'),
  };
  assert.ok(before.events > 0);

  s.clock.advance(7 * 86_400_000 - 1000);
  assert.equal(purgeTrash(ctx), 0, 'not yet');
  assert.equal(
    (await s.admin.post(`/hosts/${gone.id}/restore`)).statusCode,
    200,
    'still restorable',
  );
  await s.admin.delete(`/hosts/${gone.id}`, { confirmName: 'gone' });
  s.clock.advance(7 * 86_400_000);

  assert.equal(
    purgeTrash(ctx, { portion: 3, budgetMs: -1 }),
    0,
    'out of time budget: nothing erased',
  );
  assert.equal(count('hosts'), 2, 'the host waits');
  assert.equal(purgeTrash(ctx, { portion: 3 }), 1);

  for (const table of ['host_access', 'mutes', 'outbox', 'alert_events']) {
    assert.equal(count(table), 0, table);
  }
  // the kept host has one series: its rollup rows stay
  for (const table of ['rollup_5m', 'rollup_1h', 'rollup_1d', 'rollup_dirty']) {
    assert.equal(count(table), 1, table);
  }
  assert.deepEqual([count('hosts'), count('graphs')], [1, 1]);
  assert.equal(
    (
      ctx.db.prepare('SELECT count(*) AS n FROM hosts WHERE public_id = ?').get(gone.id) as {
        n: number;
      }
    ).n,
    0,
  );
  assert.ok(
    count('samples') > 0 && count('samples') < before.samples,
    'the other host keeps its samples',
  );
  assert.equal(count('series'), 1);
  assert.deepEqual(ctx.db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.deepEqual(
    s.journal().filter((k) => k === 'host.purged'),
    ['host.purged'],
  );
  assert.equal(purgeTrash(ctx), 0, 'nothing left to do');
});

test('the system journal lists events newest first, by pages', async (t) => {
  const s = await setup(t);
  await s.admin.post('/admin/backups');
  const all = (await s.admin.get('/admin/events')).json();
  assert.equal(all.total, 2);
  assert.deepEqual(
    all.items.map((e: { kind: string }) => e.kind),
    ['backup.verified', 'backup.created'],
  );
  assert.equal(all.items[1].actorId, 1);
  assert.equal(typeof all.items[1].data.size, 'number');
  const page = (await s.admin.get('/admin/events?limit=1&offset=1')).json();
  assert.deepEqual(
    page.items.map((e: { kind: string }) => e.kind),
    ['backup.created'],
  );
  assert.equal(page.total, 2);
});

const cliEnv = (dir: string) => ({ ...REQUIRED_ENV, LOOQ_DATA_DIR: dir });
const capture = () => {
  const lines: string[] = [];
  return { lines, out: (l: string) => lines.push(l) };
};

test('looq backup makes, lists and checks copies; looq restore brings one back', async () => {
  const dir = tempDir();
  const env = cliEnv(dir);
  const sink = capture();
  assert.equal(await run(['backup'], env, sink.out), 1, 'no database yet');
  assert.match(sink.lines[0] ?? '', /no database/);

  await run(['host', 'add', 'first'], env, () => {});
  const made = capture();
  assert.equal(await run(['backup'], env, made.out), 0);
  const id = /^(\S+): ok$/.exec(made.lines[0] ?? '')?.[1] as string;
  assert.ok(id);

  const list = capture();
  assert.equal(await run(['backup', 'list'], env, list.out), 0);
  assert.match(list.lines[0] ?? '', new RegExp(`^${id}  manual  \\d+\\.\\d MB  verified$`));
  assert.equal(await run(['backup', 'verify'], env, list.out), 0, 'the newest by default');
  assert.equal(await run(['backup', 'verify', id], env, list.out), 0);
  assert.equal(await run(['backup', 'verify', 'nope'], env, list.out), 1);

  await run(['host', 'add', 'second'], env, () => {});
  const restored = capture();
  assert.equal(await run(['restore', id], env, restored.out), 0, restored.lines.join('\n'));
  assert.match(restored.lines[0] ?? '', new RegExp(`^Restored backup ${id} from 20`));
  const aside = /in (.+)\.$/.exec(restored.lines[1] ?? '')?.[1] as string;
  assert.ok(existsSync(join(aside, 'hub.db')), 'the current data are set aside');

  const hosts = capture();
  await run(['host', 'list'], env, hosts.out);
  assert.equal(hosts.lines.length, 1);
  assert.match(hosts.lines[0] ?? '', / first /);
});

test('legacy uncompressed hub.db backups still verify and restore', async () => {
  const dir = tempDir();
  const env = cliEnv(dir);
  await run(['host', 'add', 'legacy'], env, () => {});
  const made = capture();
  assert.equal(await run(['backup'], env, made.out), 0);
  const id = /^(\S+): ok$/.exec(made.lines[0] ?? '')?.[1] as string;

  // Replace hub.db.gz with an uncompressed hub.db and update manifest sha256/size
  const backupDir = join(dir, 'backups', id);
  const raw = gunzipSync(readFileSync(join(backupDir, 'hub.db.gz')));
  rmSync(join(backupDir, 'hub.db.gz'));
  writeFileSync(join(backupDir, 'hub.db'), raw);
  const m = readManifest(join(dir, 'backups'), id);
  m.db = { size: raw.length, sha256: createHash('sha256').update(raw).digest('hex') };
  writeFileSync(manifestPath(join(dir, 'backups'), id), JSON.stringify(m));

  assert.equal(await run(['backup', 'verify', id], env, () => {}), 0);
  await run(['host', 'add', 'extra'], env, () => {});
  assert.equal(await run(['restore', id], env, () => {}), 0);
  const hosts = capture();
  await run(['host', 'list'], env, hosts.out);
  assert.equal(hosts.lines.length, 1);
  assert.match(hosts.lines[0] ?? '', / legacy /);
});

test('looq restore refuses a running server, a damaged or newer copy, and an empty list', async () => {
  const dir = tempDir();
  const env = cliEnv(dir);
  await run(['host', 'add', 'first'], env, () => {});
  const made = capture();
  await run(['backup'], env, made.out);
  const id = /^(\S+): ok$/.exec(made.lines[0] ?? '')?.[1] as string;

  writeFileSync(join(dir, 'hub.pid'), String(process.pid));
  const running = capture();
  assert.equal(await run(['restore', id], env, running.out), 1);
  assert.match(running.lines[0] ?? '', /The server is running/);
  writeFileSync(join(dir, 'hub.pid'), '2147483000');

  const newer = join(dir, 'backups', id, 'manifest.json');
  const m = JSON.parse(readFileSync(newer, 'utf8'));
  writeFileSync(newer, JSON.stringify({ ...m, schemaVersion: 999 }));
  const tooNew = capture();
  assert.equal(await run(['restore', id], env, tooNew.out), 1);
  assert.match(tooNew.lines[0] ?? '', /newer server/);
  assert.equal(existsSync(join(dir, 'hub.db.restore.tmp')), false);
  assert.equal(
    readdirSync(dir).some((f) => f.startsWith('pre-restore-')),
    false,
    'failed restore leaves live data untouched',
  );
  writeFileSync(newer, JSON.stringify(m));

  // Corrupt the gzip stream while keeping manifest sha256 matching to exercise extraction failure
  const archive = join(dir, 'backups', id, 'hub.db.gz');
  truncateSync(archive, Math.floor(statSync(archive).size / 2));
  const cm = {
    ...m,
    db: {
      size: statSync(archive).size,
      sha256: createHash('sha256').update(readFileSync(archive)).digest('hex'),
    },
  };
  writeFileSync(newer, JSON.stringify(cm));
  const corrupt = capture();
  assert.equal(await run(['restore', id], env, corrupt.out), 1);
  assert.match(corrupt.lines[0] ?? '', /failed the check/);
  assert.equal(existsSync(join(dir, 'hub.db.restore.tmp')), false);
  assert.equal(
    readdirSync(dir).some((f) => f.startsWith('pre-restore-')),
    false,
    'failed extraction does not move live database aside',
  );

  writeFileSync(newer, JSON.stringify(m));
  appendFileSync(archive, 'x');
  const bad = capture();
  assert.equal(await run(['restore', id], env, bad.out), 1);
  assert.match(bad.lines[0] ?? '', /failed the check/);
  assert.equal(await run(['backup', 'list'], env, () => {}), 0);

  const empty = capture();
  assert.equal(await run(['backup', 'verify'], cliEnv(tempDir()), empty.out), 1);
  assert.match(empty.lines[0] ?? '', /No backups yet/);
});

test('a truncated manifest hides one copy but breaks neither the list nor the maintenance', async (t) => {
  const s = await setup(t);
  const a = (await s.admin.post('/admin/backups')).json();
  s.clock.advance(1000);
  const b = (await s.admin.post('/admin/backups')).json();
  const path = manifestPath(s.root, b.id);
  writeFileSync(path, readFileSync(path, 'utf8').slice(0, 40));
  writeFileSync(join(s.root, a.id, 'verify.json'), '{"at":');

  const list = await s.admin.get('/admin/backups');
  assert.equal(list.statusCode, 200);
  assert.deepEqual(
    list.json().items.map((i: { id: string; verify: unknown }) => [i.id, i.verify]),
    [[a.id, null]],
  );
  assert.equal((await s.admin.post(`/admin/backups/${b.id}/verify`)).statusCode, 404);
  s.clock.set(at(3, 3, 30));
  await runMaintenance(s.app.ctx);
  assert.equal(getSetting(s.app.ctx.db, 'optimize_day'), '2026-01-03', 'the night work went on');
});

test('rotation keeps the newest verified copy even when it is beyond LOOQ_BACKUP_KEEP', async (t) => {
  const s = await setup(t, { LOOQ_BACKUP_KEEP: '1' });
  const { ctx } = s.app;
  const make = async (ok: boolean) => {
    s.clock.advance(1000);
    const id = newBackupId(s.clock.now());
    await createBackup({
      dbPath: dbPath(ctx.config),
      root: s.root,
      id,
      kind: 'auto',
      appVersion: 'x',
      now: Math.floor(s.clock.now() / 1000),
    });
    recordVerify(s.root, id, { at: 0, ok, errors: ok ? [] : ['broken'] });
    return id;
  };
  const good = await make(true);
  await make(false);
  const bad2 = await make(false);
  rotate(ctx);
  assert.deepEqual(
    listBackups(ctx.config).map((b) => b.id),
    [bad2, good],
    'the last good copy stays, the extra bad one goes',
  );
  // with a good newest copy the older ones go as usual
  const fresh = await make(true);
  rotate(ctx);
  assert.deepEqual(
    listBackups(ctx.config).map((b) => b.id),
    [fresh],
  );
});

test('a host cannot be restored once its time in the trash is over', async (t) => {
  const s = await setup(t, { LOOQ_TRASH_DAYS: '7' });
  const h = await s.host('db1');
  await h.send(at(2, 4) / 1000, disk(50));
  await s.admin.delete(`/hosts/${h.id}`, { confirmName: 'db1' });
  s.clock.advance(7 * 86_400_000);
  const res = await s.admin.post(`/hosts/${h.id}/restore`);
  assert.equal(res.statusCode, 409);
  assert.equal(res.json().error.code, 'purge_due');
});

test('looq restore and backup verify refuse an id that is not a backup name', async () => {
  const dir = tempDir();
  const env = cliEnv(dir);
  await run(['host', 'add', 'first'], env, () => {});
  for (const args of [
    ['restore', '../backups/x'],
    ['restore', '..'],
    ['backup', 'verify', '../../etc'],
  ]) {
    const out = capture();
    assert.equal(await run(args, env, out.out), 1, args.join(' '));
    assert.match(out.lines[0] ?? '', /is not a backup id/);
  }
  assert.ok(existsSync(join(dir, 'hub.db')), 'the database is where it was');
});

/** A second connection that holds the write lock, as a VACUUM in the worker would. */
function lockFrom(ctx: { config: Parameters<typeof dbPath>[0] }) {
  const other = new DatabaseSync(dbPath(ctx.config));
  other.exec('BEGIN IMMEDIATE');
  return () => {
    other.exec('COMMIT');
    other.close();
  };
}

test('a write that hits the lock answers 503, and an expired session is not a 500', async (t) => {
  const s = await setup(t);
  const { ctx } = s.app;
  s.clock.advance(31 * 86_400_000);
  const user = await loginAs(s.app, 'admin', 'late@example.com');
  s.clock.advance(31 * 86_400_000);
  setVacuuming(ctx, true);
  const unlock = lockFrom(ctx);
  try {
    const expired = await user.get('/hosts');
    assert.equal(expired.statusCode, 401, 'the cleanup of the session is skipped, not fatal');
  } finally {
    unlock();
    setVacuuming(ctx, false);
  }
  const fresh = await loginAs(s.app, 'admin', 'now@example.com');
  ctx.db.exec('PRAGMA busy_timeout = 0');
  const unlock2 = lockFrom(ctx);
  try {
    const res = await fresh.post('/hosts', { name: 'x' });
    assert.equal(res.statusCode, 503);
    assert.equal(res.headers['retry-after'], '30');
    assert.equal(res.json().error.code, 'maintenance');
  } finally {
    unlock2();
    setVacuuming(ctx, false);
  }
});
