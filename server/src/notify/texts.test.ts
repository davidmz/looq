import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decryptSecret, encryptSecret } from '../auth/crypto.ts';
import { describe, formatValue, type Item, stateMark } from './texts.ts';

test('values are scaled by the base of the graph, only for bytes and bits', () => {
  assert.equal(formatValue(1536, 1024, 'bytes'), '1.5 KiB');
  assert.equal(formatValue(1536, 1000, 'bytes'), '1.54 kB');
  assert.equal(formatValue(5_000_000, 1000, 'bit/s'), '5 Mbit/s');
  assert.equal(formatValue(3 * 1024 ** 3, 1024, 'bytes/s'), '3 GiB/s');
  assert.equal(formatValue(512, 1024, 'bytes'), '512 B');
  assert.equal(formatValue(92.345, 1000, '%'), '92.3 %');
  assert.equal(formatValue(1500, 1000, 'packets/s'), '1500 packets/s');
  assert.equal(formatValue(7, 1000, ''), '7');
});

const item = (over: Partial<Item>): Item => ({
  kind: 'event',
  host: 'db1',
  hostId: 'abc',
  graph: { key: 'disk', title: 'Disk', base: 1000, vlabel: '%' },
  field: 'used',
  from: 'warning',
  to: 'critical',
  value: 95,
  condition: '>90',
  ...over,
});

test('lines say where, what changed, the value and the condition, in both languages', () => {
  assert.equal(describe('en', item({})), 'db1 · Disk / used: warning → critical, 95 % (>90)');
  assert.equal(
    describe('ru', item({})),
    'db1 · Disk / used: предупреждение → критично, 95 % (>90)',
  );
  assert.equal(
    describe('en', item({ to: 'unknown', value: null, condition: null })),
    'db1 · Disk / used: warning → no data',
  );
  assert.equal(
    describe('en', item({ kind: 'resume', from: null, to: 'warning', condition: null })),
    'Mute ended. db1 · Disk / used: now warning, 95 %',
  );
  assert.equal(
    describe('en', item({ kind: 'remind', graph: undefined, to: 'down', value: null })),
    'Reminder. db1: is down',
  );
  assert.equal(
    describe('ru', item({ graph: undefined, to: 'up', from: 'down' })),
    'db1: снова на связи',
  );
});

test('the mark follows the worst final state of the items', () => {
  assert.equal(stateMark([item({ to: 'ok' })]), '🟢');
  assert.equal(stateMark([item({ to: 'up', graph: undefined })]), '🟢');
  assert.equal(stateMark([item({ to: 'warning' })]), '🟡');
  assert.equal(stateMark([item({ to: 'unknown' })]), '⚫');
  assert.equal(stateMark([item({ to: 'ok' }), item({ to: 'unknown' })]), '⚫');
  assert.equal(stateMark([item({ to: 'unknown' }), item({ to: 'warning' })]), '🟡');
  assert.equal(stateMark([item({ to: 'critical' })]), '🔴');
  assert.equal(stateMark([item({ to: 'down', graph: undefined })]), '🔴');
  assert.equal(stateMark([item({ to: 'ok' }), item({ to: 'warning' })]), '🟡');
  assert.equal(stateMark([item({ to: 'critical' }), item({ to: 'ok' })]), '🔴');
});

test('secrets round-trip with the key and are unreadable with another', () => {
  const key = Buffer.alloc(32, 1);
  const stored = encryptSecret(key, 'bot-token');
  assert.notEqual(stored, encryptSecret(key, 'bot-token'), 'a fresh iv each time');
  assert.equal(decryptSecret(key, stored), 'bot-token');
  assert.equal(decryptSecret(Buffer.alloc(32, 2), stored), null);
  assert.equal(decryptSecret(key, 'garbage'), null);
});
