import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { MAX_WARNINGS, type Packet, ParseError, parse } from './parse.ts';
import { formatCondition } from './thresholds.ts';

const NOW = 1793630000;

/** Built-in metrics as the Go agent renders them: both sides must read the protocol alike. */
const GOLDEN = join(import.meta.dirname, '../../../agent/internal/builtin/testdata');

const graph = (p: Packet, key: string, i = 0) => {
  const g = p.samples[i]?.graphs.find((g) => g.key === key);
  assert.ok(g, `graph ${key}`);
  return g;
};

for (const os of ['linux', 'freebsd', 'windows']) {
  test(`agent output for ${os} parses without warnings`, () => {
    const body = readFileSync(join(GOLDEN, `${os}.golden`), 'utf8');
    const p = parse(body, NOW);
    assert.deepEqual(p.warnings, []);
    assert.equal(p.samples.length, 1);
    assert.equal(p.samples[0]?.ts, 0);
    // every graph line of the fixture became a graph with fields and values
    const graphLines = body.split('\n').filter((l) => l.startsWith('graph ')).length;
    assert.equal(p.samples[0]?.graphs.length, graphLines);
    for (const g of p.samples[0]?.graphs ?? []) {
      assert.ok(g.fields.length > 0, g.key);
      for (const f of g.fields) assert.notEqual(f.value, undefined, `${g.key}.${f.key}`);
    }
    const cpu = graph(p, 'cpu');
    assert.equal(cpu.plugin, 'cpu');
    assert.equal(cpu.category, 'system');
    assert.equal(cpu.stack, true);
    assert.ok(cpu.fields.every((f) => f.type === 'COUNTER'));
  });
}

test('linux fixture: values, labels and thresholds', () => {
  const p = parse(readFileSync(join(GOLDEN, 'linux.golden'), 'utf8'), NOW);
  const load = graph(p, 'load');
  assert.deepEqual(
    load.fields.map((f) => [f.key, f.value]),
    [
      ['load1', 0.42],
      ['load5', 0.35],
      ['load15', 0.3],
    ],
  );
  const df = graph(p, 'df');
  const root = df.fields.find((f) => f.key === 'root');
  assert.equal(root?.label, '/');
  assert.deepEqual(root?.warning.map(formatCondition), ['>90']);
  assert.deepEqual(root?.critical.map(formatCondition), ['>95']);
  assert.equal(graph(p, 'memory').base, 1024);
});

test('defaults: graph id is the plugin name, label is the field id', () => {
  const p = parse('@ts 100\n@plugin load\nload.value 0.42\n', NOW);
  assert.deepEqual(p.samples, [
    {
      ts: 100,
      reports: [],
      graphs: [
        {
          key: 'load',
          plugin: 'load',
          title: 'load',
          vlabel: '',
          category: 'other',
          interval: 10,
          base: 1000,
          stack: false,
          share: false,
          fields: [
            {
              key: 'load',
              label: 'load',
              type: 'GAUGE',
              value: 0.42,
              warning: [],
              critical: [],
              max: null,
            },
          ],
        },
      ],
    },
  ]);
});

test('a body without @ts is one sample at the hub time; graph lines work without @plugin', () => {
  const p = parse('graph temp\ncpu.value 41\n', NOW);
  assert.equal(p.samples[0]?.ts, NOW);
  assert.equal(graph(p, 'temp').fields[0]?.value, 41);
  assert.deepEqual(p.warnings, []);
});

test('several samples, info lines and the last value of a repeated key', () => {
  const p = parse(
    [
      '@version 0.3.1',
      '@os linux',
      '@os_version Debian 12, kernel 6.1',
      '@arch amd64',
      '@hostname db1',
      '@ts 100',
      '@plugin load',
      'title Load',
      'title Load average',
      'load.value 1',
      '@ts 110',
      '@plugin load',
      'load.value U',
      '',
    ].join('\n'),
    NOW,
  );
  assert.deepEqual(p.info, {
    version: '0.3.1',
    os: 'linux',
    osVersion: 'Debian 12, kernel 6.1',
    arch: 'amd64',
    hostname: 'db1',
  });
  assert.deepEqual(
    p.samples.map((s) => s.ts),
    [100, 110],
  );
  assert.equal(graph(p, 'load').title, 'Load average');
  assert.equal(graph(p, 'load', 1).fields[0]?.value, null);
});

test('one plugin, several graphs; field order is first appearance', () => {
  const p = parse(
    [
      '@plugin disks',
      'graph disk_root',
      'free.value 2',
      'used.value 1',
      'free.label Free',
      'graph disk_data',
      'used.value 3',
    ].join('\n'),
    NOW,
  );
  assert.deepEqual(
    p.samples[0]?.graphs.map((g) => [g.key, g.fields.map((f) => f.key)]),
    [
      ['disk_root', ['free', 'used']],
      ['disk_data', ['used']],
    ],
  );
  assert.equal(graph(p, 'disk_root').fields[0]?.label, 'Free');
});

