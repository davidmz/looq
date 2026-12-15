import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import {
  BOT_TOKEN as BOT,
  fakeClock,
  fakeTelegram,
  loginAs,
  mailbox,
  PASSWORD,
  tempDir,
  testApp,
} from '../../test/helpers.ts';
import { dbPath } from '../app.ts';
import { hubJobs } from '../jobs.ts';
import { setVacuuming } from '../maintenance/idle.ts';
import { RETRY_SEC, sendPending } from './send.ts';

const T = 1793630000;

/** A disk graph in percent with thresholds; `free` is a second field. */
const disk = (used: number, extra = '') =>
  `graph disk\ntitle Disk\nvlabel %\ncategory disk\nused.value ${used}\nused.warning >80\nused.critical >90\n${extra}`;
const load = (v: number) =>
  `graph load\ntitle Load\ncategory system\nload1.value ${v}\nload1.critical >5\n`;

async function setup(t: TestContext, env: Record<string, string> = {}, mail = true) {
  const clock = fakeClock(T * 1000);
  const box = mailbox();
  const tg = fakeTelegram();
  const app = await testApp(
    t,
    {
      LOOQ_DATA_DIR: tempDir(),
      LOOQ_ALERT_DELAY_SEC: '0',
      ...(mail && { LOOQ_MAIL_FROM: 'looq@example.com' }),
      ...env,
    },
    { clock, mailTransport: box.transport, fetch: tg.fetch },
  );
  const admin = await loginAs(app, 'admin', 'admin@example.com');
  // everyone who sees a host is notified, administrators included: this one keeps the tests to
  // their own recipients
  const adminMe = await admin.get('/me');
  await admin.patch('/me', { notifyEmail: false }, { 'if-match': adminMe.headers.etag as string });
  const { host, token } = (await admin.post('/hosts', { name: 'db1' })).json();
  const send = async (ts: number, body: string) => {
    clock.set(ts * 1000);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/metrics',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain' },
      payload: `@ts ${ts}\n${body}`,
    });
    assert.equal(res.statusCode, 200, res.body);
  };
  const flush = () => sendPending(app.ctx);
  const outbox = () =>
    app.ctx.db
      .prepare(
        'SELECT user_id, channel, status, attempts, next_attempt_at, last_error FROM outbox ORDER BY id',
      )
      .all()
      .map((r) => ({ ...r }));
  const journal = () =>
    (
      app.ctx.db.prepare('SELECT kind FROM system_events ORDER BY id').all() as { kind: string }[]
    ).map((r) => r.kind);
  /** A user with the given access (all by default); notifications come by default. */
  const subscriber = async (email: string, categories?: string[], patch: object = {}) => {
    const user = await loginAs(app, 'user', email);
    if (categories) await admin.put(`/hosts/${host.id}/access/${user.id}`, { categories });
    else await admin.put(`/hosts/${host.id}/access/${user.id}`, { categories: ['*'] });
    if (Object.keys(patch).length > 0) {
      const me = await user.get('/me');
      assert.equal(
        (await user.patch('/me', patch, { 'if-match': me.headers.etag as string })).statusCode,
        200,
      );
    }
    return user;
  };
  return { app, clock, box, tg, admin, host, send, flush, outbox, journal, subscriber };
}

test('report notifications respect transitions, category grants, levels and host mutes', async (t) => {
  const s = await setup(t);
  const ann = await s.subscriber('ann@example.com', ['system']);
  const bob = await s.subscriber('bob@example.com', ['system'], { notifyLevel: 'critical' });
  const revoked = await s.subscriber('revoked@example.com', ['system']);
  await s.subscriber('other@example.com', ['disk']);
  const muted = await s.subscriber('muted@example.com', ['system']);
  assert.equal((await muted.post('/me/mutes', { host: s.host.id, until: null })).statusCode, 201);
  const report = (status: string) =>
    `@plugin updates\nreport packages\ntitle Package updates\ncategory system\ncols STATUS\nrow ${status}\n`;

  await s.send(T, report('OK'));
  await s.send(T + 10, report('WARN'));
  await s.send(T + 10, report('CRIT'));
  await s.send(T + 20, report('WARN'));
  await s.send(T + 21, `@ts ${T + 5}\n${report('CRIT')}`);
  await s.admin.put(`/hosts/${s.host.id}/access/${revoked.id}`, { categories: ['disk'] });
  assert.deepEqual(
    s.outbox().map((r) => r.user_id),
    [ann.id, revoked.id],
  );
  assert.equal(await s.flush(), 1);
  assert.match(s.box.letters[0]?.text ?? '', /Package updates: в норме → предупреждение/);
  assert.match(s.box.letters[0]?.text ?? '', /\?c=system/);

  await s.send(T + 30, report('CRIT'));
  await s.send(T + 40, report('WARN'));
  await s.send(T + 41, report('WARN'));
  await s.send(T + 50, report('OK'));
  await s.send(T + 50, report('OK'));
  await s.send(T + 60, report('OK'));
  assert.deepEqual(
    s
      .outbox()
      .slice(2)
      .map((r) => r.user_id),
    [ann.id, bob.id, ann.id, bob.id, ann.id, bob.id],
  );
  assert.equal(await s.flush(), 2);
  const criticalMail = s.box.letters.find((letter) => letter.to === bob.email)?.text ?? '';
  assert.match(criticalMail, /критично → предупреждение/);
  assert.match(criticalMail, /предупреждение → в норме/);

  await s.send(T + 70, report('WARN'));
  await s.send(T + 80, report('OK'));
  assert.deepEqual(
    s
      .outbox()
      .slice(-2)
      .map((r) => r.user_id),
    [ann.id, ann.id],
  );
  assert.equal(await s.flush(), 1);
  assert.match(s.box.letters.at(-1)?.text ?? '', /предупреждение → в норме/);

  const previousCount = s.outbox().length;
  await s.send(T + 90, report('CRIT'));
  // A report already in CRIT when the migration ran has the default flag.
  s.app.ctx.db.prepare('UPDATE reports SET critical_in_incident = 0').run();
  await s.send(T + 100, report('OK'));
  assert.deepEqual(
    s
      .outbox()
      .slice(previousCount)
      .map((r) => r.user_id),
    [ann.id, bob.id, ann.id, bob.id],
  );
});

