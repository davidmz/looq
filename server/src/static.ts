import type { Stats } from 'node:fs';
import { createReadStream, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { notFoundHandler } from './errors.ts';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.sh': 'text/plain; charset=utf-8',
  '.ps1': 'text/plain; charset=utf-8',
  '.deb': 'application/vnd.debian.binary-package',
  '.apk': 'application/vnd.android.package-archive',
  '.exe': 'application/vnd.microsoft.portable-executable',
};

function filePath(rootDir: string, pathname: string) {
  const root = resolve(rootDir);
  const full = resolve(root, `.${pathname}`);
  return full === root || full.startsWith(root + sep) ? full : undefined;
}

function sendFile(
  rootDir: string,
  pathname: string,
  request: FastifyRequest,
  reply: FastifyReply,
  cacheControl: string,
  contentType?: string,
) {
  const path = filePath(rootDir, pathname);
  if (!path) return reply.code(400).send();
  let stat: Stats;
  try {
    stat = statSync(path);
    if (!stat.isFile()) return false;
  } catch {
    return false;
  }
  const etag = `W/"${stat.size.toString(16)}-${stat.mtime.getTime().toString(16)}"`;
  reply
    .header('Cache-Control', cacheControl)
    .header('ETag', etag)
    .header('Content-Length', stat.size)
    .type(contentType ?? MIME[extname(path).toLowerCase()] ?? 'application/octet-stream');
  const ifNoneMatch = request.headers['if-none-match'];
  const matches = (Array.isArray(ifNoneMatch) ? ifNoneMatch.join(',') : ifNoneMatch)
    ?.split(',')
    .some((tag) => tag.trim() === etag || tag.trim() === '*');
  if (matches) {
    return reply.code(304).send();
  }
  return reply.code(200).send(request.method === 'HEAD' ? undefined : createReadStream(path));
}

export function staticRoutes(opts: { webDir?: string; agentDir?: string }): FastifyPluginAsync {
  return async (app) => {
    app.route({
      method: ['GET', 'HEAD'],
      url: '/*',
      schema: { hide: true },
      handler: (request, reply) => {
        const rawPath = request.url.split('?', 1)[0] ?? '/';
        let pathname: string;
        try {
          pathname = decodeURIComponent(rawPath);
        } catch {
          return reply.code(400).send();
        }
        if (pathname.includes('\0')) return reply.code(400).send();
        if (pathname === '/api' || pathname.startsWith('/api/')) {
          return notFoundHandler(request, reply);
        }
        if (pathname === '/agent' || pathname.startsWith('/agent/')) {
          if (!opts.agentDir) return notFoundHandler(request, reply);
          const rel = `/${pathname.slice('/agent/'.length)}`;
          const result = sendFile(
            opts.agentDir,
            rel,
            request,
            reply,
            'no-cache',
            pathname === '/agent/latest' ? 'text/plain; charset=utf-8' : undefined,
          );
          return result === false ? reply.code(404).send() : result;
        }
        if (!opts.webDir) return notFoundHandler(request, reply);
        if (pathname.startsWith('/assets/')) {
          const result = sendFile(
            resolve(opts.webDir, 'assets'),
            pathname.slice('/assets'.length),
            request,
            reply,
            'public, max-age=31536000, immutable',
          );
          return result === false ? reply.code(404).send() : result;
        }
        const requested = pathname === '/' ? '/index.html' : pathname;
        const result = sendFile(opts.webDir, requested, request, reply, 'no-cache');
        return result === false
          ? sendFile(opts.webDir, '/index.html', request, reply, 'no-cache')
          : result;
      },
    });
  };
}