test('thresholds accumulate; a bad one is reported and not applied', () => {
  const p = parse(
    'temp.value 20\ntemp.critical <5\ntemp.critical > 80\ntemp.warning 70\n'.replace(
      /^/,
      'graph t\n',
    ),
    NOW,
  );
  const f = graph(p, 't').fields[0];
  assert.deepEqual(f?.critical.map(formatCondition), ['<5', '>80']);
  assert.deepEqual(f?.warning, []);
  assert.deepEqual(p.warnings, [
    {
      line: 5,
      message: 'temp.warning "70" is not a condition like >80, >80% or >85Gi, not applied',
    },
  ]);
});

test('a graph id taken by another plugin is ignored', () => {
  const p = parse('@plugin a\ngraph x\nv.value 1\n@plugin b\ngraph x\nv.value 2\n', NOW);
  assert.equal(graph(p, 'x').fields[0]?.value, 1);
  assert.deepEqual(p.warnings, [
    { line: 5, message: 'graph "x" was already sent by plugin "a", ignored' },
  ]);
});

test('bad values and attributes become warnings with line numbers', () => {
  const p = parse(
    [
      'graph g',
      'category Disks!',
      'base 1001',
      'stack maybe',
      'interval -5',
      'colour red',
      'a.value 0x10',
      'a.type DERIVE',
      'a.draw LINE',
      'B.value 1',
      'b',
      '@foo bar',
      'graph Bad-Id',
      'c.value 1',
      'graph g2',
      'd.value 1e400',
    ].join('\n'),
    NOW,
  );
  assert.deepEqual(
    p.warnings.map((w) => w.line),
    [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 16],
  );
  const g = graph(p, 'g');
  assert.equal(g.category, 'other');
  assert.equal(g.base, 1000);
  assert.equal(g.interval, 10);
  assert.deepEqual(
    g.fields.map((f) => [f.key, f.value, f.type]),
    [['a', null, 'GAUGE']],
  );
  assert.equal(graph(p, 'g2').fields[0]?.value, null);
});

test('a plugin name that is not an id needs a graph line', () => {
  const p = parse(
    '@plugin my-plugin\nv.value 1\nw.value 2\n@plugin ok-too\ngraph ok\nv.value 1\n',
    NOW,
  );
  assert.deepEqual(p.warnings, [
    {
      line: 2,
      message: 'plugin name "my-plugin" is not a graph id: start its output with a graph line',
    },
  ]);
  assert.deepEqual(
    p.samples[0]?.graphs.map((g) => g.key),
    ['ok'],
  );
});

test('graphs without fields are dropped, comments and CRLF are fine', () => {
  const p = parse('# comment\r\ngraph empty\r\ntitle Nothing\r\ngraph g\r\nv.value 1\r\n', NOW);
  assert.deepEqual(
    p.samples[0]?.graphs.map((g) => g.key),
    ['g'],
  );
  assert.deepEqual(p.warnings, []);
});

test('a field without a value line has a description but no value', () => {
  const p = parse('graph g\nv.label Value\n', NOW);
  assert.equal(graph(p, 'g').fields[0]?.value, undefined);
});

test('reports preserve TSV cells and coexist with graphs and other plugins', () => {
  const p = parse(
    [
      '@ts 100',
      '@plugin load',
      'report updates',
      'title Package updates',
      'category system',
      'interval 3600',
      'cols Package\tSTATUS\tVersion',
      'row  a package \tWARN\t',
      'row b\twarn\t2  ',
      'row c',
      'row \t\t',
      '@plugin other',
      'graph load',
      'v.value 2',
      'report updates',
      'cols Service\tSTATUS',
    ].join('\r\n'),
    NOW,
  );
  assert.equal(graph(p, 'load').fields[0]?.value, 2);
  assert.deepEqual(
    p.warnings.map((w) => w.line),
    [9],
  );
  assert.deepEqual(p.samples[0]?.reports, [
    {
      key: 'updates',
      plugin: 'load',
      title: 'Package updates',
      category: 'system',
      interval: 3600,
      columns: ['Package', 'STATUS', 'Version'],
      status: 'WARN',
      rows: [
        { cells: [' a package ', 'WARN', ''], status: 'WARN' },
        { cells: ['b', 'warn', '2  '], status: 'OK' },
        { cells: ['c', '', ''], status: 'OK' },
        { cells: ['', '', ''], status: 'OK' },
      ],
    },
    {
      key: 'updates',
      plugin: 'other',
      title: 'updates',
      category: 'other',
      interval: 10,
      columns: ['Service', 'STATUS'],
      status: 'OK',
      rows: [],
    },
  ]);
});