test('a state change reaches a subscriber by mail, with value, condition and link', async (t) => {
  const s = await setup(t);
  const ann = await s.subscriber('ann@example.com');
  await s.send(T, disk(50));
  await s.send(T + 10, disk(95));
  assert.equal(s.box.letters.length, 0, 'nothing is sent inside the request');
  assert.equal(await s.flush(), 1);
  assert.deepEqual(s.box.letters, [
    {
      to: ann.email,
      subject: '[Looq] db1 · Disk / used: в норме → критично, 95 % (>90)',
      text: `db1 · Disk / used: в норме → критично, 95 % (>90)\nhttp://localhost:5173/hosts/${s.host.id}/graphs/disk\n`,
    },
  ]);
  assert.equal(await s.flush(), 0, 'a sent row is not sent again');
});

test('the text follows the locale of the recipient and values follow the graph base', async (t) => {
  const s = await setup(t);
  const bob = await s.subscriber('bob@example.com', undefined, { locale: 'en' });
  await s.send(
    T,
    'graph mem\ntitle Memory\nvlabel bytes\nbase 1024\ncategory system\nused.value 1\nused.warning >1000000\n',
  );
  await s.send(
    T + 10,
    'graph mem\ntitle Memory\nvlabel bytes\nbase 1024\ncategory system\nused.value 3221225472\nused.warning >1000000\n',
  );
  assert.equal(await s.flush(), 1);
  assert.match(
    s.box.letters[0]?.text ?? '',
    /^db1 · Memory \/ used: ok → warning, 3 GiB \(>1000000\)\n/,
  );
  assert.equal(s.box.letters[0]?.to, bob.email);
});

test('only users who see the category get a message; no access, no message', async (t) => {
  const s = await setup(t);
  await s.subscriber('diskonly@example.com', ['disk']);
  const all = await s.subscriber('all@example.com');
  await loginAs(s.app, 'user', 'stranger@example.com'); // no access to the host
  await s.send(T, `${disk(50)}${load(1)}`);
  await s.send(T + 10, `${disk(50)}${load(9)}`);
  await s.flush();
  assert.deepEqual(
    s.box.letters.map((l) => l.to),
    [all.email],
    'the system graph is outside the disk-only scope',
  );
  // a mute of the whole host is how a user stops them
  assert.equal((await all.post('/me/mutes', { host: s.host.id, until: null })).statusCode, 201);
  await s.send(T + 20, `${disk(50)}${load(1)}`);
  await s.flush();
  assert.equal(s.box.letters.length, 1, 'muted: nothing more');
});

test('access is checked again when sending: a revoked grant cancels what was queued', async (t) => {
  const s = await setup(t);
  const ann = await s.subscriber('ann@example.com', ['disk']);
  await s.send(T, disk(50));
  await s.send(T + 10, disk(95));
  assert.equal(s.outbox().length, 1);
  await s.admin.delete(`/hosts/${s.host.id}/access/${ann.id}`);
  await s.flush();
  assert.equal(s.box.letters.length, 0);
  assert.equal(s.outbox()[0]?.status, 'cancelled');
});

test('the minimum level: a critical-only user hears criticals and the way out of them', async (t) => {
  const s = await setup(t);
  const warn = await s.subscriber('warn@example.com');
  const crit = await s.subscriber('crit@example.com', undefined, { notifyLevel: 'critical' });
  const to = (email: string) => s.box.letters.filter((l) => l.to === email).length;
  const step = async (n: number, used: number) => {
    await s.send(T + n * 10, disk(used));
    await s.flush();
  };
  await step(0, 50);
  await step(1, 85); // ok → warning
  assert.deepEqual([to(warn.email), to(crit.email)], [1, 0]);
  await step(2, 50); // warning → ok: a problem they never heard of
  assert.deepEqual([to(warn.email), to(crit.email)], [2, 0]);
  await step(3, 95); // → critical
  await step(4, 85); // critical → warning
  await step(5, 50); // warning → ok, ending a problem that was critical
  assert.deepEqual([to(warn.email), to(crit.email)], [5, 3]);
});

