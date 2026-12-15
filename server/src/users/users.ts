import { Type } from 'typebox';
import { LOCALES, type Locale } from '../config.ts';
import type { Db } from '../db/db.ts';

export const NOTIFY_LEVELS = ['warning', 'critical'] as const;
export type NotifyLevel = (typeof NOTIFY_LEVELS)[number];

export type UserRow = {
  id: number;
  email: string;
  name: string;
  password_hash: string;
  role: string;
  locale: Locale;
  notify_level: NotifyLevel;
  notify_email: number;
  disabled_at: number | null;
  created_at: number;
  version: number;
};

export const User = Type.Object({
  id: Type.Integer(),
  email: Type.String(),
  name: Type.String(),
  role: Type.String(),
  /** Language of notifications. */
  locale: Type.Enum(LOCALES),
  /** The lowest level of series events the user wants by message (host events always). */
  notifyLevel: Type.Enum(NOTIFY_LEVELS),
  notifyEmail: Type.Boolean(),
  disabledAt: Type.Union([Type.Integer(), Type.Null()]),
  createdAt: Type.Integer(),
  version: Type.Integer(),
});

export const toUser = (u: UserRow) => ({
  id: u.id,
  email: u.email,
  name: u.name,
  role: u.role,
  locale: u.locale,
  notifyLevel: u.notify_level,
  notifyEmail: u.notify_email === 1,
  disabledAt: u.disabled_at,
  createdAt: u.created_at,
  version: u.version,
});

export const Email = Type.String({ format: 'email', maxLength: 254 });
export const Name = Type.String({ minLength: 1, maxLength: 100 });

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

export const getUser = (db: Db, id: number) =>
  db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;

export const findUserByEmail = (db: Db, email: string) =>
  db.prepare('SELECT * FROM users WHERE email = ?').get(normalizeEmail(email)) as
    | UserRow
    | undefined;
