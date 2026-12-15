// `node --test scripts/` : every compose file of deploy/ keeps the backups on the host, outside the data volume.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const files = ['deploy/docker-compose.yml'];

test('deploy/compose.tls.yml exposes 80/443 without duplicating image tags', () => {
  const text = readFileSync('deploy/compose.tls.yml', 'utf8');
  assert.match(text, /"80:80"/);
  assert.match(text, /"443:443"/);
  assert.doesNotMatch(text, /^\s*image:/m);
});

for (const f of files) {
  test(`${f}: /srv/looq/backups of the host is mounted as /data/backups, without creating it`, () => {
    const text = readFileSync(f, 'utf8');
    // The long form: Docker does not create a missing source (it would be root-owned, unwritable for uid 1000).
    assert.match(text, /- type: bind\n {8}source: \/srv\/looq\/backups\n {8}target: \/data\/backups\n/);
    assert.doesNotMatch(text, /create_host_path/);
  });
}

for (const f of files) {
  test(`${f}: every service rotates its log`, () => {
    const text = readFileSync(f, 'utf8');
    assert.match(text, /x-logging: &rotated-logs\n {2}options:\n {4}max-size: 10m\n {4}max-file: "3"\n/);
    const services = text.match(/^ {4}image: /gm).length;
    assert.equal(text.match(/^ {4}logging: \*rotated-logs$/gm)?.length, services);
  });
}