test('host down and up go to every subscriber whatever their level', async (t) => {
  const s = await setup(t, { LOOQ_HOST_DOWN_SEC: '60' });
  const crit = await s.subscriber('crit@example.com', undefined, { notifyLevel: 'critical' });
  await s.send(T, disk(50));
  s.clock.set((T + 100) * 1000);
  s.app.ctx.states.tick();
  await s.flush();
  assert.match(s.box.letters[0]?.subject ?? '', /db1: недоступна/);
  await s.send(T + 110, disk(50));
  await s.flush();
  assert.match(s.box.letters[1]?.subject ?? '', /db1: снова на связи/);
  assert.equal(
    s.box.letters.every((l) => l.to === crit.email),
    true,
  );
  assert.match(s.box.letters[1]?.text ?? '', new RegExp(`/hosts/${s.host.id}\n$`));
});

test('a host that may be off: down, up and reminders are journaled but not notified', async (t) => {
  const s = await setup(t, { LOOQ_HOST_DOWN_SEC: '60' });
  await s.subscriber('ann@example.com');
  await s.send(T, disk(50));
  const got = await s.admin.get(`/hosts/${s.host.id}`);
  const res = await s.admin.patch(
    `/hosts/${s.host.id}`,
    { mayBeOff: true },
    { 'if-match': got.headers.etag as string },
  );
  assert.equal(res.json().mayBeOff, true);

  s.clock.set((T + 100) * 1000);
  s.app.ctx.states.tick();
  s.app.ctx.queue.remind(1);
  s.clock.set((T + 100 + 3600) * 1000);
  s.app.ctx.queue.remind(1);
  await s.send(T + 4000, disk(50));
  assert.equal(s.outbox().length, 0, 'nothing queued for down, reminder or up');
  const events = s.app.ctx.db
    .prepare('SELECT to_state FROM alert_events WHERE series_id IS NULL ORDER BY id')
    .all()
    .map((r) => r.to_state);
  assert.deepEqual(events, ['down', 'up']);

  // series thresholds of the same host still reach people
  await s.send(T + 4010, disk(95));
  assert.equal(s.outbox().length, 1);
});

test('one message carries all of a recipient pending rows', async (t) => {
  const s = await setup(t);
  await s.subscriber('ann@example.com');
  await s.send(T, `${disk(50)}${load(1)}`);
  await s.send(T + 10, `${disk(95)}${load(9)}`);
  assert.equal(await s.flush(), 1);
  assert.equal(s.box.letters.length, 1);
  assert.match(s.box.letters[0]?.subject ?? '', /^\[Looq\] событий: 2$/);
  assert.match(s.box.letters[0]?.text ?? '', /Disk \/ used.*\n.*graphs\/disk\n\ndb1 · Load/);
});

test('queueing the same event twice adds nothing', async (t) => {
  const s = await setup(t);
  await s.subscriber('ann@example.com');
  await s.send(T, disk(50));
  await s.send(T + 10, disk(95));
  s.app.ctx.queue.queueEvent(1);
  assert.equal(s.outbox().length, 1);
});

test('a mute silences the host or one series, for a time or until cancelled', async (t) => {
  const s = await setup(t);
  const ann = await s.subscriber('ann@example.com');
  const post = (body: object) => ann.post('/me/mutes', { host: s.host.id, until: null, ...body });
  await s.send(T, `${disk(50)}${load(1)}`);
  const one = (await post({ graph: 'disk', field: 'used' })).json();
  await s.send(T + 10, `${disk(95)}${load(9)}`);
  await s.flush();
  assert.equal(s.box.letters.length, 1, 'only the load graph is heard');
  assert.match(s.box.letters[0]?.subject ?? '', /Load/);
  assert.equal((await ann.delete(`/me/mutes/${one.id}`)).statusCode, 204);
  const whole = (await post({})).json();
  await s.send(T + 20, `${disk(50)}${load(1)}`);
  await s.flush();
  assert.equal(s.box.letters.length, 1, 'the whole host is muted');
  const list = (await ann.get('/me/mutes')).json();
  assert.deepEqual(
    list.items.map((m: { id: number }) => m.id),
    [whole.id],
  );
});

test('when a mute ends and the problem stays, one message with the current state', async (t) => {
  const s = await setup(t);
  const ann = await s.subscriber('ann@example.com');
  await s.send(T, `${disk(50)}${load(1)}`);
  const until = T + 3600;
  await ann.post('/me/mutes', { host: s.host.id, until });
  await s.send(T + 10, `${disk(95)}${load(9)}`);
  await s.flush();
  assert.equal(s.box.letters.length, 0);

  s.clock.set((until + 1) * 1000);
  s.app.ctx.queue.resumeMutes();
  assert.equal(await s.flush(), 1);
  assert.equal(s.box.letters.length, 1);
  const text = s.box.letters[0]?.text ?? '';
  assert.match(text, /Заглушка закончилась\. db1 · Disk \/ used: сейчас критично, 95 % \(>90\)/);
  assert.match(text, /Заглушка закончилась\. db1 · Load \/ load1: сейчас критично, 9 \(>5\)/);
  assert.deepEqual((await ann.get('/me/mutes')).json().items, [], 'the mute is gone');
});

