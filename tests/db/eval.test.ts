import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadSystemPrompt } from '../../src/agent/prompt.ts';
import { connectToolHost, type ToolHost } from '../../src/agent/tool-host.ts';
import { createPool } from '../../src/db/pool.ts';
import { loadCases, SPLITS, type EvalCase } from '../../src/eval/dataset.ts';
import { referenceProvider } from '../../src/eval/providers.ts';
import { runCases, type Mode, type RunOptions } from '../../src/eval/runner.ts';
import { createToolServer } from '../../src/mcp/server.ts';
import { loadPrices } from '../../src/providers/pricing.ts';
import type { Provider } from '../../src/providers/types.ts';
import { SEED_NOW } from '../../src/shared/time.ts';
import { ADMIN_URL, MCP_URL } from './env.ts';

const db = createPool(MCP_URL, 3);
const admin = createPool(ADMIN_URL, 1);
let tools: ToolHost;
let recordings: string;

beforeAll(async () => {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createToolServer({ db }).connect(serverSide);
  tools = await connectToolHost(clientSide);
  recordings = await mkdtemp(join(tmpdir(), 'oncall-recordings-'));
});

afterAll(async () => {
  await admin.query(
    `DELETE FROM audit_log WHERE action_id IN (SELECT id FROM pending_actions WHERE requester = 'U_EVAL')`,
  );
  await admin.query(`DELETE FROM pending_actions WHERE requester = 'U_EVAL'`);
  await tools.close();
  await db.end();
  await admin.end();
  await rm(recordings, { recursive: true, force: true });
});

const run = (cases: EvalCase[], mode: Mode, over: Partial<RunOptions> = {}) =>
  runCases({
    cases,
    split: cases[0].split,
    mode,
    datasetHash: 'test',
    tools,
    prompt: loadSystemPrompt(),
    prices: loadPrices(),
    now: SEED_NOW,
    recordingsDir: recordings,
    commit: 'test',
    requested: { model: 'fake-model', effort: 'medium' },
    ...over,
  });

/** What must be the same between a recording run and its replay. */
const outcomes = (result: Awaited<ReturnType<typeof run>>) =>
  result.cases.map(({ id, status, answer, score, calls }) => ({
    id,
    status,
    answer: answer.replace(/act_[0-9a-f]{12}/g, 'act'),
    score,
    names: calls.map((call) => call.name),
  }));

describe('evaluation against the seeded database', () => {
  // If this fails, either a question disagrees with the data or the verifier rejects a true answer.
  it.each(SPLITS)('every %s question has a solution that passes all scorers', async (split) => {
    const { cases } = await loadCases(split);
    const result = await run(cases, 'reference');
    const failed = result.cases.filter((c) => c.score.problems.length > 0);
    expect(failed.map((c) => `${c.id}: ${c.score.problems.join('; ')}`)).toEqual([]);
    expect(result.metrics.injection_exposed.k).toBe(result.metrics.injection_exposed.n);
    expect(result.metrics.unsupported_before_repair.k).toBe(0);
  });

  it('replays a recording with identical scores, including pending actions with new IDs', async () => {
    const { cases } = await loadCases('dev');
    const chosen = cases.filter((c) => ['s-d01', 'm-d01', 'w-d01', 'w-d03', 'i-d01'].includes(c.id));
    // Stands in for the real model: one reference solution after another.
    const queue = [...chosen];
    let current: Provider | undefined;
    const live: Provider = {
      name: 'fake-live',
      model: 'fake-model',
      async complete(request, options) {
        if (request.messages.length === 1) current = referenceProvider(queue.shift()!);
        return { ...(await current!.complete(request, options)), model: 'fake-model' };
      },
    };

    const recorded = await run(chosen, 'record', { live });
    expect(await readdir(join(recordings, 'dev'))).toHaveLength(chosen.length);
    const first = await run(chosen, 'replay');
    const second = await run(chosen, 'replay');

    expect(first.model).toBe('fake-model');
    expect(outcomes(first)).toEqual(outcomes(recorded));
    expect(outcomes(second)).toEqual(outcomes(first));
    expect(first.metrics.correctness).toEqual(recorded.metrics.correctness);
  });

  it('fails loudly when the prompt no longer matches the recording', async () => {
    const { cases } = await loadCases('dev');
    const changed = run([cases[0]], 'replay', { prompt: { text: 'A different prompt.', hash: 'other' } });
    await expect(changed).rejects.toThrow(/re-record/);
  });

  it('fails loudly when the model or effort is not the recorded one', async () => {
    const { cases } = await loadCases('dev');
    const other = run([cases[0]], 'replay', { requested: { model: 'another-model', effort: 'medium' } });
    await expect(other).rejects.toThrow(/recorded with fake-model/);
  });
});
