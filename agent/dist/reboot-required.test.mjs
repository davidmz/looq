import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const script = join(import.meta.dirname, 'plugins', 'reboot_required');
const header =
  'report reboot_required\ntitle Reboot Required\ncategory software\ninterval 60\ncols Reason\tSTATUS\n';

function run({ marker = false, packages } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'looq-reboot-'));
  const markerPath = join(dir, 'reboot-required');
  const packagesPath = join(dir, 'reboot-required.pkgs');
  if (marker) writeFileSync(markerPath, '');
  if (packages !== undefined) writeFileSync(packagesPath, packages);
  return spawnSync('sh', [script], {
    encoding: 'utf8',
    env: {
      ...process.env,
      LOOQ_REBOOT_REQUIRED: markerPath,
      LOOQ_REBOOT_REQUIRED_PKGS: packagesPath,
    },
  });
}

test('reports OK when no reboot is required', () => {
  const r = run();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, header);
});

test('reports every package that requested a reboot', () => {
  const r = run({
    marker: true,
    packages: 'linux-image-6.12.118+deb13-cloud-amd64\nlibc6\n',
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(
    r.stdout,
    header +
      'row linux-image-6.12.118+deb13-cloud-amd64\tWARN\n' +
      'row libc6\tWARN\n',
  );
});

test('keeps the warning when the package reason is unavailable', () => {
  for (const packages of [undefined, '', '\n\n', '\r\n\r\n']) {
    const r = run({ marker: true, packages });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, header + 'row Reboot requested\tWARN\n');
  }
});

test('keeps package names inside one report cell', () => {
  const r = run({ marker: true, packages: 'bad\tname\r\n' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, header + 'row bad name\tWARN\n');
});