test('a mute that ends after the problem went away says nothing', async (t) => {
  const s = await setup(t);
  const ann = await s.subscriber('ann@example.com');
  await s.send(T, disk(50));
  await ann.post('/me/mutes', { host: s.host.id, graph: 'disk', field: 'used', until: T + 600 });
  await s.send(T + 10, disk(95));
  await s.send(T + 20, disk(50));
  s.clock.set((T + 700) * 1000);
  s.app.ctx.queue.resumeMutes();
  await s.flush();
  assert.equal(s.box.letters.length, 0);
});

test('failed sends are retried on the schedule, then failed with a journal entry', async (t) => {
  const s = await setup(t);
  await s.subscriber('ann@example.com');
  await s.send(T, disk(50));
  await s.send(T + 10, disk(95));
  s.box.fail();
  let now = T + 10;
  for (const pause of RETRY_SEC) {
    await s.flush();
    const row = s.outbox()[0];
    assert.equal(row?.status, 'pending');
    assert.equal(row?.next_attempt_at, now + pause);
    assert.equal(row?.last_error, 'smtp down');
    await s.flush();
    assert.equal(s.outbox()[0]?.next_attempt_at, now + pause, 'not before it is due');
    now += pause;
    s.clock.set(now * 1000);
  }
  await s.flush();
  assert.equal(s.outbox()[0]?.status, 'failed');
  assert.deepEqual(s.journal(), ['notify.failed']);

  // A failure heals: the next event is delivered normally.
  s.box.fail(false);
  await s.send(now + 10, disk(50));
  await s.flush();
  assert.equal(s.box.letters.length, 1);
});

test('a retry succeeds when the mail server comes back', async (t) => {
  const s = await setup(t);
  await s.subscriber('ann@example.com');
  await s.send(T, disk(50));
  s.box.fail();
  await s.send(T + 10, disk(95));
  await s.flush();
  s.box.fail(false);
  s.clock.set((T + 80) * 1000);
  assert.equal(await s.flush(), 1);
  assert.equal(s.outbox()[0]?.status, 'sent');
});

test('without mail the hub works and queues nothing for it; email can be turned off', async (t) => {
  const s = await setup(t, {}, false);
  await s.subscriber('ann@example.com');
  await s.send(T, disk(50));
  await s.send(T + 10, disk(95));
  assert.deepEqual(s.outbox(), []);
  assert.equal(s.box.letters.length, 0);

  const withMail = await setup(t);
  await withMail.subscriber('bob@example.com', undefined, { notifyEmail: false });
  await withMail.send(T, disk(50));
  await withMail.send(T + 10, disk(95));
  assert.deepEqual(withMail.outbox(), []);
});

test('Telegram: link a chat with a code, then messages go there as well as to mail', async (t) => {
  const s = await setup(t);
  const ann = await s.subscriber('ann@example.com');
  assert.equal((await ann.post('/me/telegram/link')).statusCode, 409, 'no bot yet');
  assert.deepEqual((await ann.get('/me/telegram')).json(), {
    available: false,
    linked: false,
    linkedAt: null,
  });

  const set = await s.admin.put('/admin/integrations/telegram', { token: ` ${BOT} ` });
  assert.deepEqual(set.json(), { configured: true, bot: 'looq_test_bot' });
  const link = (await ann.post('/me/telegram/link')).json();
  assert.equal(link.url, `https://t.me/looq_test_bot?start=${link.code}`);

  s.tg.updates.push(
    { update_id: 1, message: { chat: { id: 77 }, text: 'hello' } },
    { update_id: 2, message: { chat: { id: 78 }, text: '/start 00000000' } },
    { update_id: 3, message: { chat: { id: 77 }, text: `/start ${link.code}` } },
  );
  s.app.ctx.telegram.startPolling(s.app.ctx, { idle: 5, error: 5, conflict: 5 });
  for (let i = 0; i < 200 && s.tg.sent.length < 3; i++) await new Promise((r) => setTimeout(r, 5));
  s.app.ctx.telegram.stopPolling();
  assert.deepEqual(
    s.tg.sent.map((m) => m.chat),
    ['77', '78', '77'],
  );
  assert.match(s.tg.sent[0]?.text ?? '', /Чтобы привязать чат/);
  assert.match(s.tg.sent[1]?.text ?? '', /Код не подошёл/);
  assert.match(s.tg.sent[2]?.text ?? '', /Готово/);
  s.tg.sent.length = 0;
  assert.equal((await ann.get('/me/telegram')).json().linked, true);
  assert.deepEqual((await ann.post('/me/telegram/link')).statusCode, 200);

  await s.send(T, disk(50));
  await s.send(T + 10, disk(95));
  assert.equal(await s.flush(), 2, 'one message per channel');
  assert.equal(s.box.letters.length, 1);
  assert.deepEqual(
    s.tg.sent.map((m) => m.chat),
    ['77'],
  );
  assert.match(s.tg.sent[0]?.text ?? '', /^🔴 .*95 % \(>90\)/);
  assert.ok(!(s.box.letters[0]?.text ?? '').startsWith('🔴'), 'mail has no mark');

  assert.equal((await ann.delete('/me/telegram')).statusCode, 204);
  assert.equal((await ann.get('/me/telegram')).json().linked, false);
});

