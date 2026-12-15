// The only place that makes requests to the Hub (CLIENT.md).
import createClient from 'openapi-fetch';
import { ApiError } from './errors.ts';
import type { paths } from './schema.d.ts';

/**
 * The contract marks If-Match optional (the server answers 428 without it). Here it is required
 * wherever it is declared, so forgetting the version of an entity fails to compile.
 */
type RequireIfMatch<Op> = Op extends { parameters: { header?: infer H } }
  ? [H] extends [never]
    ? Op
    : [H] extends [{ 'if-match'?: string }]
      ? Omit<Op, 'parameters'> & {
          parameters: Omit<Op['parameters'], 'header'> & {
            header: Omit<H, 'if-match'> & { 'if-match': string };
          };
        }
      : Op
  : Op;

export type Paths = { [P in keyof paths]: { [M in keyof paths[P]]: RequireIfMatch<paths[P][M]> } };

export function createApi(baseUrl = '', fetch?: typeof globalThis.fetch) {
  const client = createClient<Paths>({ baseUrl, credentials: 'same-origin', fetch });
  // CSRF: the server accepts state-changing requests only with this header
  client.use({
    onRequest({ request }) {
      request.headers.set('X-Requested-With', 'looq');
      return request;
    },
  });
  return client;
}

export const api = createApi();

/** The agent release is a static file served by the web container, outside the OpenAPI API. */
export async function latestAgentVersion(fetch = globalThis.fetch): Promise<string> {
  const response = await fetch('/agent/latest', { credentials: 'same-origin' });
  if (!response.ok) throw new ApiError(response.status, undefined);
  const version = (await response.text()).trim();
  if (!/^[0-9][0-9A-Za-z.+~-]*$/.test(version)) throw new Error('Invalid agent version');
  return version;
}

export const ifMatch = (version: number) => ({ 'if-match': `"${version}"` });

/** The response data, or ApiError for any non-2xx status. */
export async function ok<T>(
  call: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  const { data, error, response } = await call;
  if (!response.ok) throw new ApiError(response.status, error);
  return data as T;
}
