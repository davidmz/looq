import { expect, test } from 'vitest';
import { createApi, ifMatch, latestAgentVersion, ok } from './client.ts';
import { ApiError } from './errors.ts';

function recorder(status: number, body: unknown) {
  const seen: Request[] = [];
  const fetch = async (req: Request | string | URL) => {
    seen.push(req as Request);
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { seen, fetch: fetch as typeof globalThis.fetch };
}

test('every request carries X-Requested-With and same-origin credentials', async () => {
  const r = recorder(200, { version: '0.1.0', apiVersion: '1', mail: false, telegram: null });
  const api = createApi('http://hub.test', r.fetch);
  const info = await ok(api.GET('/api/v1/server-info'));
  expect(info.apiVersion).toBe('1');
  expect(r.seen[0]?.headers.get('x-requested-with')).toBe('looq');
  expect(r.seen[0]?.credentials).toBe('same-origin');
});

test('a non-2xx response becomes ApiError', async () => {
  const r = recorder(401, {
    error: { code: 'invalid_credentials', message: 'Wrong', details: [] },
  });
  const api = createApi('http://hub.test', r.fetch);
  const err = await ok(
    api.POST('/api/v1/auth/login', { body: { email: 'a@b.c', password: 'x' } }),
  ).catch((e) => e);
  expect(err).toBeInstanceOf(ApiError);
  expect([err.status, err.code]).toEqual([401, 'invalid_credentials']);
});

test('If-Match is required by type and sent quoted', async () => {
  const r = recorder(200, {});
  const api = createApi('http://hub.test', r.fetch);
  await api.PATCH('/api/v1/hosts/{id}', {
    params: { path: { id: 'h1' }, header: ifMatch(3) },
    body: { name: 'x' },
  });
  expect(r.seen[0]?.headers.get('if-match')).toBe('"3"');
  // @ts-expect-error the version header cannot be left out
  api.PATCH('/api/v1/hosts/{id}', { params: { path: { id: 'h1' } }, body: { name: 'x' } });
});

test('latestAgentVersion reads and validates the static release pointer', async () => {
  const fetch = async () => new Response(' 0.3.2\n');
  await expect(latestAgentVersion(fetch)).resolves.toBe('0.3.2');

  const html = async () => new Response('<!doctype html>');
  await expect(latestAgentVersion(html)).rejects.toThrow('Invalid agent version');
});