test('Telegram: a blocked bot drops the link and is journaled', async (t) => {
  const s = await setup(t, {}, false);
  const ann = await s.subscriber('ann@example.com');
  await s.admin.put('/admin/integrations/telegram', { token: BOT });
  const { code } = (await ann.post('/me/telegram/link')).json();
  const { handleUpdate } = await import('./telegram.ts');
  await handleUpdate(s.app.ctx, {
    update_id: 1,
    message: { chat: { id: 5 }, text: `/start ${code}` },
  });
  s.tg.sent.length = 0;
  s.tg.state.sendError = { code: 403, description: 'Forbidden: bot was blocked by the user' };
  await s.send(T, disk(50));
  await s.send(T + 10, disk(95));
  await s.flush();
  assert.equal(s.outbox()[0]?.status, 'cancelled');
  assert.deepEqual(s.journal(), ['telegram.configured', 'telegram.linked', 'telegram.blocked']);
  assert.equal((await ann.get('/me/telegram')).json().linked, false);
});

test('the bot token is checked, stored encrypted and removed with its links', async (t) => {
  const s = await setup(t);
  const ann = await s.subscriber('ann@example.com');
  assert.equal((await ann.get('/admin/integrations/telegram')).statusCode, 403);
  assert.equal((await ann.put('/admin/integrations/telegram', { token: BOT })).statusCode, 403);
  assert.equal(
    (await s.admin.put('/admin/integrations/telegram', { token: 'nope' })).statusCode,
    400,
  );
  s.tg.state.error = { code: 401, description: 'Unauthorized' };
  const refused = await s.admin.put('/admin/integrations/telegram', { token: BOT });
  assert.equal(refused.statusCode, 400);
  assert.equal(refused.json().error.code, 'telegram_rejected');
  assert.deepEqual((await s.admin.get('/admin/integrations/telegram')).json(), {
    configured: false,
    bot: null,
  });

  s.tg.state.error = undefined;
  await s.admin.put('/admin/integrations/telegram', { token: BOT });
  const stored = s.app.ctx.db
    .prepare("SELECT value FROM settings WHERE key = 'telegram_token'")
    .get() as {
    value: string;
  };
  assert.ok(!stored.value.includes('aaaa'), 'the token is not stored in the clear');
  assert.equal(
    (await loginAs(s.app).then((u) => u.get('/server-info'))).json().telegram,
    'looq_test_bot',
  );

  s.app.ctx.db
    .prepare("INSERT INTO telegram_links (user_id, chat_id, linked_at) VALUES (?, '1', 0)")
    .run(ann.id);
  assert.equal((await s.admin.delete('/admin/integrations/telegram')).statusCode, 204);
  assert.equal((await ann.get('/me/telegram')).json().linked, false);
  assert.equal((await s.admin.get('/admin/integrations/telegram')).json().configured, false);
});

test('a critical series is repeated every LOOQ_REMIND_HOURS, once per period', async (t) => {
  const s = await setup(t, { LOOQ_REMIND_HOURS: '2' });
  await s.subscriber('ann@example.com');
  await s.send(T, disk(50));
  await s.send(T + 10, disk(95));
  await s.flush();
  const remind = (at: number) => {
    s.clock.set(at * 1000);
    s.app.ctx.queue.remind(2);
    return s.flush();
  };
  assert.equal(await remind(T + 3600), 0, 'too early');
  assert.equal(await remind(T + 10 + 7200), 1);
  assert.equal(await remind(T + 10 + 7300), 0, 'the same period');
  assert.equal(await remind(T + 10 + 14_400), 1);
  assert.match(
    s.box.letters[1]?.text ?? '',
    /Напоминание\. db1 · Disk \/ used: сейчас критично, 95 % \(>90\)/,
  );
  s.app.ctx.queue.remind(0);
  assert.equal(await s.flush(), 0, 'zero turns reminders off');
});

test('the notify job resumes mutes and sends; reminders and purge jobs exist', async (t) => {
  const s = await setup(t);
  const ann = await s.subscriber('ann@example.com');
  await s.send(T, disk(50));
  await ann.post('/me/mutes', { host: s.host.id, until: T + 100 });
  await s.send(T + 10, disk(95));
  s.clock.set((T + 200) * 1000);
  const jobs = hubJobs(s.app.ctx);
  await jobs.find((j) => j.name === 'notify')?.run();
  assert.equal(s.box.letters.length, 1);
  assert.deepEqual(
    jobs.map((j) => j.name),
    [
      'states',
      'notify',
      'reminders',
      'outbox',
      'rollups',
      'retention',
      'trash',
      'geoip',
      'maintenance',
    ],
  );
  // old finished rows are purged, pending ones stay
  s.app.ctx.db
    .prepare(
      "INSERT INTO outbox (dedup_key, user_id, channel, host_id, payload, next_attempt_at, created_at) VALUES ('old', ?, 'email', ?, '{}', 0, 0)",
    )
    .run(ann.id, 1);
  s.app.ctx.db.prepare("UPDATE outbox SET status = 'sent' WHERE dedup_key = 'old'").run();
  await jobs.find((j) => j.name === 'outbox')?.run();
  assert.equal(s.outbox().length, 1);
});

