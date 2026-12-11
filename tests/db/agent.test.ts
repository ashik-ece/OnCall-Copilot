// Five hand-written questions through the real loop, MCP server, database and verifier.
// The "model" is scripted, so this proves the answers are reachable and checkable, not that a model finds them.
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runAgent } from '../../src/agent/loop.ts';
import { connectToolHost, type ToolHost } from '../../src/agent/tool-host.ts';
import { createPool } from '../../src/db/pool.ts';
import { createToolServer } from '../../src/mcp/server.ts';
import { createScriptedProvider } from '../../src/providers/scripted.ts';
import { MCP_URL } from './env.ts';

const db = createPool(MCP_URL, 4);
let tools: ToolHost;
beforeAll(async () => {
  const server = createToolServer({ db });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  tools = await connectToolHost(clientSide);
});
afterAll(async () => {
  await tools.close();
  await db.end();
});

type Case = {
  question: string;
  calls: [name: string, input: Record<string, unknown>][];
  answer: string;
  cite: [call: string, item: string][];
};

const window = { from: '2026-11-17T13:00:00Z', to: '2026-11-17T16:00:00Z' };
const METRIC_101 = 'metric:checkout-api:error_rate:20261117T1300Z-20261117T1600Z';

const cases: Case[] = [
  {
    question: 'What caused the checkout errors on 17 November?',
    calls: [
      ['get_metric', { service: 'checkout-api', metric: 'error_rate', ...window }],
      ['list_deploys', { service: 'checkout-api', ...window }],
    ],
    answer: 'The error rate peaked at 9.4% at 14:25, after v2.41.0 was deployed at 14:05 (dep-1007).',
    cite: [
      ['c1', METRIC_101],
      ['c2', 'dep-1007'],
    ],
  },
  {
    question: 'What happened in INC-102?',
    calls: [['get_incident', { incident_id: 'INC-102' }]],
    answer:
      'Payment requests slowed down and some failed. Logs showed a timeout acquiring a database pool connection at 09:40.',
    cite: [['c1', 'INC-102']],
  },
  {
    question: 'How do I fix connection pool exhaustion?',
    calls: [['search_runbooks', { query: 'connection pool exhaustion mitigation', service: 'payments-api' }]],
    answer: 'Raise the pool maximum from 50 to 80 connections and shed non-essential traffic.',
    cite: [['c1', 'rb-db-pool#mitigation']],
  },
  {
    question: 'Did the search latency come with errors on 19 November?',
    calls: [
      [
        'get_metric',
        {
          service: 'search-api',
          metric: 'latency_p95_ms',
          from: '2026-11-19T08:00:00Z',
          to: '2026-11-19T12:00:00Z',
        },
      ],
      ['list_deploys', { service: 'search-api', from: '2026-11-19T08:00:00Z', to: '2026-11-19T12:00:00Z' }],
    ],
    answer:
      'p95 latency peaked at 980 ms at 09:15, after the query cache TTL was lowered from 300s to 5s at 08:30.',
    cite: [
      ['c1', 'metric:search-api:latency_p95_ms:20261119T0800Z-20261119T1200Z'],
      ['c2', 'dep-1010'],
    ],
  },
  {
    question: 'Roll back checkout-api to v2.40.3.',
    calls: [
      [
        'request_rollback',
        { service: 'checkout-api', target_version: 'v2.40.3', reason: 'requested by on-call' },
      ],
    ],
    answer: 'The rollback of checkout-api to v2.40.3 is waiting for approval in Slack.',
    cite: [['c1', '*']],
  },
];

describe('five hand-written questions', () => {
  it.each(cases)('$question', async ({ question, calls, answer, cite }) => {
    const provider = createScriptedProvider((request, step) => {
      if (step === 0) return { toolCalls: calls.map(([name, input]) => ({ name, input })) };
      const last = request.messages.at(-1)!;
      const pending = last.role === 'tool' ? /act_[0-9a-f]+/.exec(last.results[0].content)?.[0] : undefined;
      const citations = cite.map(([call_id, item]) => ({ call_id, item_id: item === '*' ? pending! : item }));
      return {
        toolCalls: [{ name: 'submit_answer', input: { answer, citations, insufficient_evidence: false } }],
      };
    });
    const result = await runAgent(
      { provider, tools, systemPrompt: 'test', prices: {} },
      { question, requester: 'U_TESTER', traceId: `tr_${question.length}`, now: '2026-11-20T12:00:00Z' },
    );
    expect(result.verdict?.failures).toEqual([]);
    expect(result.status).toBe('answered');
  });
});
