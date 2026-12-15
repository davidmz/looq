import { execSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';

test('schema.d.ts is generated from ../server/openapi.json', () => {
  const out = join(mkdtempSync(join(tmpdir(), 'looq-web-')), 'schema.d.ts');
  execSync(`pnpm exec openapi-typescript ../server/openapi.json -o "${out}"`, { stdio: 'pipe' });
  const committed = readFileSync('src/api/schema.d.ts', 'utf8');
  expect(committed, 'run pnpm api-types').toBe(readFileSync(out, 'utf8'));
  // a separate generator process: slower than 5 s under load
}, 30_000);