test('mute requests are validated and personal', async (t) => {
  const s = await setup(t);
  const ann = await s.subscriber('ann@example.com');
  const bob = await s.subscriber('bob@example.com', ['disk']);
  await s.send(T, `${disk(50)}${load(1)}`);
  const body = (o: object) => ({ host: s.host.id, until: null, ...o });
  assert.equal((await ann.post('/me/mutes', body({ graph: 'disk' }))).statusCode, 400);
  assert.equal((await ann.post('/me/mutes', body({ until: 5 }))).statusCode, 400);
  assert.equal((await ann.post('/me/mutes', body({ host: 'nope' }))).statusCode, 404);
  assert.equal(
    (await ann.post('/me/mutes', body({ graph: 'disk', field: 'zzz' }))).statusCode,
    404,
  );
  assert.equal(
    (await bob.post('/me/mutes', body({ graph: 'load', field: 'load1' }))).statusCode,
    404,
  );
  const mine = (await ann.post('/me/mutes', body({}))).json();
  assert.equal((await bob.delete(`/me/mutes/${mine.id}`)).statusCode, 404);
  assert.equal((await ann.delete(`/me/mutes/${mine.id}`)).statusCode, 204);
  const outsider = await loginAs(s.app);
  assert.equal((await outsider.post('/me/mutes', body({}))).statusCode, 404);
});

test('notification settings live in /me', async (t) => {
  const s = await setup(t);
  const ann = await s.subscriber('ann@example.com');
  const me = (await ann.get('/me')).json();
  assert.deepEqual([me.notifyLevel, me.notifyEmail], ['warning', true]);
  const patched = await ann.patch(
    '/me',
    { notifyLevel: 'critical', notifyEmail: false },
    { 'if-match': `"${me.version}"` },
  );
  assert.deepEqual([patched.json().notifyLevel, patched.json().notifyEmail], ['critical', false]);
  // there is nothing to subscribe to: the routes and the flags are gone
  assert.equal((await ann.put(`/hosts/${s.host.id}/subscription`)).statusCode, 404);
  assert.equal('subscribed' in (await ann.get(`/hosts/${s.host.id}`)).json(), false);
  assert.deepEqual(
    (await s.app.inject({ method: 'GET', url: '/api/v1/server-info' })).json().mail,
    true,
  );
});

test('invites are emailed when mail is on, and the link is returned either way', async (t) => {
  const on = await setup(t);
  const res = await on.admin.post('/invites', { email: 'new@example.com' });
  assert.equal(res.statusCode, 201);
  assert.match(res.json().link, /\/invite#/);
  assert.equal(on.box.letters.length, 1);
  assert.equal(on.box.letters[0]?.to, 'new@example.com');
  assert.ok(on.box.letters[0]?.text.includes(res.json().link));

  const off = await setup(t, {}, false);
  const res2 = await off.admin.post('/invites', { email: 'new@example.com' });
  assert.match(res2.json().link, /\/invite#/);
  assert.equal(off.box.letters.length, 0);

  const broken = await setup(t);
  broken.box.fail();
  const res3 = await broken.admin.post('/invites', { email: 'x@example.com' });
  assert.equal(res3.statusCode, 201, 'a mail failure does not fail the request');
  assert.deepEqual(broken.journal(), ['mail.failed']);
});

test('password reset: a link by mail, single use, ends other sessions', async (t) => {
  const s = await setup(t);
  const ann = await loginAs(s.app, 'user', 'ann@example.com');
  const ask = (email: string) =>
    s.app.inject({
      method: 'POST',
      url: '/api/v1/auth/password-reset',
      headers: { 'x-requested-with': 'looq' },
      payload: { email },
    });
  const confirm = (token: string, password: string) =>
    s.app.inject({
      method: 'POST',
      url: '/api/v1/auth/password-reset/confirm',
      headers: { 'x-requested-with': 'looq' },
      payload: { token, password },
    });
  assert.equal((await ask('nobody@example.com')).statusCode, 204);
  assert.equal(s.box.letters.length, 0, 'unknown address: same answer, no letter');
  assert.equal((await ask(' ANN@example.com ')).statusCode, 204);
  const token = /reset#(\S+)/.exec(s.box.letters[0]?.text ?? '')?.[1] as string;
  assert.ok(token);
  assert.equal(s.box.letters[0]?.to, 'ann@example.com');

  assert.equal((await confirm(token, 'short')).statusCode, 400);
  assert.equal((await confirm('bad', 'a new long password')).statusCode, 404);
  assert.equal((await confirm(token, 'a new long password')).statusCode, 204);
  assert.equal((await confirm(token, 'another long password')).statusCode, 404, 'single use');
  assert.equal((await ann.get('/me')).statusCode, 401, 'old sessions are gone');
  const login = (password: string) =>
    s.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { 'x-requested-with': 'looq' },
      payload: { email: 'ann@example.com', password },
    });
  assert.equal((await login(PASSWORD)).statusCode, 401);
  assert.equal((await login('a new long password')).statusCode, 200);
  assert.deepEqual(s.journal(), ['user.password_reset']);
});

