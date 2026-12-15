import { randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { Type } from 'typebox';
import { hashToken, newToken } from '../auth/crypto.ts';
import { type Db, tx } from '../db/db.ts';
import { type Status, StatusSchema } from '../states/status.ts';

const CROCKFORD = '0123456789abcdefghjkmnpqrstvwxyz';
const IPV4_MAPPED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

/** Normalizes an IPv4 or IPv6 address (strips ::ffff: from mapped IPv4); null if invalid. */
export function normalizeIp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const unmapped = IPV4_MAPPED.exec(trimmed)?.[1] ?? trimmed;
  return isIP(unmapped) ? unmapped : null;
}

/** 10 characters of Crockford base32: the id used in addresses. */
export function publicId(): string {
  const bytes = randomBytes(10);
  let id = '';
  for (const b of bytes) id += CROCKFORD[b & 31];
  return id;
}

/** Inserts with a fresh public id, retrying on the rare collision. */
export function insertWithPublicId(db: Db, insert: (id: string) => number | undefined) {
  return tx(db, () => {
    for (;;) {
      const id = publicId();
      const rowId = insert(id);
      if (rowId !== undefined) return { id: rowId, publicId: id };
    }
  });
}

export type HostRow = {
  id: number;
  public_id: string;
  name: string;
  token_hash: Uint8Array | null;
  hostname: string | null;
  ip: string | null;
  ip_override: string | null;
  agent_version: string | null;
  os: string | null;
  os_version: string | null;
  arch: string | null;
  last_seen: number | null;
  clock_skew: number | null;
  group_id: number | null;
  position: number;
  state: string | null;
  state_since: number | null;
  may_be_off: number;
  version: number;
  created_at: number;
  archived_at: number | null;
  deleted_at: number | null;
};

const NullableString = Type.Union([Type.String(), Type.Null()]);
const NullableInt = Type.Union([Type.Integer(), Type.Null()]);

export const Host = Type.Object({
  id: Type.String(),
  name: Type.String(),
  group: Type.Union([Type.Object({ id: Type.String(), name: Type.String() }), Type.Null()]),
  /** Display order within the host's group (or among ungrouped hosts). */
  position: Type.Integer(),
  hostname: NullableString,
  /** Effective IP address: manual override if set, otherwise detected from the agent. */
  ip: NullableString,
  /** Last IP address seen by the Hub when the agent sent metrics. */
  detectedIp: NullableString,
  /** Manual IP address override set by an administrator. */
  ipOverride: NullableString,
  /** ISO 3166-1 alpha-2 country code of the host IP, or null when unknown. */
  country: NullableString,
  agentVersion: NullableString,
  os: NullableString,
  osVersion: NullableString,
  arch: NullableString,
  /** Hub time of the last accepted packet. */
  lastSeen: NullableInt,
  /** Hub time minus agent time, seconds. */
  clockSkew: NullableInt,
  /** Connection: up or down; null until the first packet. */
  state: Type.Union([Type.Literal('up'), Type.Literal('down'), Type.Null()]),
  stateSince: NullableInt,
  /** Switched off on purpose now and then: down and up are journaled but not notified. */
  mayBeOff: Type.Boolean(),
  /** The worst state within the user's scope; null before the first packet and when archived. */
  status: Type.Union([StatusSchema, Type.Null()]),
  /** The host has a working token. */
  tokenActive: Type.Boolean(),
  createdAt: Type.Integer(),
  archivedAt: NullableInt,
  deletedAt: NullableInt,
  version: Type.Integer(),
});

export function toHost(db: Db, h: HostRow, status: Status | null, country: string | null = null) {
  const group =
    h.group_id === null
      ? null
      : (db.prepare('SELECT public_id, name FROM groups WHERE id = ?').get(h.group_id) as {
          public_id: string;
          name: string;
        });
  return {
    id: h.public_id,
    name: h.name,
    group: group && { id: group.public_id, name: group.name },
    position: h.position,
    hostname: h.hostname,
    ip: h.ip_override ?? h.ip,
    detectedIp: h.ip,
    ipOverride: h.ip_override,
    country,
    agentVersion: h.agent_version,
    os: h.os,
    osVersion: h.os_version,
    arch: h.arch,
    lastSeen: h.last_seen,
    clockSkew: h.clock_skew,
    state: h.state as 'up' | 'down' | null,
    stateSince: h.state_since,
    mayBeOff: h.may_be_off === 1,
    status,
    tokenActive: h.token_hash !== null,
    createdAt: h.created_at,
    archivedAt: h.archived_at,
    deletedAt: h.deleted_at,
    version: h.version,
  };
}

export const getHost = (db: Db, id: number) =>
  db.prepare('SELECT * FROM hosts WHERE id = ?').get(id) as HostRow;

export type NewHost = { id: number; publicId: string; token: string };

export function createHost(
  db: Db,
  name: string,
  now: number,
  groupId: number | null = null,
): NewHost {
  const token = newToken();
  const row = insertWithPublicId(db, (id) => {
    const r = db
      .prepare(
        `INSERT INTO hosts (public_id, name, token_hash, group_id, position, created_at)
         VALUES (
           ?, ?, ?, ?,
           (SELECT coalesce(max(position), -1) + 1 FROM hosts WHERE group_id IS ? AND deleted_at IS NULL AND archived_at IS NULL),
           ?
         )
         ON CONFLICT (public_id) DO NOTHING RETURNING id`,
      )
      .get(id, name, hashToken(token), groupId, groupId, now) as { id: number } | undefined;
    return r?.id;
  });
  return { ...row, token };
}
