// Settings shared by playwright.config.ts and the tests: a real Hub on a temporary data directory.
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const SERVER_DIR = resolve('../server');
export const DATA_DIR = join(tmpdir(), 'looq-web-e2e');
export const API_PORT = 3100;
export const WEB_URL = 'http://localhost:4173';
export const API_URL = `http://localhost:${API_PORT}`;

export const hubEnv = {
  LOOQ_DATA_DIR: DATA_DIR,
  LOOQ_PORT: String(API_PORT),
  LOOQ_PUBLIC_URL: WEB_URL,
  // a fixed installation key (32 zero bytes)
  LOOQ_SECRET_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  // tests log in many times from one address
  LOOQ_LOGIN_RATE_PER_MIN: '10000',
  LOOQ_INGEST_BURST: '1000',
  // states settle at once; a silent host is down after 30 s
  LOOQ_ALERT_DELAY_SEC: '0',
  LOOQ_HOST_DOWN_SEC: '30',
  // mail goes to e2e/smtp-sink.ts
  LOOQ_SMTP_URL: 'smtp://localhost:2526',
  LOOQ_MAIL_FROM: 'looq@example.com',
};
