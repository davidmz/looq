import { describe, expect, it } from 'vitest';
import { crumbs } from './crumbs.ts';

describe('crumbs', () => {
  const grouped = { id: 'h1', name: 'db1', group: { id: '7', name: 'Prod' } };

  it('host page: group, then the host as the current page', () => {
    expect(crumbs(grouped)).toEqual([{ label: 'Prod', to: '/#g7' }, { label: 'db1' }]);
  });

  it('graph page: group, host with a way back, graph', () => {
    expect(crumbs(grouped, { title: 'Load', hostTo: '/hosts/h1?c=system' })).toEqual([
      { label: 'Prod', to: '/#g7' },
      { label: 'db1', to: '/hosts/h1?c=system' },
      { label: 'Load' },
    ]);
  });

  it('a host without a group starts right after the house', () => {
    expect(crumbs({ id: 'h2', name: 'solo', group: null })).toEqual([{ label: 'solo' }]);
  });
});
