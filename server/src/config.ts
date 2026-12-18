// The only place that lists server parameters (webapp-stack, SERVER §4).
// Each parameter: environment variable, default and a parser that validates.

type Param<T> = {
  env: string;
  /** The value is never printed, not even in an error. */
  secret?: true;
  default?: string;
  /** Not set means undefined instead of an error. */
  optional?: true;
  parse: (raw: string) => T;
};

const text = (raw: string) => raw;

const int =
  (min: number, max: number) =>
  (raw: string): number => {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) {
      throw new Error(`expected an integer from ${min} to ${max}`);
    }
    return n;
  };

const url = (raw: string): string => {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('expected a URL, for example https://looq.example.com');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error('expected an http:// or https:// address');
  }
  return u.origin;
};

/** Installation key: 32 random bytes in base64. */
const secretKey = (raw: string): Buffer => {
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32 || key.toString('base64') !== raw.trim()) {
    throw new Error('expected 32 random bytes in base64, for example: openssl rand -base64 32');
  }
  return key;
};

/** A proxy address with credentials kept, like http://user:pass@host:3128. */
const proxyUrl = (raw: string): string => {
  const u = new URL(raw);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error('expected an http:// or https:// proxy address');
  }
  return raw;
};

const oneOf =
  <const T extends readonly string[]>(values: T) =>
  (raw: string): T[number] => {
    if (!values.includes(raw)) throw new Error(`expected one of: ${values.join(', ')}`);
    return raw as T[number];
  };

export const LOCALES = ['ru', 'en'] as const;
export type Locale = (typeof LOCALES)[number];