test('password reset links expire, a new request replaces the old link, mail off sends nothing', async (t) => {
  const s = await setup(t, { LOOQ_PASSWORD_RESET_MIN: '10' });
  await loginAs(s.app, 'user', 'ann@example.com');
  const post = (url: string, payload: object) =>
    s.app.inject({
      method: 'POST',
      url: `/api/v1${url}`,
      headers: { 'x-requested-with': 'looq' },
      payload,
    });
  const tokenOf = (n: number) => /reset#(\S+)/.exec(s.box.letters[n]?.text ?? '')?.[1] as string;
  await post('/auth/password-reset', { email: 'ann@example.com' });
  await post('/auth/password-reset', { email: 'ann@example.com' });
  assert.equal(
    (await post('/auth/password-reset/confirm', { token: tokenOf(0), password: 'long enough pw' }))
      .statusCode,
    404,
  );
  s.clock.advance(11 * 60_000);
  assert.equal(
    (await post('/auth/password-reset/confirm', { token: tokenOf(1), password: 'long enough pw' }))
      .statusCode,
    404,
  );

  const off = await setup(t, {}, false);
  await loginAs(off.app, 'user', 'ann@example.com');
  assert.equal(
    (
      await off.app.inject({
        method: 'POST',
        url: '/api/v1/auth/password-reset',
        headers: { 'x-requested-with': 'looq' },
        payload: { email: 'ann@example.com' },
      })
    ).statusCode,
    204,
  );
  assert.equal(off.box.letters.length, 0);
});

test('a long message is cut for Telegram and whole by mail', async (t) => {
  const s = await setup(t);
  const ann = await s.subscriber('ann@example.com');
  await s.admin.put('/admin/integrations/telegram', { token: BOT });
  s.app.ctx.db
    .prepare("INSERT INTO telegram_links (user_id, chat_id, linked_at) VALUES (?, '9', 0)")
    .run(ann.id);
  const graph = (v: number) =>
    `graph big\ntitle Big\ncategory system\n${Array.from({ length: 60 }, (_, i) => `f${i}.value ${v}\nf${i}.critical >5`).join('\n')}\n`;
  await s.send(T, graph(1));
  await s.send(T + 10, graph(9));
  await s.flush();
  assert.equal(s.tg.sent[0]?.text.length, 3992);
  assert.ok(s.tg.sent[0]?.text.endsWith('\n…'));
  assert.ok((s.box.letters[0]?.text.length ?? 0) > 4000);
});

test('Telegram requests go through the proxy when LOOQ_TELEGRAM_PROXY is set', async (t) => {
  const { createServer } = await import('node:http');
  const { proxiedFetch } = await import('./telegram.ts');
  const seen: string[] = [];
  const proxy = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.end(JSON.stringify({ ok: true, result: { username: 'via_proxy' } }));
  });
  await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
  t.after(() => proxy.close());
  const port = (proxy.address() as { port: number }).port;
  const res = await proxiedFetch(`http://127.0.0.1:${port}`)('http://api.telegram.org/botX/getMe', {
    method: 'POST',
  });
  assert.equal(
    ((await res.json()) as { result: { username: string } }).result.username,
    'via_proxy',
  );
  assert.deepEqual(seen, ['POST http://api.telegram.org/botX/getMe']);
});

test('a VACUUM that starts while a message is on its way delays the status write: sent once', async (t) => {
  const s = await setup(t);
  const { ctx } = s.app;
  await s.subscriber('ann@example.com');
  await s.send(T, disk(50));
  await s.send(T + 10, disk(95));

  const mailer = ctx.mailer as NonNullable<typeof ctx.mailer>;
  const deliver = mailer.sendMail.bind(mailer);
  const other = new DatabaseSync(dbPath(ctx.config));
  mailer.sendMail = async (mail) => {
    await deliver(mail);
    // the lock is taken after the letter left, before the row is marked
    setVacuuming(ctx, true);
    other.exec('BEGIN IMMEDIATE');
    setTimeout(() => {
      other.exec('COMMIT');
      setVacuuming(ctx, false);
    }, 150);
  };
  assert.equal(await s.flush(), 1);
  other.close();
  assert.equal(s.box.letters.length, 1);
  assert.deepEqual(
    s.outbox().map((r) => [r.status, r.attempts]),
    [['sent', 0]],
  );
  assert.equal(await s.flush(), 0, 'not sent again');
  assert.equal(s.box.letters.length, 1);
});

test('password reset does not wait for the mail server, so known addresses look like unknown', async (t) => {
  const s = await setup(t);
  await loginAs(s.app, 'user', 'ann@example.com');
  const mailer = s.app.ctx.mailer as NonNullable<typeof s.app.ctx.mailer>;
  const deliver = mailer.sendMail.bind(mailer);
  mailer.sendMail = async (mail) => {
    await new Promise((r) => setTimeout(r, 300));
    await deliver(mail);
  };
  const ask = (email: string) =>
    s.app.inject({
      method: 'POST',
      url: '/api/v1/auth/password-reset',
      headers: { 'x-requested-with': 'looq' },
      payload: { email },
    });
  const began = performance.now();
  assert.equal((await ask('ann@example.com')).statusCode, 204);
  assert.ok(performance.now() - began < 200, 'answered before the letter left');
  assert.equal(s.box.letters.length, 0);
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(s.box.letters.length, 1, 'and the letter still went');
});

