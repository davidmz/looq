// Local GeoIP lookup backed by DB-IP Country Lite MMDB, refreshed monthly in the background.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { type CountryResponse, Reader } from 'mmdb-lib';
import type { Clock } from './clock.ts';
import type { Db } from './db/db.ts';
import { getSetting, setSetting } from './settings.ts';
import { logEvent } from './system-events.ts';

const DB_FILE = 'geoip.mmdb';
const MONTH_KEY = 'geoip_month';
const ISO_CODE = /^[A-Z]{2}$/;
const DOWNLOAD_TIMEOUT_MS = 30_000;

/** Download URL for a monthly DB-IP Country Lite MMDB release (YYYY-MM). */
export const dbipUrl = (month: string) =>
  `https://download.db-ip.com/free/dbip-country-lite-${month}.mmdb.gz`;

/** UTC year-month string (YYYY-MM) for a unix timestamp in ms, shifted by `deltaMonths`. */
export function utcMonth(ms: number, deltaMonths = 0): string {
  const d = new Date(ms);
  const shifted = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + deltaMonths, 1));
  return shifted.toISOString().slice(0, 7);
}

export type GeoIpOptions = {
  db: Db;
  clock: Clock;
  dataDir: string;
  fetch?: typeof fetch;
};

export type GeoIpUpdateResult = 'fresh' | 'updated' | 'unavailable' | 'failed';

export type GeoIp = ReturnType<typeof createGeoIp>;

function openReader(buf: Buffer): Reader<CountryResponse> {
  return new Reader<CountryResponse>(buf);
}

export function createGeoIp(opts: GeoIpOptions) {
  const file = join(opts.dataDir, DB_FILE);
  const fetchFn = opts.fetch ?? fetch;
  let reader: Reader<CountryResponse> | null = null;
  let lastFailedDay: string | null = null;

  if (existsSync(file)) {
    try {
      reader = openReader(readFileSync(file));
    } catch {
      reader = null;
    }
  }

  /** Two-letter ISO 3166-1 alpha-2 country code for an IP, or null if unknown / private / no DB. */
  function lookup(ip: string | null | undefined): string | null {
    if (!reader || !ip) return null;
    try {
      const res = reader.get(ip);
      const code = res?.country?.iso_code ?? res?.registered_country?.iso_code;
      return code && ISO_CODE.test(code) ? code : null;
    } catch {
      return null;
    }
  }

  /** Country for a host: prefers the manual IP override, falls back to the detected IP. */
  function countryOf(ipOverride: string | null, detectedIp: string | null): string | null {
    return lookup(ipOverride) ?? lookup(detectedIp);
  }

  async function download(month: string): Promise<Buffer | null> {
    const res = await fetchFn(dbipUrl(month), {
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const gz = Buffer.from(await res.arrayBuffer());
    return gunzipSync(gz);
  }

  /**
   * Downloads the current month's DB-IP Country Lite database if missing or outdated.
   * On the 1st of a month before the new file is published, falls back to the previous month
   * without re-downloading it if it is already installed.
   */
  async function update(): Promise<GeoIpUpdateResult> {
    const current = utcMonth(opts.clock.now());
    const installed = reader ? getSetting(opts.db, MONTH_KEY) : undefined;
    if (reader && installed === current) return 'fresh';

    try {
      let month = current;
      let buf = await download(current);
      if (buf === null) {
        const prev = utcMonth(opts.clock.now(), -1);
        if (reader && installed === prev) return 'unavailable';
        month = prev;
        buf = await download(prev);
        if (buf === null) return 'unavailable';
      }
      const next = openReader(buf);
      mkdirSync(opts.dataDir, { recursive: true });
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, buf);
      renameSync(tmp, file);
      reader = next;
      lastFailedDay = null;
      setSetting(opts.db, MONTH_KEY, month);
      logEvent(opts, 'geoip.updated', null, { month, bytes: buf.length });
      return 'updated';
    } catch (e) {
      const today = new Date(opts.clock.now()).toISOString().slice(0, 10);
      if (lastFailedDay !== today) {
        lastFailedDay = today;
        const message = e instanceof Error ? e.message : String(e);
        logEvent(opts, 'geoip.failed', null, { error: message });
      }
      return 'failed';
    }
  }

  return {
    lookup,
    countryOf,
    update,
    /** Path of the local MMDB file. */
    file,
    /** Whether a database is loaded in memory. */
    ready: () => reader !== null,
  };
}
