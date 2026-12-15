/** The secret token of a link sits in the fragment (`/invite#<token>`): it never reaches server logs. */
export function tokenFromHash(hash: string): string | null {
  const token = hash.replace(/^#/, '').trim();
  return token === '' ? null : token;
}
