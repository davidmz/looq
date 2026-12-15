import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { fakeClock, loginAs, testApp } from '../../test/helpers.ts';
import { fold } from './sparks.ts';

const T0 = 1793630040; // a minute boundary

const PACKET = (ts: number, idle: number, used: number) => `@ts ${ts}
@plugin cpu
graph cpu
category system
idle.value ${idle}
user.value ${100 - idle}
@plugin memory
graph memory
category system
used.value ${used}
available.value ${1000 - used}
@plugin df
graph df
category disk
root.value 40
data.value 70
data.warning >60
`;

async function setup(t: TestContext) {
  const clock = fakeClock(T0 * 1000);
  const app = await testApp(t, {}, { clock });
  const admin = await loginAs(app, 'admin');
  const user = await loginAs(app);
  const { host, token } = (await admin.post('/hosts', { name: 'db1' })).json();
  // states go by the Hub's clock (ARCHITECTURE §8.3), so it follows the packets
  const send = async (ts: number, idle: number, used: number) => {
    clock.set(ts * 1000);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/metrics',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain' },
      payload: PACKET(ts, idle, used),
    });
    assert.equal(res.statusCode, 200, res.body);
  };
  await send(T0, 90, 250);
  await send(T0 + 10, 70, 750);
  await send(T0 + 60, 50, 500);
  return { admin, user, host };
}

test('fold averages per-sample percents into minute buckets and skips what it cannot tell', () => {
  const rows = [
    { ts: 60, field: 'a', value: 10 },
    { ts: 70, field: 'a', value: 30 },
    { ts: 130, field: 'b', value: 5 },
  ];
  assert.deepEqual(
    fold(rows, (f) => f.get('a') ?? null),
    [[60, 20]],
  );
});

test('sparks fold cpu, memory and the fullest disk into percents with the graph state', async (t) => {
  const { admin, host } = await setup(t);
  const { items } = (await admin.get('/hosts/sparks')).json();
  assert.deepEqual(items, [
    {
      host: host.id,
      cpu: {
        points: [
          [T0, 20],
          [T0 + 60, 50],
        ],
        state: 'ok',
      },
      memory: {
        points: [
          [T0, 50],
          [T0 + 60, 50],
        ],
        state: 'ok',
      },
      disk: {
        points: [
          [T0, 70],
          [T0 + 60, 70],
        ],
        state: 'warning',
      },
    },
  ]);
});

test('sparks keep to the user scope and leave out hosts they cannot see', async (t) => {
  const { admin, user, host } = await setup(t);
  assert.deepEqual((await user.get('/hosts/sparks')).json(), { items: [] });
  await admin.put(`/hosts/${host.id}/access/${user.id}`, { categories: ['disk'] });
  const [item] = (await user.get('/hosts/sparks')).json().items;
  assert.equal(item.cpu, null);
  assert.equal(item.memory, null);
  assert.equal(item.disk.state, 'warning');
});
