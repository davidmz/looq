import { expect, test } from 'vitest';
import type { EventItem } from '../api/types.ts';
import { en } from '../i18n/en.ts';
import { describeEvent, pageLabel } from './events.ts';

const base: EventItem = {
  id: 1,
  ts: 1,
  host: { id: 'h', name: 'h' },
  graph: null,
  field: null,
  from: 'up',
  to: 'down',
  value: null,
  condition: null,
};

test('host events: up and down', () => {
  expect(describeEvent(base, en, 'en')).toEqual({ title: 'Host is down', detail: null });
  expect(describeEvent({ ...base, from: 'down', to: 'up' }, en, 'en').title).toBe('Host is up');
});

test('series events name the graph, field and states, with the value in graph units', () => {
  const e: EventItem = {
    ...base,
    graph: { key: 'disk', title: 'Disk /', category: 'disk' },
    field: { key: 'used', label: 'Used' },
    from: 'ok',
    to: 'critical',
    value: 1610612736,
    condition: '>1073741824',
  };
  expect(describeEvent(e, en, 'en', 1024)).toEqual({
    title: 'Disk / · Used: ok → critical',
    detail: 'value 1.5Gi (>1Gi)',
  });
  expect(describeEvent({ ...e, value: null, condition: null }, en, 'en').detail).toBeNull();
});

test('page label', () => {
  expect(pageLabel(en, 20, 20, 95)).toBe('21–40 of 95');
  expect(pageLabel(en, 0, 0, 0)).toBe('0–0 of 0');
});
