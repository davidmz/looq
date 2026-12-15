import { STATUS_CODES } from 'node:http';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';

/** Thrown by handlers to answer in the common error format. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown[];
  /** Response fields next to error, such as current of a 412. */
  readonly extra: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    details: unknown[] = [],
    extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    this.extra = extra;
  }
}

/** Error code from the HTTP status: 404 → not_found, 413 → payload_too_large. */
const codeFor = (status: number) =>
  (STATUS_CODES[status] ?? 'error').toLowerCase().replace(/[^a-z]+/g, '_');

const send = (
  reply: FastifyReply,
  status: number,
  code: string,
  message: string,
  details: unknown[] = [],
  extra: Record<string, unknown> = {},
) => reply.status(status).send({ error: { code, message, details }, ...extra });

export function errorHandler(error: FastifyError, request: FastifyRequest, reply: FastifyReply) {
  if (error instanceof ApiError) {
    return send(reply, error.status, error.code, error.message, error.details, error.extra);
  }
  if (error.validation) {
    const details = error.validation.map((v) => ({ path: v.instancePath, message: v.message }));
    return send(reply, 400, 'validation_failed', error.message, details);
  }
  // The database is locked (a VACUUM began under a request): a retry will pass.
  if ((error as { errcode?: number }).errcode === 5) {
    reply.header('retry-after', '30');
    return send(reply, 503, 'maintenance', 'The database is busy, try again in a minute');
  }
  const status = error.statusCode ?? 500;
  if (status < 500) {
    return send(reply, status, codeFor(status), error.message);
  }
  request.log.error(error);
  return send(reply, 500, 'internal_error', 'Internal server error');
}

export function notFoundHandler(request: FastifyRequest, reply: FastifyReply) {
  return send(reply, 404, 'not_found', `Route ${request.method} ${request.url} not found`);
}