const params = {
  dataDir: { env: 'LOOQ_DATA_DIR', default: './data', parse: text },
  webDir: { env: 'LOOQ_WEB_DIR', optional: true, parse: text },
  agentDir: { env: 'LOOQ_AGENT_DIR', optional: true, parse: text },
  publicUrl: { env: 'LOOQ_PUBLIC_URL', parse: url },
  /** Encrypts secrets stored in the database (bot tokens). Required and never defaulted. */
  secretKey: { env: 'LOOQ_SECRET_KEY', secret: true, parse: secretKey },
  host: { env: 'LOOQ_HOST', default: '127.0.0.1', parse: text },
  port: { env: 'LOOQ_PORT', default: '3000', parse: int(0, 65535) },
  /**
   * Reverse proxies in front of the server whose X-Forwarded-For is believed: 0 — none (the
   * peer address is the client), 1 — one proxy such as Caddy on the same host.
   */
  trustProxy: { env: 'LOOQ_TRUST_PROXY', default: '0', parse: int(0, 32) },
  /** Language of new users and of texts without a known reader. */
  defaultLocale: { env: 'LOOQ_DEFAULT_LOCALE', default: 'ru', parse: oneOf(LOCALES) },
  sessionDays: { env: 'LOOQ_SESSION_DAYS', default: '30', parse: int(1, 3650) },
  inviteDays: { env: 'LOOQ_INVITE_DAYS', default: '7', parse: int(1, 365) },
  /** Failed logins per minute per address and per account. */
  loginRatePerMin: { env: 'LOOQ_LOGIN_RATE_PER_MIN', default: '10', parse: int(1, 10_000) },
  passwordMinLength: { env: 'LOOQ_PASSWORD_MIN_LENGTH', default: '8', parse: int(1, 1024) },
  /** Largest metrics body, bytes (ARCHITECTURE §4.2). */
  maxBody: { env: 'LOOQ_MAX_BODY', default: '1048576', parse: int(1024, 64 * 1024 * 1024) },
  /** Series per host; values of new series beyond it are rejected (ARCHITECTURE §4.2). */
  maxSeries: { env: 'LOOQ_MAX_SERIES', default: '500', parse: int(1, 100_000) },
  /** Samples later than this many seconds ahead of the Hub clock are dropped (SERVER.md §3). */
  maxFutureSec: { env: 'LOOQ_MAX_FUTURE_SEC', default: '300', parse: int(0, 86_400) },
  /** Metrics requests a token may send back to back (SERVER.md §3). */
  ingestBurst: { env: 'LOOQ_INGEST_BURST', default: '10', parse: int(1, 1000) },
  /** Metrics requests per second a token earns back. */
  ingestRate: { env: 'LOOQ_INGEST_RATE', default: '1', parse: int(1, 1000) },
  /** A graph silent this long is hidden and takes no part in states (ARCHITECTURE §8.5). */
  staleDays: { env: 'LOOQ_STALE_DAYS', default: '7', parse: int(1, 3650) },
  /** A host without packets this long is down (ARCHITECTURE §8.2). */
  hostDownSec: { env: 'LOOQ_HOST_DOWN_SEC', default: '120', parse: int(10, 86_400) },
  /** A new series state must hold this long before it counts (ARCHITECTURE §8.3). */
  alertDelaySec: { env: 'LOOQ_ALERT_DELAY_SEC', default: '30', parse: int(0, 86_400) },
  /** Notifications of one series per hour; beyond it only its state changes (SERVER.md §3). */
  seriesEventsPerHour: { env: 'LOOQ_SERIES_EVENTS_PER_HOUR', default: '10', parse: int(1, 10_000) },
  /** How long each resolution is kept (ARCHITECTURE §6.6); 0 — forever. */
  retainRawHours: { env: 'LOOQ_RETAIN_RAW_HOURS', default: '24', parse: int(0, 1_000_000) },
  retain5mDays: { env: 'LOOQ_RETAIN_5M_DAYS', default: '30', parse: int(0, 100_000) },
  retain1hDays: { env: 'LOOQ_RETAIN_1H_DAYS', default: '365', parse: int(0, 100_000) },
  retain1dDays: { env: 'LOOQ_RETAIN_1D_DAYS', default: '0', parse: int(0, 100_000) },
  /** A deleted host stays in the trash this long, then its data is erased (ARCHITECTURE §10.3). */
  trashDays: { env: 'LOOQ_TRASH_DAYS', default: '7', parse: int(1, 3650) },
  /** Daily copies kept (manual ones are never rotated away). */
  backupKeep: { env: 'LOOQ_BACKUP_KEEP', default: '7', parse: int(1, 3650) },
  /** Where copies go; default <dataDir>/backups. Better another disk. */
  backupDir: { env: 'LOOQ_BACKUP_DIR', optional: true, parse: text },
  /** VACUUM when the last one is this old (ARCHITECTURE §6.6). */
  vacuumDays: { env: 'LOOQ_VACUUM_DAYS', default: '30', parse: int(1, 3650) },
  /** UTC hour after which the nightly work (backup, optimize) starts; VACUUM within 3 hours of it. */
  maintenanceHour: { env: 'LOOQ_MAINTENANCE_HOUR', default: '3', parse: int(0, 23) },
  /** Proxy for Telegram requests, for servers where it is blocked. Without it — direct. */
  telegramProxy: { env: 'LOOQ_TELEGRAM_PROXY', optional: true, parse: proxyUrl },
  /** Mail server, like smtp://user:pass@host:587. Without it and mailFrom there is no mail. */
  smtpUrl: { env: 'LOOQ_SMTP_URL', optional: true, parse: text },
  mailFrom: { env: 'LOOQ_MAIL_FROM', optional: true, parse: text },
  /** A critical series is repeated this often (ARCHITECTURE §8.6); 0 — never. */
  remindHours: { env: 'LOOQ_REMIND_HOURS', default: '0', parse: int(0, 8760) },
  passwordResetMin: { env: 'LOOQ_PASSWORD_RESET_MIN', default: '60', parse: int(1, 10_080) },
  /** How long the code that links a Telegram chat works. */
  telegramCodeMin: { env: 'LOOQ_TELEGRAM_CODE_MIN', default: '15', parse: int(1, 1440) },
} satisfies Record<string, Param<unknown>>;

type Params = typeof params;
export type Config = {
  [K in keyof Params]:
    | ReturnType<Params[K]['parse']>
    | (Params[K] extends { optional: true } ? undefined : never);
};

export class ConfigError extends Error {}

/** user:password@ in a URL becomes ***@: errors and logs must not carry credentials. */
export const maskCredentials = (raw: string) => raw.replace(/\/\/[^/@\s]*@/g, '//***@');

/** Reads and checks all parameters at once to report every error, not just the first. */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const config: Record<string, unknown> = {};
  const errors: string[] = [];
  for (const [key, param] of Object.entries(params) as [string, Param<unknown>][]) {
    const raw = env[param.env] || param.default;
    if (raw === undefined && 'optional' in param) continue;
    if (raw === undefined) {
      errors.push(`${param.env}: required variable is not set`);
      continue;
    }
    try {
      config[key] = param.parse(raw);
    } catch (e) {
      const shown = 'secret' in param ? '' : `=${maskCredentials(raw)}`;
      errors.push(`${param.env}${shown}: ${maskCredentials((e as Error).message)}`);
    }
  }
  if (errors.length > 0) {
    throw new ConfigError(`Invalid configuration:\n  ${errors.join('\n  ')}`);
  }
  return config as Config;
}