test('password reset shares the limiter of sign-in', async (t) => {
  const s = await setup(t, { LOOQ_LOGIN_RATE_PER_MIN: '3' });
  const post = (url: string, email: string) =>
    s.app.inject({
      method: 'POST',
      url: `/api/v1${url}`,
      headers: { 'x-requested-with': 'looq' },
      payload: url === '/auth/login' ? { email, password: 'x' } : { email },
    });
  assert.equal((await post('/auth/login', 'a@example.com')).statusCode, 401);
  assert.equal((await post('/auth/password-reset', 'a@example.com')).statusCode, 204);
  assert.equal((await post('/auth/login', 'b@example.com')).statusCode, 401);
  assert.equal((await post('/auth/password-reset', 'c@example.com')).statusCode, 429);
});

test('changing the password in the profile voids reset links sent before', async (t) => {
  const s = await setup(t);
  const ann = await loginAs(s.app, 'user', 'ann@example.com');
  const post = (url: string, payload: object) =>
    s.app.inject({
      method: 'POST',
      url: `/api/v1${url}`,
      headers: { 'x-requested-with': 'looq' },
      payload,
    });
  await post('/auth/password-reset', { email: 'ann@example.com' });
  const token = /reset#(\S+)/.exec(s.box.letters[0]?.text ?? '')?.[1] as string;
  const me = await ann.get('/me');
  const res = await ann.patch(
    '/me',
    { password: 'my own new password', currentPassword: PASSWORD },
    { 'if-match': me.headers.etag as string },
  );
  assert.equal(res.statusCode, 200, res.body);
  const confirm = await post('/auth/password-reset/confirm', {
    token,
    password: 'attackers choice',
  });
  assert.equal(confirm.statusCode, 404);
});

test('a revoked user no longer sees the names in their mutes; hidden graphs cannot be muted', async (t) => {
  const s = await setup(t);
  const ann = await s.subscriber('ann@example.com');
  await s.send(T, `${disk(50)}${load(1)}`);
  assert.equal((await ann.post('/me/mutes', { host: s.host.id, until: null })).statusCode, 201);
  assert.equal(
    (await ann.post('/me/mutes', { host: s.host.id, graph: 'load', field: 'load1', until: null }))
      .statusCode,
    201,
  );
  assert.equal((await ann.get('/me/mutes')).json().items.length, 2);

  // access narrowed to disk: the mute of load1 and the host-wide one stay, load1 is not shown
  await s.admin.put(`/hosts/${s.host.id}/access/${ann.id}`, { categories: ['disk'] });
  assert.deepEqual(
    (await ann.get('/me/mutes')).json().items.map((m: { field: string | null }) => m.field),
    [null],
  );

  // hidden graph: the same 404 as for a missing field
  s.app.ctx.db.prepare("UPDATE graphs SET hidden = 1 WHERE key = 'disk'").run();
  const hidden = await ann.post('/me/mutes', {
    host: s.host.id,
    graph: 'disk',
    field: 'used',
    until: null,
  });
  const missing = await ann.post('/me/mutes', {
    host: s.host.id,
    graph: 'disk',
    field: 'nope',
    until: null,
  });
  assert.deepEqual([hidden.statusCode, missing.statusCode], [404, 404]);
  assert.deepEqual(hidden.json(), missing.json());
  assert.equal(
    (
      await s.admin.post('/me/mutes', {
        host: s.host.id,
        graph: 'disk',
        field: 'used',
        until: null,
      })
    ).statusCode,
    201,
    'managers see hidden graphs',
  );

  // access revoked altogether: nothing of the host is shown
  await s.admin.delete(`/hosts/${s.host.id}/access/${ann.id}`);
  assert.deepEqual((await ann.get('/me/mutes')).json(), { items: [], total: 0 });
});

test('events of a hidden graph are not shown to users, only to managers', async (t) => {
  const s = await setup(t);
  const ann = await s.subscriber('ann@example.com');
  await s.send(T, disk(50));
  await s.send(T + 10, disk(95));
  const titles = async (c: typeof ann) =>
    (await c.get('/events'))
      .json()
      .items.map((e: { graph: { key: string } | null }) => e.graph?.key);
  assert.deepEqual(await titles(ann), ['disk']);
  s.app.ctx.db.prepare("UPDATE graphs SET hidden = 1 WHERE key = 'disk'").run();
  assert.deepEqual(await titles(ann), []);
  assert.equal((await ann.get('/events')).json().total, 0);
  assert.deepEqual(await titles(s.admin), ['disk']);
});

test('replacing the bot with another one drops the chat links; a new token of the same bot keeps them', async (t) => {
  const s = await setup(t);
  const ann = await s.subscriber('ann@example.com');
  await s.admin.put('/admin/integrations/telegram', { token: BOT });
  const links = () =>
    (s.app.ctx.db.prepare('SELECT count(*) AS n FROM telegram_links').get() as { n: number }).n;
  s.app.ctx.db
    .prepare("INSERT INTO telegram_links (user_id, chat_id, linked_at) VALUES (?, '9', 0)")
    .run(ann.id);
  const sameBot = `${BOT.split(':')[0]}:${'b'.repeat(30)}`;
  assert.equal(
    (await s.admin.put('/admin/integrations/telegram', { token: sameBot })).statusCode,
    200,
  );
  assert.equal(links(), 1, 'the same bot, a new secret');
  const other = `999999:${'c'.repeat(30)}`;
  assert.equal(
    (await s.admin.put('/admin/integrations/telegram', { token: other })).statusCode,
    200,
  );
  assert.equal(links(), 0, 'another bot');
});
