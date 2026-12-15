import { Type } from 'typebox';
import type { Routes } from '../app.ts';
import { nowSec } from '../clock.ts';
import { ApiError } from '../errors.ts';
import { normalizeIp } from '../hosts/hosts.ts';
import { ParseError, parse } from './parse.ts';

const Result = Type.Object({
  /** Samples written; resends and the first value of a counter add nothing. */
  accepted: Type.Integer(),
  warnings: Type.Array(Type.Object({ line: Type.Integer(), message: Type.String() })),
});

const BEARER = /^Bearer\s+(\S+)\s*$/i;

/** POST /metrics: the agent protocol (ARCHITECTURE §4, API.md §2). */
export const ingestRoutes: Routes = (ctx) => async (app) => {
  /** Token bucket per host (SERVER.md §3). */
  const buckets = new Map<number, { tokens: number; at: number }>();
  const { ingestBurst: burst, ingestRate: rate } = ctx.config;

  app.post(
    '/metrics',
    {
      bodyLimit: ctx.config.maxBody,
      config: { agent: true },
      // The token and the rate are checked before a large body is read.
      onRequest: async (request, reply) => {
        const token = BEARER.exec(request.headers.authorization ?? '')?.[1];
        const hostId = token ? ctx.ingest.authenticate(token) : null;
        if (hostId === null) throw new ApiError(401, 'unauthorized', 'Unknown or revoked token');
        const now = ctx.clock.now() / 1000;
        const b = buckets.get(hostId) ?? { tokens: burst, at: now };
        b.tokens = Math.min(burst, b.tokens + (now - b.at) * rate);
        b.at = now;
        buckets.set(hostId, b);
        if (b.tokens < 1) {
          reply.header('retry-after', String(Math.ceil((1 - b.tokens) / rate)));
          throw new ApiError(429, 'too_many_requests', 'Too many metrics requests for this token');
        }
        b.tokens -= 1;
        request.hostId = hostId;
      },
      schema: {
        tags: ['agent'],
        summary: 'Agent metrics in the text format',
        consumes: ['text/plain'],
        security: [{ token: [] }],
        body: Type.String(),
        response: { 200: Result },
      },
    },
    async (request) => {
      const now = nowSec(ctx.clock);
      let packet: ReturnType<typeof parse>;
      try {
        packet = parse(request.body, now);
      } catch (e) {
        if (!(e instanceof ParseError)) throw e;
        throw new ApiError(400, 'parse_error', `Line ${e.line}: ${e.message}`, [{ line: e.line }]);
      }
      return ctx.ingest.write(request.hostId as number, packet, now, normalizeIp(request.ip));
    },
  );
};

declare module 'fastify' {
  interface FastifyRequest {
    /** Host of the agent token (POST /metrics). */
    hostId?: number;
  }
}
