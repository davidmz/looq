import { expect, test } from 'vitest';
import type { Alerts, Group, Host } from '../api/types.ts';
import { problems, reorderIds, sections, severity } from './model.ts';

const host = (id: string, name: string, group: Host['group'] = null, position = 0): Host => ({
  id,
  name,
  group,
  position,
  hostname: null,
  ip: null,
  detectedIp: null,
  ipOverride: null,
  country: null,
  agentVersion: null,
  os: null,
  osVersion: null,
  arch: null,
  lastSeen: null,
  clockSkew: null,
  state: null,
  stateSince: null,
  mayBeOff: false,
  status: null,
  tokenActive: true,
  createdAt: 0,
  archivedAt: null,
  deletedAt: null,
  version: 1,
});
const group = (id: string, name: string, position: number): Group => ({
  id,
  name,
  position,
  hostCount: 0,
  version: 1,
});

test('problems: down hosts first, then series from the worst', () => {
  const s = (hostId: string, state: 'warning' | 'critical' | 'unknown', since: number) => ({
    host: { id: hostId, name: hostId },
    graph: { key: 'g', title: 'G', category: 'system', vlabel: 'bytes', base: 1024 as const },
    field: { key: 'f', label: 'F' },
    state,
    since,
    value: 1,
    condition: '>0',
  });
  const alerts: Alerts = {
    hosts: [
      { host: { id: 'late', name: 'late' }, since: 200 },
      { host: { id: 'early', name: 'early' }, since: 100 },
    ],
    series: [
      s('w', 'warning', 50),
      s('u', 'unknown', 10),
      s('c2', 'critical', 90),
      s('c1', 'critical', 20),
    ],
  };
  expect(problems(alerts).map((p) => p.hostId)).toEqual(['early', 'late', 'c1', 'c2', 'w', 'u']);
  expect(problems(alerts).find((p) => p.kind === 'series')).toMatchObject({ base: 1024 });
  expect(problems({ hosts: [], series: [] })).toEqual([]);
});

test('severity orders statuses from the worst; no status is the mildest', () => {
  const order = (['ok', 'warning', 'down', null, 'critical', 'unknown'] as const).toSorted(
    (a, b) => severity(a) - severity(b),
  );
  expect(order).toEqual(['down', 'critical', 'warning', 'unknown', 'ok', null]);
});

test('sections: groups by position, hosts by name, ungrouped last, empty groups hidden', () => {
  const prod = { id: 'p', name: 'prod' };
  const lab = { id: 'l', name: 'lab' };
  const out = sections(
    [host('1', 'zeta', prod), host('2', 'alpha', prod), host('3', 'loner'), host('4', 'beta', lab)],
    [group('l', 'lab', 2), group('p', 'prod', 1), group('e', 'empty', 0)],
  );
  expect(out.map((s) => [s.name, s.hosts.map((h) => h.name)])).toEqual([
    ['prod', ['alpha', 'zeta']],
    ['lab', ['beta']],
    [null, ['loner']],
  ]);
});

test('sections: hosts inside a group sort by position first, then name', () => {
  const prod = { id: 'p', name: 'prod' };
  const out = sections(
    [
      host('1', 'alpha', prod, 2),
      host('2', 'zeta', prod, 0),
      host('3', 'beta', prod, 0),
      host('4', 'gamma', prod, 1),
    ],
    [group('p', 'prod', 0)],
  );
  expect(out[0]?.hosts.map((h) => h.name)).toEqual(['beta', 'zeta', 'gamma', 'alpha']);
});

test('reorderIds moves an item to the target slot', () => {
  expect(reorderIds(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b']);
  expect(reorderIds(['a', 'b', 'c'], 'a', 'c')).toEqual(['b', 'c', 'a']);
  expect(reorderIds(['a', 'b', 'c'], 'b', 'b')).toBeNull();
  expect(reorderIds(['a', 'b', 'c'], 'x', 'a')).toBeNull();
});

test('sections: a host of a group missing from the list is not lost', () => {
  const out = sections([host('1', 'a', { id: 'x', name: 'ghost' })], []);
  expect(out).toEqual([{ id: 'x', name: 'ghost', hosts: [expect.objectContaining({ id: '1' })] }]);
  expect(sections([], [])).toEqual([]);
});
