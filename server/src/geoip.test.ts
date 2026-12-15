import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { fakeClock, loginAs, tempDir, testApp } from '../test/helpers.ts';
import { dbipUrl, utcMonth } from './geoip.ts';
import { getSetting } from './settings.ts';

/** Encodes a minimal value in MaxMind DB format (UTF-8 string, uint16/uint32, map). */
function encodeMmdbValue(value: unknown): Buffer {
  if (typeof value === 'string') {
    const bytes = Buffer.from(value, 'utf8');
    if (bytes.length < 29) return Buffer.concat([Buffer.from([(2 << 5) | bytes.length]), bytes]);
    return Buffer.concat([Buffer.from([(2 << 5) | 29, bytes.length - 29]), bytes]);
  }
  if (typeof value === 'number') {
    const out: number[] = [];
    for (let n = value; n > 0; n >>>= 8) out.unshift(n & 0xff);
    return Buffer.from([(6 << 5) | out.length, ...out]);
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    const parts: Buffer[] = [Buffer.from([(7 << 5) | entries.length])];
    for (const [k, v] of entries) {
      parts.push(encodeMmdbValue(k), encodeMmdbValue(v));
    }
    return Buffer.concat(parts);
  }
  throw new Error(`unsupported test value: ${String(value)}`);
}

/**
 * Builds a minimal valid IPv4-only MMDB buffer (record_size = 24) mapping each /32 IPv4 address
 * to a CountryResponse object. Enough to test real mmdb-lib parsing and lookups offline.
 */
function buildTestMmdb(records: Record<string, Record<string, unknown>>): Buffer {
  // Binary trie nodes: each node has [left, right], initially pointing to `notFound` (filled later).
  type Node = [number, number];
  const nodes: Node[] = [[-1, -1]];
  const dataChunks: Buffer[] = [];
  const dataOffsets = new Map<string, number>();
  let dataLen = 0;

  const addData = (obj: Record<string, unknown>): number => {
    const key = JSON.stringify(obj);
    const existing = dataOffsets.get(key);
    if (existing !== undefined) return existing;
    const offset = dataLen;
    const buf = encodeMmdbValue(obj);
    dataChunks.push(buf);
    dataLen += buf.length;
    dataOffsets.set(key, offset);
    return offset;
  };

  // Collect leaf targets as negative markers `-(dataOffset + 2)` until nodeCount is final.
  for (const [ip, payload] of Object.entries(records)) {
    const octets = ip.split('.').map(Number);
    const dataOffset = addData(payload);
    let nodeIdx = 0;
    for (let bit = 0; bit < 32; bit++) {
      const b = ((octets[bit >> 3] as number) >> (7 - (bit & 7))) & 1;
      const node = nodes[nodeIdx] as Node;
      if (bit === 31) {
        node[b] = -(dataOffset + 2);
      } else {
        if (node[b] === -1) {
          node[b] = nodes.length;
          nodes.push([-1, -1]);
        }
        nodeIdx = node[b] as number;
      }
    }
  }

  const nodeCount = nodes.length;
  const tree = Buffer.alloc(nodeCount * 6);
  const encodeRecord = (raw: number): number => {
    if (raw === -1) return nodeCount;
    if (raw < -1) return nodeCount + 16 + (-raw - 2);
    return raw;
  };
  for (let i = 0; i < nodeCount; i++) {
    const [l, r] = nodes[i] as Node;
    const lv = encodeRecord(l);
    const rv = encodeRecord(r);
    tree[i * 6] = (lv >> 16) & 0xff;
    tree[i * 6 + 1] = (lv >> 8) & 0xff;
    tree[i * 6 + 2] = lv & 0xff;
    tree[i * 6 + 3] = (rv >> 16) & 0xff;
    tree[i * 6 + 4] = (rv >> 8) & 0xff;
    tree[i * 6 + 5] = rv & 0xff;
  }

  const separator = Buffer.alloc(16);
  const dataSection = Buffer.concat(dataChunks);
  const marker = Buffer.from('ABCDEF4D61784D696E642E636F6D', 'hex');
  const metadata = encodeMmdbValue({
    binary_format_major_version: 2,
    binary_format_minor_version: 0,
    build_epoch: 1700000000,
    database_type: 'DBIP-Country-Lite',
    ip_version: 4,
    node_count: nodeCount,
    record_size: 24,
  });
  return Buffer.concat([tree, separator, dataSection, marker, metadata]);
}

