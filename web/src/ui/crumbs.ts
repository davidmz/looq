export type Crumb = { label: string; to?: string };

/**
 * The path above a host or graph page: group, host, graph. The home crumb is added by the
 * component. A group has no page of its own, so it leads to its place in the host list.
 */
export function crumbs(
  host: { id: string; name: string; group?: { id: string; name: string } | null },
  graph?: { title: string; hostTo: string },
): Crumb[] {
  const list: Crumb[] = [];
  if (host.group) list.push({ label: host.group.name, to: `/#g${host.group.id}` });
  list.push(graph ? { label: host.name, to: graph.hostTo } : { label: host.name });
  if (graph) list.push({ label: graph.title });
  return list;
}
