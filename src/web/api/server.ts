// A read-only HTTP API over traces and evaluation runs, plus the static files of the page.
// Traces contain people's questions, so it listens on loopback or requires a token.
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import type { Db } from '../../db/pool.ts';
import type { Logger } from '../../shared/log.ts';
import { getRun, listRuns } from './evals.ts';
import { getStats, getTrace, listTraces } from './queries.ts';

export type ApiOptions = {
  /** Should be a read-only pool. */
  db: Db;
  slowMs: number;
  log: Logger;
  token?: string;
  staticDir?: string;
  /** Where `npm run eval` saves its runs. */
  evalsDir?: string;
};

const LOOPBACK_NAMES = ['127.0.0.1', 'localhost', '[::1]'];

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const digest = (value: string) => createHash('sha256').update(value).digest();

function hostName(header: string | undefined): string {
  try {
    return new URL(`http://${header}`).hostname;
  } catch {
    return '';
  }
}

export function createApiHandler({ db, slowMs, log, token, staticDir, evalsDir }: ApiOptions) {
  const expected = token ? digest(`Bearer ${token}`) : null;

  const send = (
    res: ServerResponse,
    status: number,
    body: unknown,
    type = 'application/json; charset=utf-8',
  ) => {
    res.writeHead(status, {
      'content-type': type,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy':
        "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
    });
    res.end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };

  async function api(url: URL, res: ServerResponse) {
    if (url.pathname === '/api/stats') return send(res, 200, await getStats(db));
    if (url.pathname === '/api/evals') {
      return send(res, 200, { runs: evalsDir ? await listRuns(evalsDir) : [] });
    }
    if (url.pathname.startsWith('/api/evals/')) {
      const run = evalsDir ? await getRun(evalsDir, url.pathname.slice('/api/evals/'.length)) : null;
      return run ? send(res, 200, run) : send(res, 404, { error: 'not found' });
    }
    if (url.pathname === '/api/traces') {
      const wanted = url.searchParams.get('filter');
      const limit = Number(url.searchParams.get('limit') ?? 100);
      const filter = {
        failed: wanted === 'failed',
        slow: wanted === 'slow',
        status: url.searchParams.get('status') ?? undefined,
        limit: Number.isInteger(limit) && limit > 0 && limit <= 500 ? limit : 100,
      };
      return send(res, 200, { traces: await listTraces(db, filter, slowMs), slow_ms: slowMs });
    }
    const id = /^\/api\/traces\/(tr_[A-Za-z0-9_]{1,64})$/.exec(url.pathname)?.[1];
    const found = id ? await getTrace(db, id) : null;
    return found ? send(res, 200, found) : send(res, 404, { error: 'not found' });
  }

  async function file(url: URL, res: ServerResponse) {
    const path = url.pathname === '/' ? 'index.html' : normalize(url.pathname.slice(1));
    const full = join(staticDir!, path);
    const type = TYPES[extname(full)];
    if (!type || !full.startsWith(join(staticDir!, sep))) return send(res, 404, { error: 'not found' });
    const body = await readFile(full).catch(() => null);
    return body ? send(res, 200, body, type) : send(res, 404, { error: 'not found' });
  }

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      // Without a token, refuse requests addressed to another name, which stops DNS rebinding.
      if (!expected && !LOOPBACK_NAMES.includes(hostName(req.headers.host))) {
        return send(res, 403, { error: 'forbidden host' });
      }
      if (req.method !== 'GET') return send(res, 405, { error: 'read-only' });
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname.startsWith('/api/')) {
        if (expected && !timingSafeEqual(expected, digest(req.headers.authorization ?? ''))) {
          return send(res, 401, { error: 'a valid token is required' });
        }
        return await api(url, res);
      }
      return staticDir ? await file(url, res) : send(res, 404, { error: 'not found' });
    } catch (error) {
      log.error('request failed', { path: req.url, error });
      return send(res, 500, { error: 'internal error' });
    }
  };
}
