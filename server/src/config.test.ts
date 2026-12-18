import assert from 'node:assert/strict';
import { test } from 'node:test';
import { REQUIRED_ENV, TEST_SECRET_KEY } from '../test/helpers.ts';
import { ConfigError, loadConfig, maskCredentials } from './config.ts';

test('defaults', () => {
  const config = loadConfig({ ...REQUIRED_ENV, LOOQ_PUBLIC_URL: 'https://looq.example.com/' });
  assert.deepEqual(config, {
    dataDir: './data',
    publicUrl: 'https://looq.example.com',
    secretKey: Buffer.from(TEST_SECRET_KEY, 'base64'),
    host: '127.0.0.1',
    port: 3000,
    trustProxy: 0,
    defaultLocale: 'ru',
    sessionDays: 30,
    inviteDays: 7,
    loginRatePerMin: 10,
    passwordMinLength: 8,
    maxBody: 1048576,
    maxSeries: 500,
    maxFutureSec: 300,
    ingestBurst: 10,
    ingestRate: 1,
    staleDays: 7,
    hostDownSec: 120,
    alertDelaySec: 30,
    seriesEventsPerHour: 10,
    retainRawHours: 24,
    retain5mDays: 30,
    retain1hDays: 365,
    retain1dDays: 0,
    remindHours: 0,
    passwordResetMin: 60,
    telegramCodeMin: 15,
    trashDays: 7,
    backupKeep: 7,
    vacuumDays: 30,
    maintenanceHour: 3,
  });
});

test('every variable is read', () => {
  const config = loadConfig({
    ...REQUIRED_ENV,
    LOOQ_DATA_DIR: '/var/lib/looq',
    LOOQ_WEB_DIR: '/srv/looq/web',
    LOOQ_AGENT_DIR: '/srv/looq/agent',
    LOOQ_HOST: '0.0.0.0',
    LOOQ_PORT: '8080',
    LOOQ_TRUST_PROXY: '1',
    LOOQ_DEFAULT_LOCALE: 'en',
    LOOQ_SESSION_DAYS: '2',
    LOOQ_INVITE_DAYS: '3',
    LOOQ_LOGIN_RATE_PER_MIN: '4',
    LOOQ_PASSWORD_MIN_LENGTH: '12',
    LOOQ_MAX_BODY: '2048',
    LOOQ_MAX_SERIES: '50',
    LOOQ_INGEST_BURST: '3',
    LOOQ_INGEST_RATE: '2',
    LOOQ_STALE_DAYS: '3',
    LOOQ_HOST_DOWN_SEC: '60',
    LOOQ_ALERT_DELAY_SEC: '0',
    LOOQ_RETAIN_RAW_HOURS: '1',
    LOOQ_RETAIN_5M_DAYS: '2',
    LOOQ_RETAIN_1H_DAYS: '3',
    LOOQ_RETAIN_1D_DAYS: '4',
    LOOQ_SMTP_URL: 'smtp://mail.example.com:587',
    LOOQ_MAIL_FROM: 'Looq <looq@example.com>',
    LOOQ_REMIND_HOURS: '6',
    LOOQ_PASSWORD_RESET_MIN: '30',
    LOOQ_TELEGRAM_CODE_MIN: '5',
    LOOQ_TRASH_DAYS: '2',
    LOOQ_BACKUP_KEEP: '3',
    LOOQ_BACKUP_DIR: '/mnt/backups',
    LOOQ_VACUUM_DAYS: '9',
    LOOQ_MAINTENANCE_HOUR: '5',
    LOOQ_TELEGRAM_PROXY: 'http://user:pw@proxy.example.com:3128',
  });
  assert.equal(config.dataDir, '/var/lib/looq');
  assert.equal(config.webDir, '/srv/looq/web');
  assert.equal(config.agentDir, '/srv/looq/agent');
  assert.equal(config.host, '0.0.0.0');
  assert.equal(config.port, 8080);
  assert.equal(config.trustProxy, 1);
  assert.equal(config.defaultLocale, 'en');
  assert.equal(config.sessionDays, 2);
  assert.equal(config.inviteDays, 3);
  assert.equal(config.loginRatePerMin, 4);
  assert.equal(config.passwordMinLength, 12);
  assert.equal(config.maxBody, 2048);
  assert.equal(config.maxSeries, 50);
  assert.equal(config.ingestBurst, 3);
  assert.equal(config.ingestRate, 2);
  assert.equal(config.staleDays, 3);
  assert.equal(config.hostDownSec, 60);
  assert.equal(config.alertDelaySec, 0);
  assert.equal(config.smtpUrl, 'smtp://mail.example.com:587');
  assert.equal(config.mailFrom, 'Looq <looq@example.com>');
  assert.equal(config.telegramProxy, 'http://user:pw@proxy.example.com:3128');
  assert.equal(config.backupDir, '/mnt/backups');
  assert.deepEqual(
    [config.trashDays, config.backupKeep, config.vacuumDays, config.maintenanceHour],
    [2, 3, 9, 5],
  );
  assert.deepEqual(
    [config.remindHours, config.passwordResetMin, config.telegramCodeMin],
    [6, 30, 5],
  );
  assert.deepEqual(
    [config.retainRawHours, config.retain5mDays, config.retain1hDays, config.retain1dDays],
    [1, 2, 3, 4],
  );
});

