// Routes of notifications: personal mutes, the Telegram link and the bot setting.
import { type Static, Type } from 'typebox';
import { hostScope, inScope, type Scope } from '../access.ts';
import type { Routes } from '../app.ts';
import { can, requirePermission } from '../auth/permissions.ts';
import { nowSec } from '../clock.ts';
import { ApiError } from '../errors.ts';
import type { HostRow } from '../hosts/hosts.ts';
import { Body, NoContent } from '../schema.ts';
import { logEvent } from '../system-events.ts';
import { BOT_TOKEN, newLinkCode, TelegramError } from './telegram.ts';

const Mute = Type.Object({
  id: Type.Integer(),
  /** Public id of the host. */
  host: Type.String(),
  hostName: Type.String(),
  /** Both null: the whole host. */
  graph: Type.Union([Type.String(), Type.Null()]),
  field: Type.Union([Type.String(), Type.Null()]),
  /** Unix seconds; null — until cancelled. */
  until: Type.Union([Type.Integer(), Type.Null()]),
  createdAt: Type.Integer(),
});

const BotStatus = Type.Object({
  configured: Type.Boolean(),
  /** The bot's username, without @. */
  bot: Type.Union([Type.String(), Type.Null()]),
});

export const notifyRoutes: Routes = (ctx) => async (app) => {
  app.get(
    '/me/mutes',
    {
      schema: {
        tags: ['notifications'],
        response: { 200: Type.Object({ items: Type.Array(Mute), total: Type.Integer() }) },
      },
    },
    async (request) => {
      const rows = ctx.db
        .prepare(
          `SELECT m.id, h.id AS hostId, h.public_id AS host, h.name AS hostName, g.key AS graph,
             s.key AS field, m.until, m.created_at AS createdAt, g.category, g.hidden
           FROM mutes m JOIN hosts h ON h.id = m.host_id
           LEFT JOIN series s ON s.id = m.series_id LEFT JOIN graphs g ON g.id = s.graph_id
           WHERE m.user_id = ? AND (m.until IS NULL OR m.until > ?) AND h.deleted_at IS NULL
           ORDER BY m.id`,
        )
        .all(request.user.id, nowSec(ctx.clock)) as (Static<typeof Mute> & {
        hostId: number;
        category: string | null;
        hidden: number | null;
      })[];
      // A mute outlives the access it was made under: what the user can no longer see is not
      // shown (the mute itself stays, so it works again if access returns).
      const scopes = new Map<number, Scope | null>();
      const manager = can(request.user, 'manage_hosts');
      const items = rows
        .filter((r) => {
          if (!scopes.has(r.hostId)) {
            const host = ctx.db.prepare('SELECT * FROM hosts WHERE id = ?').get(r.hostId);
            scopes.set(r.hostId, hostScope(ctx.db, request.user, host as HostRow));
          }
          const scope = scopes.get(r.hostId);
          if (!scope) return false;
          if (r.category === null) return true;
          return inScope(scope, r.category) && (!r.hidden || manager);
        })
        .map(({ hostId: _h, category: _c, hidden: _x, ...mute }) => ({ ...mute }));

      return { items, total: items.length };
    },
  );

  app.post(
    '/me/mutes',
    {
      schema: {
        tags: ['notifications'],
        body: Body({
          host: Type.String({ maxLength: 20 }),
          graph: Type.Optional(Type.String({ maxLength: 200 })),
          field: Type.Optional(Type.String({ maxLength: 200 })),
          // null first: coercion would turn it into 0 for the integer branch
          until: Type.Union([Type.Null(), Type.Integer()]),
        }),
        response: { 201: Mute },
      },
    },
    async (request, reply) => {
      const { host: hostId, graph, field, until } = request.body;
      const now = nowSec(ctx.clock);
      if ((graph === undefined) !== (field === undefined)) {
        throw new ApiError(400, 'validation_failed', 'graph and field go together');
      }
      if (until !== null && until <= now) {
        throw new ApiError(400, 'validation_failed', 'until must be in the future');
      }
      const host = ctx.db
        .prepare('SELECT * FROM hosts WHERE public_id = ? AND deleted_at IS NULL')
        .get(hostId) as HostRow | undefined;
      const scope = host && hostScope(ctx.db, request.user, host);
      if (!host || !scope) throw new ApiError(404, 'not_found', 'Host not found');
      let seriesId: number | null = null;
      if (graph !== undefined && field !== undefined) {
        const s = ctx.db
          .prepare(
            `SELECT s.id, g.category, g.hidden FROM series s JOIN graphs g ON g.id = s.graph_id
             WHERE g.host_id = ? AND g.key = ? AND s.key = ?`,
          )
          .get(host.id, graph, field) as
          | { id: number; category: string; hidden: number }
          | undefined;
        // The same visibility as findGraph: a hidden graph is not there for a non-manager.
        if (!s || !inScope(scope, s.category) || (s.hidden && !can(request.user, 'manage_hosts'))) {
          throw new ApiError(404, 'not_found', 'Field not found');
        }
        seriesId = s.id;
      }
      const { lastInsertRowid } = ctx.db
        .prepare(
          'INSERT INTO mutes (user_id, host_id, series_id, until, created_at) VALUES (?, ?, ?, ?, ?)',
        )
        .run(request.user.id, host.id, seriesId, until, now);
      return reply.status(201).send({
        id: Number(lastInsertRowid),
        host: host.public_id,
        hostName: host.name,
        graph: graph ?? null,
        field: field ?? null,
        until,
        createdAt: now,
      });
    },
  );

  app.delete(
    '/me/mutes/:id',
    {
      schema: {
        tags: ['notifications'],
        params: Type.Object({ id: Type.Integer() }),
        response: NoContent,
      },
    },
    async (request, reply) => {
      const { changes } = ctx.db
        .prepare('DELETE FROM mutes WHERE id = ? AND user_id = ?')
        .run(request.params.id, request.user.id);
      if (!changes) throw new ApiError(404, 'not_found', 'Mute not found');
      return reply.status(204).send(null);
    },
  );

  app.get(
    '/me/telegram',
    {
      schema: {
        tags: ['notifications'],
        response: {
          200: Type.Object({
            /** The server has a bot, so a link can be requested. */
            available: Type.Boolean(),
            linked: Type.Boolean(),
            linkedAt: Type.Union([Type.Integer(), Type.Null()]),
          }),
        },
      },
    },
    async (request) => {
      const link = ctx.db
        .prepare('SELECT linked_at FROM telegram_links WHERE user_id = ?')
        .get(request.user.id) as { linked_at: number } | undefined;
      return {
        available: ctx.telegram.api() !== undefined,
        linked: link !== undefined,
        linkedAt: link?.linked_at ?? null,
      };
    },
  );

  app.delete(
    '/me/telegram',
    { schema: { tags: ['notifications'], response: NoContent } },
    async (request, reply) => {
      ctx.db.prepare('DELETE FROM telegram_links WHERE user_id = ?').run(request.user.id);
      return reply.status(204).send(null);
    },
  );

  app.post(
    '/me/telegram/link',
    {
      schema: {
        tags: ['notifications'],
        response: {
          200: Type.Object({ code: Type.String(), url: Type.String(), expiresAt: Type.Integer() }),
        },
      },
    },
    async (request) => {
      const bot = ctx.telegram.username();
      if (!bot) throw new ApiError(409, 'not_configured', 'Telegram is not set up on the server');
      const code = newLinkCode();
      const expiresAt = nowSec(ctx.clock) + ctx.config.telegramCodeMin * 60;
      ctx.db.prepare('DELETE FROM telegram_codes WHERE user_id = ?').run(request.user.id);
      ctx.db
        .prepare('INSERT INTO telegram_codes (code, user_id, expires_at) VALUES (?, ?, ?)')
        .run(code, request.user.id, expiresAt);
      return { code, url: `https://t.me/${bot}?start=${code}`, expiresAt };
    },
  );

  const botStatus = () => ({
    configured: ctx.telegram.api() !== undefined,
    bot: ctx.telegram.username(),
  });

  app.get(
    '/admin/integrations/telegram',
    { schema: { tags: ['admin'], response: { 200: BotStatus } } },
    async (request) => {
      requirePermission(request.user, 'manage_system');
      return botStatus();
    },
  );

  app.put(
    '/admin/integrations/telegram',
    {
      schema: {
        tags: ['admin'],
        body: Body({ token: Type.String({ maxLength: 200 }) }),
        response: { 200: BotStatus },
      },
    },
    async (request) => {
      requirePermission(request.user, 'manage_system');
      const token = request.body.token.trim();
      if (!BOT_TOKEN.test(token)) {
        throw new ApiError(400, 'validation_failed', 'This does not look like a bot token', [
          { path: '/token', message: 'expected <id>:<secret> from BotFather' },
        ]);
      }
      try {
        await ctx.telegram.set(token);
      } catch (e) {
        // Telegram refused the token, or could not be reached
        const detail = e instanceof TelegramError ? e.message : 'Telegram is unreachable';
        throw new ApiError(400, 'telegram_rejected', detail);
      }
      logEvent(ctx, 'telegram.configured', request.user.id);
      return botStatus();
    },
  );

  app.delete(
    '/admin/integrations/telegram',
    { schema: { tags: ['admin'], response: NoContent } },
    async (request, reply) => {
      requirePermission(request.user, 'manage_system');
      ctx.telegram.clear();
      // Chats linked to the old bot mean nothing to a new one.
      ctx.db.prepare('DELETE FROM telegram_links').run();
      logEvent(ctx, 'telegram.removed', request.user.id);
      return reply.status(204).send(null);
    },
  );
};
