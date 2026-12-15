import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { generateOpenApi, OPENAPI_FILE } from './openapi.ts';

test('openapi.json in the repository matches the code (otherwise: pnpm openapi)', async () => {
  const committed = readFileSync(OPENAPI_FILE, 'utf8');
  assert.equal(committed, await generateOpenApi());
});

test('every JSON object body is strict: extra fields are a 400', async () => {
  const spec = JSON.parse(await generateOpenApi());
  const loose: string[] = [];
  for (const [path, ops] of Object.entries<
    Record<
      string,
      { requestBody?: { content: Record<string, { schema: Record<string, unknown> }> } }
    >
  >(spec.paths)) {
    for (const [method, op] of Object.entries(ops)) {
      for (const media of Object.values(op.requestBody?.content ?? {})) {
        if (media.schema.type === 'object' && media.schema.additionalProperties !== false) {
          loose.push(`${method.toUpperCase()} ${path}`);
        }
      }
    }
  }
  assert.deepEqual(loose, [], 'use Body() from src/schema.ts');
});
