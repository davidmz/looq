import { expect, test } from 'vitest';
import type { Alerts } from '../api/types.ts';
import { worstAlertTone } from './StatusFavicon.tsx';

const series = (state: 'warning' | 'critical' | 'unknown'): Alerts['series'][number] => ({
  host: { id: 'h1', name: 'web1' },
  graph: { key: 'cpu', title: 'CPU', category: 'system', vlabel: '%', base: 1000 },
  field: { key: 'used', label: 'Used' },
  state,
  since: 100,
  value: 90,
  condition: '>80',
});

test('worstAlertTone maps active alerts to default, warning, or critical favicon', () => {
  expect(worstAlertTone(undefined)).toBe('default');
  expect(worstAlertTone({ hosts: [], series: [] })).toBe('default');
  expect(worstAlertTone({ hosts: [], series: [series('unknown')] })).toBe('default');
  expect(worstAlertTone({ hosts: [], series: [series('warning')] })).toBe('warning');
  expect(worstAlertTone({ hosts: [], series: [series('warning'), series('critical')] })).toBe(
    'critical',
  );
  expect(
    worstAlertTone({
      hosts: [{ host: { id: 'h1', name: 'web1' }, since: 100 }],
      series: [series('warning')],
    }),
  ).toBe('critical');
});
