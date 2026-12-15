import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { tempDir } from '../../test/helpers.ts';
import { openDb, schemaVersion, tx } from './db.ts';

function migrations(files: Record<string, string>): string {
  const dir = join(tempDir(), 'migrations');
  mkdirSync(dir);
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(dir, name), sql);
  return dir;
}

test('migrations apply in order and only once', () => {
  const file = join(tempDir(), 'a.db');
  const dir = migrations({
    '0001_a.sql': 'CREATE TABLE a (x INTEGER);',
    '0002_b.sql': 'INSERT INTO a VALUES (1);',
  });
  openDb(file, dir).close();
  const db = openDb(file, dir);
  assert.equal(schemaVersion(db), 2);
  assert.equal((db.prepare('SELECT count(*) AS n FROM a').get() as { n: number }).n, 1);
  db.close();
});

test('a gap in migration numbers stops the start', () => {
  const dir = migrations({ '0001_a.sql': 'SELECT 1;', '0003_c.sql': 'SELECT 1;' });
  assert.throws(() => openDb(':memory:', dir), /expected 2, found 0003_c.sql/);
});

test('a database newer than the code stops the start', () => {
  const file = join(tempDir(), 'a.db');
  openDb(file, migrations({ '0001_a.sql': 'SELECT 1;', '0002_b.sql': 'SELECT 1;' })).close();
  assert.throws(
    () => openDb(file, migrations({ '0001_a.sql': 'SELECT 1;' })),
    /newer than the code/,
  );
});

test('a failed migration leaves the schema untouched', () => {
  const file = join(tempDir(), 'a.db');
  const dir = migrations({ '0001_a.sql': 'CREATE TABLE a (x INTEGER); SELECT nope();' });
  assert.throws(() => openDb(file, dir));
  const db = openDb(file, migrations({}));
  assert.equal(schemaVersion(db), 0);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'a'").get(), undefined);
  db.close();
});

test('tx rolls back on error and joins an outer transaction', () => {
  const db = openDb(':memory:', migrations({ '0001_a.sql': 'CREATE TABLE a (x INTEGER);' }));
  assert.throws(() =>
    tx(db, () => {
      db.exec('INSERT INTO a VALUES (1)');
      tx(db, () => db.exec('INSERT INTO a VALUES (2)'));
      throw new Error('boom');
    }),
  );
  assert.equal((db.prepare('SELECT count(*) AS n FROM a').get() as { n: number }).n, 0);
  db.close();
});
