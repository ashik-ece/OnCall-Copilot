// The read API against hand-written traces, so the aggregates have known answers.
import { createServer, request, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '../../src/db/pool.ts';
import { createLogger } from '../../src/shared/log.ts';
import { createApiHandler, type ApiOptions } from '../../src/web/api/server.ts';
import { ADMIN_URL, APP_URL } from './env.ts';

const admin = createPool(ADMIN_URL, 2);
const readOnly = createPool(APP_URL, 4, { readOnly: true });
const servers: ReturnType<typeof createServer>[] = [];

async function start(options: Partial<ApiOptions> = {}) {
  const handle = createApiHandler({
    db: readOnly,
    slowMs: 3_000,
    log: createLogger('test', 'error', () => {}),
    ...options,
  });
  const server = createServer((req, res) => void handle(req, res));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  // node:http, because fetch will not let a test choose the Host header.
  type Reply = { status: number; body: any; headers: IncomingHttpHeaders }; // eslint-disable-line @typescript-eslint/no-explicit-any
  return (path: string, { method = 'GET', headers = {} as IncomingHttpHeaders } = {}) =>
    new Promise<Reply>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
        let text = '';
        res.on('data', (chunk) => (text += chunk));
        res.on('end', () =>
          resolve({ status: res.statusCode!, body: JSON.parse(text), headers: res.headers }),
        );
      });
      req.on('error', reject);
      req.end();
    });
}

let get: Awaited<ReturnType<typeof start>>;

beforeAll(async () => {
  // Durations 1s..5s; costs 0.01..0.05; one unverified, one with a failed tool call, one retry.
  await admin.query(`DELETE FROM traces`);
  await admin.query(
    `INSERT INTO traces (id, source, user_id, question, status, started_at, duration_ms, first_status_ms, cost_usd,
                         model, prompt_hash, steps, verdict)
     SELECT 'tr_' || n, 'slack', 'U1', 'question ' || n, CASE n WHEN 2 THEN 'unverified' ELSE 'answered' END,
            timestamptz '2026-11-20T12:00:00Z' + make_interval(mins => n), n * 1000, n * 100, n / 100.0, 'm', 'h', 2,
            jsonb_build_object('ok', n <> 2, 'repaired', n = 2)
     FROM generate_series(1, 5) n`,
  );
  await admin.query(
    `INSERT INTO spans (trace_id, seq, type, name, latency_ms, error_code, is_retry, started_at)
     VALUES ('tr_1', 1, 'model', 'm', 10, NULL, false, now()),
            ('tr_1', 2, 'tool', 'get_metric', 10, NULL, false, now()),
            ('tr_3', 1, 'tool', 'get_metric', 10, 'timeout', false, now()),
            ('tr_3', 2, 'tool', 'get_metric', 10, NULL, true, now()),
            ('tr_4', 1, 'tool', 'list_deploys', 10, NULL, false, now()),
            ('tr_4', 2, 'verify', 'verify_answer', 1, 'verification_failed', false, now())`,
  );
  // A slow, failed evaluation run, which must not show up in any list or total below.
  await admin.query(
    `INSERT INTO traces (id, source, user_id, question, status, duration_ms, cost_usd, model, prompt_hash, steps)
     VALUES ('tr_eval_1', 'eval', 'U_EVAL', 'eval question', 'error', 90000, 9, 'm', 'h', 1)`,
  );
  await admin.query(
    `INSERT INTO spans (trace_id, seq, type, name, latency_ms, error_code, is_retry, started_at)
     VALUES ('tr_eval_1', 1, 'tool', 'get_metric', 10, 'timeout', true, now())`,
  );
  get = await start();
});

afterAll(async () => {
  for (const server of servers) server.close();
  await admin.query('DELETE FROM traces');
  await Promise.all([admin.end(), readOnly.end()]);
});

const ids = (body: { traces: { id: string }[] }) => body.traces.map((trace) => trace.id);

describe('traces API', () => {
  it('lists newest first and filters by failed, slow and status', async () => {
    expect(ids((await get('/api/traces')).body)).toEqual(['tr_5', 'tr_4', 'tr_3', 'tr_2', 'tr_1']);
    // tr_4's verification failed once but the request succeeded, so it is not a failure.
    expect(ids((await get('/api/traces?filter=failed')).body)).toEqual(['tr_3', 'tr_2']);
    expect(ids((await get('/api/traces?filter=slow')).body)).toEqual(['tr_5', 'tr_4', 'tr_3']);
    expect(ids((await get('/api/traces?status=unverified')).body)).toEqual(['tr_2']);
    expect(ids((await get('/api/traces?limit=1')).body)).toEqual(['tr_5']);
  });

  it('returns one trace with its spans in order', async () => {
    const { body } = await get('/api/traces/tr_3');
    expect(body.trace.question).toBe('question 3');
    expect(body.spans.map((span: { seq: number }) => span.seq)).toEqual([1, 2]);
  });

  it('still opens an evaluation trace by ID', async () => {
    expect((await get('/api/traces/tr_eval_1')).body.trace.source).toBe('eval');
  });

  it('computes the aggregates', async () => {
    const { body } = await get('/api/stats');
    expect(body).toMatchObject({ requests: 5, median_ms: 3000, p95_ms: 4800, median_first_status_ms: 300 });
    expect(body.avg_cost_usd).toBeCloseTo(0.03);
    expect(body.total_cost_usd).toBeCloseTo(0.15);
    expect(body.tool_calls).toBe(4);
    expect(body.tool_error_rate).toBeCloseTo(1 / 4);
    expect(body.retry_rate).toBeCloseTo(1 / 5);
  });

  it('answers 404 for unknown traces and paths, including attempts to escape', async () => {
    for (const path of ['/api/traces/tr_nope', "/api/traces/tr_1'--", '/api/secrets', '/../../.env']) {
      expect((await get(path)).status).toBe(404);
    }
  });

  it('is read-only twice over: no write methods, and a read-only database session', async () => {
    expect((await get('/api/traces', { method: 'POST' })).status).toBe(405);
    expect((await get('/api/traces', { method: 'DELETE' })).status).toBe(405);
    await expect(readOnly.query(`UPDATE traces SET question = 'x'`)).rejects.toThrow(/read-only/);
  });

  it('refuses a request addressed to another host name', async () => {
    expect((await get('/api/traces', { headers: { host: 'evil.example' } })).status).toBe(403);
    expect((await get('/api/traces', { headers: { host: 'localhost:8788' } })).status).toBe(200);
  });

  it('requires the token when one is configured', async () => {
    const guarded = await start({ token: 'a-long-enough-test-token' });
    expect((await guarded('/api/traces')).status).toBe(401);
    expect((await guarded('/api/traces', { headers: { authorization: 'Bearer wrong' } })).status).toBe(401);
    const ok = await guarded('/api/traces', {
      headers: { authorization: 'Bearer a-long-enough-test-token' },
    });
    expect(ok.status).toBe(200);
    expect(ok.headers['cache-control']).toBe('no-store');
    expect(ok.headers['access-control-allow-origin']).toBeUndefined();
  });
});
