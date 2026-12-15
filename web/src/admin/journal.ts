/** The data of a journal entry as `key: value` pairs; nested values as compact JSON. */
export function describeData(data: Record<string, unknown>): string {
  return Object.entries(data)
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join(', ');
}
