// Pure shaping of the home screen data: problems and hosts grouped for display.
import type { Alerts, Group, Host } from '../api/types.ts';
import type { Status } from '../ui/theme.ts';

const SEVERITY: Record<Status, number> = { down: 0, critical: 1, warning: 2, unknown: 3, ok: 4 };

/** Sort key of a status: the worst first. */
export const severity = (s: Status | null) => (s === null ? 5 : SEVERITY[s]);

export type Problem =
  | { kind: 'host'; hostId: string; hostName: string; since: number }
  | {
      kind: 'series';
      hostId: string;
      hostName: string;
      category: string;
      graphTitle: string;
      base: 1000 | 1024;
      fieldLabel: string;
      state: Status;
      since: number;
      value: number | null;
      condition: string | null;
    };

/**
 * Current problems: down hosts first, then series by severity (critical, warning, unknown); inside
 * one level the longest-standing first.
 */
export function problems(alerts: Alerts): Problem[] {
  const hosts: Problem[] = alerts.hosts
    .map((h) => ({
      kind: 'host' as const,
      hostId: h.host.id,
      hostName: h.host.name,
      since: h.since,
    }))
    .sort((a, b) => a.since - b.since);
  const series: Problem[] = alerts.series
    .map((s) => ({
      kind: 'series' as const,
      hostId: s.host.id,
      hostName: s.host.name,
      category: s.graph.category,
      graphTitle: s.graph.title,
      base: s.graph.base,
      fieldLabel: s.field.label,
      state: s.state,
      since: s.since,
      value: s.value,
      condition: s.condition,
    }))
    .sort((a, b) => severity(a.state) - severity(b.state) || a.since - b.since);
  return [...hosts, ...series];
}

export type Section = { id: string | null; name: string | null; hosts: Host[] };

/**
 * Hosts under their groups in the groups' order, hosts without a group last. Empty groups are
 * left out; hosts inside a group go by position, then by name.
 */
export function sections(hosts: Host[], groups: Group[]): Section[] {
  const byOrder = (a: Host, b: Host) => a.position - b.position || a.name.localeCompare(b.name);
  const out: Section[] = [];
  const ordered = [...groups].sort(
    (a, b) => a.position - b.position || a.name.localeCompare(b.name),
  );
  for (const g of ordered) {
    const members = hosts.filter((h) => h.group?.id === g.id).sort(byOrder);
    if (members.length > 0) out.push({ id: g.id, name: g.name, hosts: members });
  }
  // a host whose group the list did not mention (it cannot happen by the API, but must not vanish)
  const known = new Set(ordered.map((g) => g.id));
  const strays = hosts.filter((h) => h.group && !known.has(h.group.id));
  for (const h of strays.sort(byOrder)) {
    const last = out.find((s) => s.id === h.group?.id);
    if (last) last.hosts.push(h);
    else out.push({ id: h.group?.id ?? null, name: h.group?.name ?? null, hosts: [h] });
  }
  const loose = hosts.filter((h) => !h.group).sort(byOrder);
  if (loose.length > 0) out.push({ id: null, name: null, hosts: loose });
  return out;
}

/** Moves `fromId` to the slot of `toId`; returns null if nothing changes. */
export function reorderIds(ids: string[], fromId: string, toId: string): string[] | null {
  const from = ids.indexOf(fromId);
  const to = ids.indexOf(toId);
  if (from < 0 || to < 0 || from === to) return null;
  const next = [...ids];
  next.splice(from, 1);
  next.splice(to, 0, fromId);
  return next;
}
