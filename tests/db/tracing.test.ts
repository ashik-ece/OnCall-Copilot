// What gets recorded for a request, with a scripted model and the real MCP server and database.
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createAssistant, newTraceId } from '../../src/agent/assistant.ts';
import { connectToolHost, type ToolHost } from '../../src/agent/tool-host.ts';
import { createPool } from '../../src/db/pool.ts';
import { createToolServer } from '../../src/mcp/server.ts';
import { loadPrices } from '../../src/providers/pricing.ts';
import { createScriptedProvider, type Script, type ScriptedReply } from '../../src/providers/scripted.ts';
import { createLogger } from '../../src/shared/log.ts';
import { createTracer, MAX_RESULT_CHARS } from '../../src/tracing/tracer.ts';
import { getTrace, listTraces } from '../../src/web/api/queries.ts';
import { ADMIN_URL, APP_URL, MCP_URL } from './env.ts';

const admin = createPool(ADMIN_URL, 2);
const app = createPool(APP_URL, 5);
const mcp = createPool(MCP_URL, 4);
const log = createLogger('test', 'error', () => {});
const hosts: ToolHost[] = [];

beforeEach(() => admin.query('DELETE FROM traces'));
afterAll(async () => {
  await admin.query('DELETE FROM traces');
  await Promise.all(hosts.map((host) => host.close()));
  await Promise.all([admin.end(), app.end(), mcp.end()]);
});

const lookup: ScriptedReply = { toolCalls: [{ name: 'get_incident', input: { incident_id: 'INC-101' } }] };
const submit = (answer: string): ScriptedReply => ({
  toolCalls: [
    {
      name: 'submit_answer',
      input: { answer, citations: [{ call_id: 'c1', item_id: 'INC-101' }], insufficient_evidence: false },
    },
  ],
});
const sequence =
  (...replies: ScriptedReply[]): Script =>
  (_request, step) =>
    replies[Math.min(step, replies.length - 1)];

async function ask(script: Script, options: { faults?: string; question?: string; tracer?: boolean } = {}) {
  const server = createToolServer({ db: mcp, faults: options.faults });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const tools = await connectToolHost(clientSide);
  hosts.push(tools);
  const assistant = createAssistant({
    provider: createScriptedProvider(script, 'claude-opus-5-5'),
    tools,
    prompt: { text: 'test', hash: 'abc123' },
    prices: loadPrices(),
    now: '2026-11-20T12:00:00Z',
    tracer: createTracer(app, log),
  });
  const traceId = newTraceId();
  const result = await assistant.ask({
    question: options.question ?? 'what happened in INC-101?',
    requester: 'U_TESTER',
    traceId,
    source: 'slack',
    channel: 'C1',
    threadTs: '1.0',
    firstStatusMs: 120,
  });
  return { traceId, result };
}

