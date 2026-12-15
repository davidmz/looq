// Optimistic locking (API.md §1): PATCH sends If-Match with the version it edited.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Type } from 'typebox';
import { ApiError } from './errors.ts';

/** The header in route schemas; its presence is checked by expectedVersion (428, not 400). */
export const IfMatch = Type.Object({ 'if-match': Type.Optional(Type.String()) });

/** The version from If-Match. Without the header — 428: clients must send it. */
export function expectedVersion(request: FastifyRequest): number {
  const header = request.headers['if-match'];
  if (header === undefined) {
    throw new ApiError(428, 'precondition_required', 'If-Match with the version is required');
  }
  const match = /^"?(\d+)"?$/.exec(header.trim());
  if (!match) throw new ApiError(400, 'bad_if_match', 'If-Match: expected a version like "3"');
  return Number(match[1]);
}

/** 412 with the current state, so the client can show what changed. */
export function checkVersion(actual: number, expected: number, current: () => unknown): void {
  if (actual !== expected) {
    throw new ApiError(412, 'version_mismatch', 'Changed since you loaded it', [], {
      current: current(),
    });
  }
}

export function setEtag(reply: FastifyReply, version: number): void {
  reply.header('etag', `"${version}"`);
}