const mmdbV1 = buildTestMmdb({
  '198.51.100.1': { country: { iso_code: 'DE' } },
  '203.0.113.5': { registered_country: { iso_code: 'NL' } },
  '203.0.113.9': { country: { iso_code: 'BAD' } },
});
const mmdbV2 = buildTestMmdb({
  '198.51.100.1': { country: { iso_code: 'FI' } },
});

test('utcMonth computes UTC year-month and handles year boundaries', () => {
  assert.equal(utcMonth(Date.UTC(2026, 0, 15)), '2026-01');
  assert.equal(utcMonth(Date.UTC(2026, 0, 15), -1), '2025-12');
  assert.equal(utcMonth(Date.UTC(2026, 10, 30)), '2026-11');
  assert.equal(
    dbipUrl('2026-11'),
    'https://download.db-ip.com/free/dbip-country-lite-2026-11.mmdb.gz',
  );
});

test('geoip downloads DB-IP Lite, falls back to previous month, updates on new month and persists', async (t) => {
  const dir = tempDir();
  const clock = fakeClock(Date.UTC(2026, 10, 1, 2)); // 2026-11-01 02:00 UTC
  const seenUrls: string[] = [];
  let files: Record<string, Buffer> = {
    '2026-10': gzipSync(mmdbV1),
  };
  const geoipFetch: typeof fetch = async (url) => {
    const u = String(url);
    seenUrls.push(u);
    const month = /(\d{4}-\d{2})\.mmdb\.gz$/.exec(u)?.[1] ?? '';
    const body = files[month];
    if (!body) return new Response('Not found', { status: 404 });
    return new Response(new Uint8Array(body), { status: 200 });
  };

  const app = await testApp(t, { LOOQ_DATA_DIR: dir }, { clock, geoipFetch });
  assert.equal(app.ctx.geoip.ready(), false);
  assert.equal(app.ctx.geoip.lookup('198.51.100.1'), null);

  // 2026-11 not published yet -> falls back to 2026-10
  assert.equal(await app.ctx.geoip.update(), 'updated');
  assert.equal(app.ctx.geoip.ready(), true);
  assert.equal(getSetting(app.ctx.db, 'geoip_month'), '2026-10');
  assert.deepEqual(seenUrls, [dbipUrl('2026-11'), dbipUrl('2026-10')]);
  assert.equal(app.ctx.geoip.lookup('198.51.100.1'), 'DE');
  assert.equal(app.ctx.geoip.lookup('203.0.113.5'), 'NL');
  assert.equal(app.ctx.geoip.lookup('203.0.113.9'), null);
  assert.equal(app.ctx.geoip.lookup('127.0.0.1'), null);
  assert.equal(app.ctx.geoip.lookup('not-an-ip'), null);
  assert.equal(app.ctx.geoip.lookup(null), null);

  // Calling again while 2026-11 is still 404 does not re-download 2026-10
  seenUrls.length = 0;
  assert.equal(await app.ctx.geoip.update(), 'unavailable');
  assert.deepEqual(seenUrls, [dbipUrl('2026-11')]);

  // Once 2026-11 is published, update switches to the new database
  files = { '2026-11': gzipSync(mmdbV2) };
  seenUrls.length = 0;
  assert.equal(await app.ctx.geoip.update(), 'updated');
  assert.equal(getSetting(app.ctx.db, 'geoip_month'), '2026-11');
  assert.equal(app.ctx.geoip.lookup('198.51.100.1'), 'FI');
  assert.deepEqual(seenUrls, [dbipUrl('2026-11')]);

  // Already on the current month -> no network request
  seenUrls.length = 0;
  assert.equal(await app.ctx.geoip.update(), 'fresh');
  assert.deepEqual(seenUrls, []);

  // Reopening loads geoip.mmdb immediately from disk without fetching
  await app.close();
  const reopened = await testApp(t, { LOOQ_DATA_DIR: dir }, { clock, geoipFetch });
  assert.equal(reopened.ctx.geoip.ready(), true);
  assert.equal(reopened.ctx.geoip.lookup('198.51.100.1'), 'FI');
  assert.equal(await reopened.ctx.geoip.update(), 'fresh');
  assert.deepEqual(seenUrls, []);
});