test('all errors are reported at once', () => {
  assert.throws(
    () =>
      loadConfig({
        LOOQ_PUBLIC_URL: 'ftp://x',
        LOOQ_PORT: 'abc',
        LOOQ_TRUST_PROXY: 'yes',
        LOOQ_DEFAULT_LOCALE: 'de',
      }),
    (e: Error) => {
      assert.ok(e instanceof ConfigError);
      assert.match(e.message, /LOOQ_PUBLIC_URL=ftp:\/\/x: expected an http/);
      assert.match(e.message, /LOOQ_SECRET_KEY: required/);
      assert.match(e.message, /LOOQ_PORT=abc: expected an integer/);
      assert.match(e.message, /LOOQ_TRUST_PROXY=yes: expected an integer from 0 to 32/);
      assert.match(e.message, /LOOQ_DEFAULT_LOCALE=de: expected one of: ru, en/);
      return true;
    },
  );
});

test('the Telegram proxy must be an http address', () => {
  assert.throws(() => loadConfig({ ...REQUIRED_ENV, LOOQ_TELEGRAM_PROXY: 'socks5://x:1' }), /http/);
  assert.throws(
    () => loadConfig({ ...REQUIRED_ENV, LOOQ_TELEGRAM_PROXY: 'nope' }),
    /LOOQ_TELEGRAM_PROXY/,
  );
});

test('the secret key must be exactly 32 bytes', () => {
  assert.throws(
    () => loadConfig({ ...REQUIRED_ENV, LOOQ_SECRET_KEY: Buffer.alloc(16).toString('base64') }),
    /32 random bytes/,
  );
});

test('errors never print secrets and mask credentials in URLs', () => {
  assert.throws(
    () =>
      loadConfig({
        LOOQ_PUBLIC_URL: 'http://localhost',
        LOOQ_SECRET_KEY: 'sUpErSeCrEtVaLuE',
        LOOQ_TELEGRAM_PROXY: 'ftp://user:hunter2@proxy.example.com:3128',
      }),
    (e: Error) => {
      assert.match(e.message, /LOOQ_SECRET_KEY: expected 32 random bytes/);
      assert.doesNotMatch(e.message, /sUpErSeCrEtVaLuE/);
      assert.match(e.message, /LOOQ_TELEGRAM_PROXY=ftp:\/\/\*\*\*@proxy\.example\.com:3128/);
      assert.doesNotMatch(e.message, /hunter2|user:/);
      return true;
    },
  );
  assert.equal(maskCredentials('smtp://u:p@h:587 and http://h'), 'smtp://***@h:587 and http://h');
});

test('LOOQ_TRUST_PROXY is a number of hops', () => {
  const trust = (v: string) => loadConfig({ ...REQUIRED_ENV, LOOQ_TRUST_PROXY: v }).trustProxy;
  assert.equal(trust('0'), 0);
  assert.equal(trust('2'), 2);
  assert.throws(() => trust('true'), /LOOQ_TRUST_PROXY=true: expected an integer/);
});
