import { expect, test } from 'vitest';
import { en } from '../i18n/en.ts';
import { ApiError, errorText, fieldErrors, loginUrl, reaction, safeNext } from './errors.ts';

const body = (code: string, details: unknown[] = []) => ({
  error: { code, message: `server says ${code}`, details },
});

test('reaction table', () => {
  expect(reaction(new ApiError(401, body('unauthorized')))).toBe('login');
  // a wrong password at login is also 401, but not a lost session
  expect(reaction(new ApiError(401, body('invalid_credentials')))).toBe('show');
  expect(reaction(new ApiError(404, body('not_found')))).toBe('not-found');
  expect(reaction(new ApiError(412, body('version_mismatch')))).toBe('conflict');
  expect(reaction(new ApiError(428, body('precondition_required')))).toBe('client-bug');
  expect(reaction(new ApiError(500, undefined))).toBe('show');
  expect(reaction(new TypeError('network'))).toBe('show');
});

test('ApiError reads the error body and survives a foreign one', () => {
  const e = new ApiError(412, { ...body('version_mismatch'), current: { version: 4 } });
  expect([e.status, e.code, e.current]).toEqual([412, 'version_mismatch', { version: 4 }]);
  const plain = new ApiError(502, '<html>bad gateway</html>');
  expect([plain.code, plain.message]).toEqual(['http_error', 'HTTP 502']);
});

test('errorText: translation by code, then generic 404, then the server text', () => {
  expect(errorText(en, new ApiError(401, body('invalid_credentials')))).toBe(
    en.errors.invalid_credentials,
  );
  expect(errorText(en, new ApiError(404, body('whatever')))).toBe(en.errors.notFound);
  expect(errorText(en, new ApiError(400, body('weird')))).toBe('server says weird');
  expect(errorText(en, new TypeError('x'))).toBe(en.errors.network);
});

test('fieldErrors maps 400 details to fields', () => {
  const e = new ApiError(400, body('validation_failed', [{ path: '/password', message: 'short' }]));
  expect(fieldErrors(e)).toEqual({ password: 'short' });
  expect(fieldErrors(new ApiError(500, undefined))).toEqual({});
});

test('login redirect keeps the page and refuses foreign targets', () => {
  expect(loginUrl('/hosts/a b', '?p=1')).toBe('/login?next=%2Fhosts%2Fa%20b%3Fp%3D1');
  expect(safeNext('/hosts/x?p=1')).toBe('/hosts/x?p=1');
  expect(safeNext('//evil.example')).toBe('/');
  expect(safeNext('https://evil.example')).toBe('/');
  expect(safeNext(null)).toBe('/');
});

test('trash and last-admin conflicts have their own texts', () => {
  const e = (code: string) => new ApiError(409, { error: { code, message: 'server text' } });
  expect(errorText(en, e('purge_due'))).toBe(en.errors.purge_due);
  expect(errorText(en, e('last_admin'))).toBe(en.errors.last_admin);
});
