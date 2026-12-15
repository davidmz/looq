// Error bodies of the server: { error: { code, message, details }, current? } (openapi.json has none).
import type { Dict } from '../i18n/ru.ts';

export type ErrorBody = {
  error: { code: string; message: string; details?: unknown[] };
  /** On 412: the current state of the entity, same shape as its GET. */
  current?: unknown;
};

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown[];
  readonly current: unknown;

  constructor(status: number, body: unknown) {
    const e = isErrorBody(body) ? body : undefined;
    super(e?.error.message ?? `HTTP ${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.code = e?.error.code ?? 'http_error';
    this.details = e?.error.details ?? [];
    this.current = e?.current;
  }
}

function isErrorBody(body: unknown): body is ErrorBody {
  const error = (body as ErrorBody | null)?.error;
  return typeof error?.code === 'string' && typeof error.message === 'string';
}

/** What the UI does about an error (CLIENT.md, reaction table). */
export type Reaction = 'login' | 'not-found' | 'conflict' | 'client-bug' | 'show';

export function reaction(err: unknown): Reaction {
  if (!(err instanceof ApiError)) return 'show';
  // `unauthorized` is an expired session; a wrong password at login is 401 `invalid_credentials`
  if (err.status === 401 && err.code === 'unauthorized') return 'login';
  if (err.status === 404) return 'not-found';
  if (err.status === 412) return 'conflict';
  if (err.status === 428) return 'client-bug';
  return 'show';
}

/** Message for the user: a translation by code, a generic one for 404/network, else the server text. */
export function errorText(t: Dict, err: unknown): string {
  if (!(err instanceof ApiError)) return t.errors.network;
  const byCode = (t.errors as Record<string, string>)[err.code];
  if (byCode) return byCode;
  if (reaction(err) === 'not-found') return t.errors.notFound;
  if (reaction(err) === 'client-bug') return t.errors.clientBug;
  return err.message;
}

/** Field errors of a 400: { path: '/password', message } → { password: message }. */
export function fieldErrors(err: unknown): Record<string, string> {
  if (!(err instanceof ApiError) || err.status !== 400) return {};
  const out: Record<string, string> = {};
  for (const d of err.details as { path?: string; message?: string }[]) {
    if (d.path && d.message) out[d.path.replace(/^\//, '')] = d.message;
  }
  return out;
}

/** Where an expired session sends the user: the login page that returns to the current page. */
export const loginUrl = (pathname: string, search = '') =>
  `/login?next=${encodeURIComponent(pathname + search)}`;

/** `next` from the login URL, only a path of this site (no open redirect). */
export function safeNext(next: string | null): string {
  return next?.startsWith('/') && !next.startsWith('//') ? next : '/';
}