test('geoip handles corrupt file on disk, 404 for both months, and network errors (journaled once per day)', async (t) => {
  const dir = tempDir();
  writeFileSync(join(dir, 'geoip.mmdb'), 'corrupt');
  const clock = fakeClock(Date.UTC(2026, 5, 10, 12));
  let mode: '404' | '500' | 'throw' = '404';
  const geoipFetch: typeof fetch = async () => {
    if (mode === '404') return new Response('missing', { status: 404 });
    if (mode === '500') return new Response('boom', { status: 503 });
    throw 'offline';
  };

  const app = await testApp(t, { LOOQ_DATA_DIR: dir }, { clock, geoipFetch });
  assert.equal(app.ctx.geoip.ready(), false);
  assert.equal(await app.ctx.geoip.update(), 'unavailable');

  mode = '500';
  assert.equal(await app.ctx.geoip.update(), 'failed');
  // Second failure on the same UTC day does not spam system_events
  mode = 'throw';
  assert.equal(await app.ctx.geoip.update(), 'failed');
  const eventsSameDay = app.ctx.db
    .prepare("SELECT kind FROM system_events WHERE kind = 'geoip.failed'")
    .all();
  assert.equal(eventsSameDay.length, 1);

  // Next UTC day journals again
  clock.set(Date.UTC(2026, 5, 11, 12));
  assert.equal(await app.ctx.geoip.update(), 'failed');
  const eventsNextDay = app.ctx.db
    .prepare("SELECT kind FROM system_events WHERE kind = 'geoip.failed'")
    .all();
  assert.equal(eventsNextDay.length, 2);
});

test('hosts API returns country from ipOverride or detectedIp (with private override fallback)', async (t) => {
  const dir = tempDir();
  writeFileSync(join(dir, 'geoip.mmdb'), mmdbV1);
  assert.equal(existsSync(join(dir, 'geoip.mmdb')), true);

  const app = await testApp(t, { LOOQ_DATA_DIR: dir });
  const admin = await loginAs(app, 'admin');
  const created = (await admin.post('/hosts', { name: 'edge' })).json() as {
    host: { id: string; country: string | null };
    token: string;
  };
  assert.equal(created.host.country, null);

  await app.inject({
    method: 'POST',
    url: '/api/v1/metrics',
    remoteAddress: '198.51.100.1',
    headers: { authorization: `Bearer ${created.token}`, 'content-type': 'text/plain' },
    payload: 'graph g\nv.value 1',
  });

  const afterMetrics = await admin.get(`/hosts/${created.host.id}`);
  assert.equal(afterMetrics.json().country, 'DE');

  // Public override replaces country
  const overPublic = await admin.patch(
    `/hosts/${created.host.id}`,
    { ipOverride: '203.0.113.5' },
    { 'if-match': `"${afterMetrics.json().version}"` },
  );
  assert.equal(overPublic.json().country, 'NL');

  // Private override falls back to detectedIp for country
  const overPrivate = await admin.patch(
    `/hosts/${created.host.id}`,
    { ipOverride: '10.0.0.5' },
    { 'if-match': `"${overPublic.json().version}"` },
  );
  assert.equal(overPrivate.json().ip, '10.0.0.5');
  assert.equal(overPrivate.json().country, 'DE');
});
