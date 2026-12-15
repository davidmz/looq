import { expect, test } from 'vitest';
import { ApiError } from '../api/errors.ts';
import { currentOf } from './useVersionedSave.ts';

test('a 412 gives the current entity, everything else gives null', () => {
  const body = (code: string) => ({ error: { code, message: code }, current: { version: 7 } });
  expect(currentOf(new ApiError(412, body('version_mismatch')))).toEqual({ version: 7 });
  expect(currentOf(new ApiError(409, body('x')))).toBeNull();
  expect(currentOf(new ApiError(412, { error: { code: 'v', message: 'v' } }))).toBeNull();
  expect(currentOf(new TypeError('network'))).toBeNull();
});