describe('trace writer', () => {
  it('records one span per model call, tool call and verification', async () => {
    const { traceId } = await ask(sequence(lookup, submit('INC-101 was resolved.')));
    const found = (await getTrace(app, traceId))!;

    expect(found.trace).toMatchObject({
      status: 'answered',
      source: 'slack',
      user_id: 'U_TESTER',
      channel: 'C1',
      question: 'what happened in INC-101?',
      model: 'claude-opus-5-5',
      prompt_hash: 'abc123',
      first_status_ms: 120,
      steps: 2,
      answer: 'INC-101 was resolved.',
    });
    expect(found.trace.cost_usd).toBeGreaterThan(0);
    expect(found.trace.verdict).toMatchObject({ ok: true, repaired: false });
    expect(found.trace.citations).toEqual([expect.objectContaining({ item_id: 'INC-101' })]);
    expect(found.spans.map((span) => [span.seq, span.type, span.name])).toEqual([
      [1, 'model', 'claude-opus-5-5'],
      [2, 'tool', 'get_incident'],
      [3, 'model', 'claude-opus-5-5'],
      [4, 'verify', 'verify_answer'],
    ]);
    expect(found.spans[1]).toMatchObject({
      args: { incident_id: 'INC-101' },
      error_code: null,
      is_retry: false,
    });
    expect(found.spans[1].result_size).toBe(found.spans[1].result.length);
  });

  it('stores both verdicts in full when the first answer passed', async () => {
    const { traceId } = await ask(sequence(lookup, submit('INC-101 was resolved.')));
    const { verdict } = (await getTrace(app, traceId))!.trace;
    expect(verdict.firstVerdict.citations).toEqual(verdict.citations);
  });

  it('counts latency from when the bot received the message', async () => {
    const { traceId } = await ask(sequence(lookup, submit('ok')));
    // The test says the status line was posted 120 ms after the mention arrived.
    expect((await getTrace(app, traceId))!.trace.duration_ms).toBeGreaterThanOrEqual(120);
  });

  it('keeps a step whose text would break naive redaction of JSON', async () => {
    const recording = await createTracer(app, log).start({
      id: 'tr_odd',
      source: 'cli',
      userId: 'cli',
      question: 'q',
      model: 'stub',
      promptHash: 'h',
    });
    const args = {
      url: 'see postgres://db.internal:5432/oncall',
      to: 'bob@example.com',
      typed: 'a literal \\u0000 and a real \u0000',
    };
    await recording.span({ type: 'tool', name: 't', args, startedAt: new Date(), latencyMs: 1 });
    const [span] = (await getTrace(app, 'tr_odd'))!.spans;
    expect(span.args).toEqual({ ...args, typed: 'a literal \\u0000 and a real ' });
  });

  it('makes a slow tool stand out and findable', async () => {
    const quick = await ask(sequence(lookup, submit('ok')));
    const slow = await ask(sequence(lookup, submit('ok')), { faults: 'get_incident:delay:400' });
    const listed = await listTraces(app, { slow: true, limit: 10 }, 300);
    expect(listed.map((row) => row.id)).toEqual([slow.traceId]);
    expect((await getTrace(app, slow.traceId))!.spans[1].latency_ms).toBeGreaterThanOrEqual(400);
    expect((await getTrace(app, quick.traceId))!.spans[1].latency_ms).toBeLessThan(400);
  });

  it('flags a failed tool and puts the request under the failed filter', async () => {
    await ask(sequence(lookup, submit('ok')));
    const broken = await ask(sequence(lookup, submit('ok')), { faults: 'get_incident:fail' });
    const listed = await listTraces(app, { failed: true, limit: 10 }, 60_000);
    expect(listed.map((row) => row.id)).toEqual([broken.traceId]);
    expect((await getTrace(app, broken.traceId))!.spans[1]).toMatchObject({ error_code: 'internal' });
  });

  it('stores no token, wherever it came from', async () => {
    // Built at run time so the repository scan does not see token-shaped strings.
    const secrets = [`xox${'b'}-1111111111-abcdefghijkl`, `sk-${'ant'}-api03-abcdefghijklmnop`];
    const leaked = secrets.join(' ');
    await ask(
      sequence({ toolCalls: [{ name: 'search_runbooks', input: { query: leaked } }] }, submit(leaked), {
        text: leaked,
      }),
      { question: `is ${leaked} still valid?` },
    );
    const { rows } = await app.query<{ everything: string }>(
      `SELECT coalesce(string_agg(to_jsonb(t)::text, ''), '') AS everything FROM
         (SELECT to_jsonb(traces) AS row FROM traces UNION ALL SELECT to_jsonb(spans) FROM spans) t`,
    );
    expect(rows[0].everything).toContain('redacted');
    for (const secret of secrets) expect(rows[0].everything).not.toContain(secret);
  });

  it('cuts a large payload and records its original size', async () => {
    const recording = await createTracer(app, log).start({
      id: 'tr_big',
      source: 'cli',
      userId: 'cli',
      question: 'q',
      model: 'stub',
      promptHash: 'h',
    });
    await recording.span({
      type: 'tool',
      name: 'get_metric',
      args: { blob: 'a'.repeat(10_000) },
      result: { blob: 'b'.repeat(20_000) },
      startedAt: new Date(),
      latencyMs: 1,
    });
    const [span] = (await getTrace(app, 'tr_big'))!.spans;
    expect(span.result).toHaveLength(MAX_RESULT_CHARS);
    expect(span.result_size).toBeGreaterThan(20_000);
    expect(span.args).toMatchObject({ truncated: true, size: expect.any(Number) });
  });

  it('never fails a request because recording failed', async () => {
    const closed = createPool(APP_URL, 1);
    await closed.end();
    const recording = await createTracer(closed, log).start({
      id: 'tr_x',
      source: 'cli',
      userId: 'cli',
      question: 'q',
      model: 'stub',
      promptHash: 'h',
    });
    await expect(recording.fail(new Error('boom'))).resolves.toBeUndefined();
  });

  it('is closed to the MCP role', async () => {
    for (const table of ['traces', 'spans', 'thread_turns']) {
      await expect(mcp.query(`SELECT * FROM ${table}`)).rejects.toThrow(/permission denied/);
    }
  });
});
