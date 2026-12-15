// `node --test scripts/` : deploy and release-agent take the server as an argument (dry runs, nothing is sent).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const just = (...args) => spawnSync('just', ['--dry-run', ...args], { encoding: 'utf8' });
const skip = spawnSync('just', ['--version']).error ? 'just is not installed' : false;

test('deploy copies the images with scp to the server from the argument and loads them there', { skip }, () => {
  const r = just('deploy', 'my-server');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /scp "\$f" 'my-server':\/tmp\/looq-images\.tgz/);
  assert.match(r.stderr, /ssh 'my-server' "docker load -i \/tmp\/looq-images\.tgz && rm -f \/tmp\/looq-images\.tgz"/);
});

test('release-agent uploads the files, both install scripts, the shell agent, and "latest" last', { skip }, () => {
  const r = just('release-agent', 'my-server', '/srv/looq');
  assert.equal(r.status, 0, r.stderr);
  const uploads = r.stderr.split('\n').filter((l) => /^(ssh|scp) /.test(l));
  assert.equal(uploads.length, 4);
  assert.match(uploads[1], /scp .*'my-server':'\/srv\/looq'\/agent\//);
  assert.match(uploads[2], /install\.sh agent\/dist\/install\.ps1 agent\/dist\/looq-agent\.sh 'my-server':'\/srv\/looq'\/agent\/$/);
  assert.match(uploads[3], /agent\/latest"$/);
});

test('release-agent defaults to /opt/looq, and the server argument is required', { skip }, () => {
  assert.match(just('release-agent', 'my-server').stderr, /'\/opt\/looq'\/agent\/latest/);
  assert.notEqual(just('deploy').status, 0);
  assert.notEqual(just('release-agent').status, 0);
});

test('bump updates both packages and docker-compose.yml in one commit', { skip }, () => {
  const r = just('bump', '0.4.0');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /git add server\/package\.json web\/package\.json deploy\/docker-compose\.yml/);
  assert.match(r.stderr, /git commit -m "bump to 0\.4\.0"/);
  assert.notEqual(just('bump').status, 0);
});
