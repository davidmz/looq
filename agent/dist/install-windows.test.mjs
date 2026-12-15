// `node --test agent/dist/` : install.ps1 against stub commands (no admin, no network, no service).
// Windows only: it runs the Windows PowerShell 5.1 the script is written for.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const script = join(import.meta.dirname, 'install.ps1');
const HUB = 'https://looq.test';

// Stubs shadow the cmdlets and programs the script calls (functions win over both) and append
// what they were asked to do to $env:TEST_LOG.
const harness = `
$ErrorActionPreference = 'Stop'
function Log($m) { Add-Content $env:TEST_LOG $m }
function Get-CimInstance { if ($env:SVC_HUB) { [pscustomobject]@{ PathName = '"C:\\x\\looq-agent.exe" --hub ' + $env:SVC_HUB + ' --token-file "C:\\x\\token"' } } }
function Invoke-WebRequest {
    param([switch]$UseBasicParsing, [Parameter(Position = 0)]$Uri, $OutFile)
    Log "GET $Uri"
    if ($Uri -like '*/agent/latest') {
        $v = if ($env:LATEST) { $env:LATEST } else { '0.2.1' }
        return [pscustomobject]@{ Content = [Text.Encoding]::ASCII.GetBytes("$v\`n") }
    }
    if ($Uri -like '*SHA256SUMS') {
        $hash = if ($env:BAD_SUM -eq '1') { 'deadbeef' } else { (Get-FileHash -Algorithm SHA256 (Join-Path (Split-Path $OutFile) 'looq-agent-windows-amd64.exe')).Hash.ToLower() }
        Set-Content $OutFile "$hash  looq-agent-windows-amd64.exe"
        return
    }
    Set-Content $OutFile 'fake-exe'
}
function Invoke-RestMethod {
    param($Method, $Uri, $ContentType, $Body)
    Log "$Method $Uri $Body"
    if ($env:CODE_OK -ne '1') { throw 'refused' }
    [pscustomobject]@{ token = 'tok-123' }
}
function Stop-Service { Log "Stop-Service $args" }
function Restart-Service { Log "Restart-Service $args" }
function New-Service { Log "New-Service $args" }
function New-EventLog { }
function Set-ItemProperty { Log "Set-ItemProperty $args" }
function icacls { Log "icacls $args" }
function net { Log "net $args" }
function sc.exe { Log "sc.exe $args" }
try { . $env:SCRIPT } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
`;

/** Runs install.ps1; `token` and `version` pre-fill the directories like an earlier install. */
function run(env = {}, { token, version } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'looq-install-'));
  const program = join(dir, 'program');
  const data = join(dir, 'data');
  if (version) {
    mkdirSync(program);
    writeFileSync(join(program, 'looq-agent.exe'), 'old-exe');
    writeFileSync(join(program, 'version'), `${version}\n`);
  }
  if (token) {
    mkdirSync(data);
    writeFileSync(join(data, 'token'), token);
  }
  const log = join(dir, 'log');
  writeFileSync(log, '');
  const harnessFile = join(dir, 'harness.ps1');
  writeFileSync(harnessFile, harness);
  const r = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', harnessFile],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        SCRIPT: script,
        TEST_LOG: log,
        LOOQ_PROGRAM_DIR: program,
        LOOQ_DATA_DIR: data,
        LOOQ_SKIP_ADMIN_CHECK: '1',
        CODE_OK: '1',
        ...env,
      },
    },
  );
  const read = (f) => readFileSync(join(dir, f), 'utf8');
  return { ...r, log: read('log'), read, exists: (f) => existsSync(join(dir, f)) };
}

const opts = { skip: process.platform !== 'win32' };

test('a first install downloads the exe, spends the code, creates and starts the service', opts, () => {
  const r = run({ LOOQ_HUB: HUB, LOOQ_CODE: 'c0de' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, /GET https:\/\/looq\.test\/agent\/0\.2\.1\/looq-agent-windows-amd64\.exe/);
  assert.match(r.log, /POST https:\/\/looq\.test\/api\/v1\/enroll .*c0de/i);
  assert.match(r.log, /New-Service .*--hub https:\/\/looq\.test /);
  assert.match(r.log, /Restart-Service looq-agent/);
  assert.equal(r.read('data/token'), 'tok-123');
  assert.equal(r.read('program/version').trim(), '0.2.1');
  assert.equal(r.read('program/looq-agent.exe').trim(), 'fake-exe');
});

test('without a token and a code it stops before downloading anything', opts, () => {
  const r = run({ LOOQ_HUB: HUB });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /LOOQ_CODE/);
  assert.equal(r.log, '');
});

test('an update reads the hub from the service, keeps the token and restarts', opts, () => {
  const r = run({ SVC_HUB: HUB }, { token: 'old', version: '0.2.0' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, /GET https:\/\/looq\.test\/agent\/latest/);
  assert.match(r.log, /Stop-Service looq-agent/);
  assert.match(r.log, /Restart-Service looq-agent/);
  assert.doesNotMatch(r.log, /New-Service|enroll/);
  assert.equal(r.read('data/token'), 'old');
  assert.equal(r.read('program/version').trim(), '0.2.1');
});

test('the latest version already installed does nothing', opts, () => {
  const r = run({ SVC_HUB: HUB }, { token: 'old', version: '0.2.1' });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.log, /Stop-Service|Restart-Service|enroll|looq-agent-windows/);
});

test('a code on an up-to-date install only swaps the token', opts, () => {
  const r = run({ SVC_HUB: HUB, LOOQ_CODE: 'c0de' }, { token: 'old', version: '0.2.1' });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.log, /looq-agent-windows/);
  assert.match(r.log, /Restart-Service looq-agent/);
  assert.equal(r.read('data/token'), 'tok-123');
});

test('another hub in LOOQ_HUB repoints the existing service', opts, () => {
  const r = run({ SVC_HUB: 'https://old.test', LOOQ_HUB: HUB }, { token: 'old', version: '0.2.1' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, /Set-ItemProperty .*ImagePath .*--hub https:\/\/looq\.test /);
});

test('a bad checksum stops the install and leaves the old exe', opts, () => {
  const r = run({ SVC_HUB: HUB, BAD_SUM: '1' }, { token: 'old', version: '0.2.0' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Checksum/);
  assert.doesNotMatch(r.log, /Stop-Service/);
  assert.equal(r.read('program/looq-agent.exe'), 'old-exe');
});

test('a refused code is reported and writes no token', opts, () => {
  const r = run({ LOOQ_HUB: HUB, LOOQ_CODE: 'c0de', CODE_OK: '0' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /refused the code/);
  assert.equal(r.exists('data/token'), false);
});

test('a code or version with odd characters is refused before any download', opts, () => {
  assert.match(run({ LOOQ_HUB: HUB, LOOQ_CODE: 'a"b' }).stderr, /unexpected characters/);
  const r = run({ LOOQ_HUB: HUB, LOOQ_CODE: 'c0de', LATEST: '..\\..\\x' });
  assert.match(r.stderr, /Bad version/);
  assert.doesNotMatch(r.log, /looq-agent-windows/);
});