test('report status uses only retained cells and rows, with Unicode character limits', () => {
  const long = '😀'.repeat(201);
  const columns = [long, 'STATUS', ...Array(9).fill('x')].join('\t');
  const row = `row ${long}\tWARN`;
  const p = parse(
    [
      'report r',
      `title ${long}`,
      `cols ${columns}`,
      ...Array(50).fill(row),
      'row x\tCRIT',
      'report r2',
      `cols ${'x\t'.repeat(10)}STATUS`,
      `row ${'x\t'.repeat(10)}CRIT`,
      'report broken',
      'row x',
    ].join('\n'),
    NOW,
  );
  const [r, r2, broken] = p.samples[0]?.reports ?? [];
  assert.ok(r);
  assert.equal(r.columns.length, 10);
  assert.equal(r.rows.length, 50);
  assert.equal(r.title, '😀'.repeat(200));
  assert.equal(r.columns[0], r.title);
  assert.equal(r.rows[0]?.cells[0], r.title);
  assert.equal(r.status, 'WARN');
  assert.equal(r2?.status, 'OK');
  assert.equal(broken, undefined);
  assert.ok(p.warnings.some((w) => w.line === 58 && w.message.includes('needs a cols line')));
});

test('a bad @ts stops parsing with the line number', () => {
  assert.throws(
    () => parse('@ts 100\nv.value 1\n@ts soon\n', NOW),
    (e: Error) => e instanceof ParseError && e.line === 3,
  );
});

test('warnings are capped', () => {
  const p = parse(`graph g\n${'x\n'.repeat(500)}`, NOW);
  assert.equal(p.warnings.length, MAX_WARNINGS);
});

test('max: a number, a field id, bad forms; % conditions need a max or a stack', () => {
  const p = parse(
    [
      'graph commit',
      'used.value 5',
      'used.max limit',
      'used.warning >80%',
      'limit.value 10',
      'temp.value 1',
      'temp.max 1e2',
      'temp.critical >=90%',
      'bad.value 1',
      'bad.max Not-An-Id',
      'ghost.value 1',
      'ghost.max nowhere',
      'self.value 1',
      'self.max self',
      'huge.value 1',
      'huge.max 1e301',
      'plain.value 1',
      'plain.warning >50%',
      'plain.critical >5Gi',
    ].join('\n'),
    NOW,
  );
  const f = Object.fromEntries(graph(p, 'commit').fields.map((x) => [x.key, x]));
  assert.deepEqual(f.used?.max, { ref: 'limit' });
  assert.deepEqual(f.used?.warning.map(formatCondition), ['>80%']);
  assert.deepEqual(f.temp?.max, { num: 100 });
  assert.deepEqual(f.temp?.critical.map(formatCondition), ['>=90%']);
  for (const k of ['bad', 'ghost', 'self', 'huge']) assert.equal(f[k]?.max, null, k);
  // no max: the % condition is dropped with a warning, the absolute one is kept
  assert.deepEqual(f.plain?.warning, []);
  assert.deepEqual(f.plain?.critical.map(formatCondition), ['>5Gi']);
  const messages = p.warnings.map((w) => w.message);
  assert.deepEqual(
    messages.filter((m) => m.includes('plain.warning')),
    ['commit.plain.warning: a condition in % needs plain.max or "stack yes", not applied'],
  );
  for (const k of ['bad', 'ghost', 'self', 'huge'])
    assert.equal(messages.filter((m) => m.includes(`${k}.max`)).length, 1, k);
});

test('in a stacked graph a % condition needs no max, wherever stack is written', () => {
  const body = 'graph mem\nused.value 1\nused.warning >80%\navailable.value 3\nstack yes\n';
  const p = parse(body, NOW);
  assert.deepEqual(graph(p, 'mem').fields[0]?.warning.map(formatCondition), ['>80%']);
  assert.deepEqual(p.warnings, []);
});

test('share is a yes/no graph key, off by default', () => {
  const on = parse('graph cpu\nshare yes\nuser.value 1\n', NOW);
  assert.equal(graph(on, 'cpu').share, true);
  assert.equal(graph(parse('graph cpu\nuser.value 1\n', NOW), 'cpu').share, false);
  const bad = parse('graph cpu\nshare maybe\nuser.value 1\n', NOW);
  assert.equal(graph(bad, 'cpu').share, false);
  assert.deepEqual(
    bad.warnings.map((w) => w.message),
    ['share "maybe" must be yes or no'],
  );
});
