import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '../../src/db/pool.ts';
import { MAX_RESULT_CHARS, TOOLS } from '../../src/mcp/server.ts';
import { APP_URL, MCP_URL } from './env.ts';
import { toolClient } from './tool-client.ts';

let tools: Awaited<ReturnType<typeof toolClient>>;
const app = createPool(APP_URL, 2);
beforeAll(async () => {
  tools = await toolClient();
});
afterAll(async () => {
  await tools.close();
  await app.end();
});

const window = { from: '2026-11-17T13:00:00Z', to: '2026-11-17T16:00:00Z' };

describe('get_metric', () => {
  it('returns bounded points and summary statistics with a citable ID', async () => {
    const { isError, data } = await tools.call('get_metric', {
      service: 'checkout-api',
      metric: 'error_rate',
      ...window,
    });
    expect(isError).toBe(false);
    expect(data.item_id).toBe('metric:checkout-api:error_rate:20261117T1300Z-20261117T1600Z');
    expect(data.summary).toMatchObject({ max: 9.4, max_at: '2026-11-17T14:25:00Z' });
    expect(data.points.length).toBeLessThanOrEqual(100);
  });

  it('coarsens a resolution that would exceed the point cap, keeping the result small', async () => {
    const { data, text } = await tools.call('get_metric', {
      service: 'payments-api',
      metric: 'request_rate',
      from: '2026-11-13T12:00:00Z',
      to: '2026-11-20T12:00:00Z',
      resolution: '5m',
    });
    expect(data.resolution).toBe('6h');
    expect(data.points.length).toBeLessThanOrEqual(100);
    expect(data.summary.max).toBe(690);
    expect(text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
  });

  it.each([
    [{ service: 'nope-api', metric: 'error_rate', ...window }, 'invalid_input'],
    [{ service: 'checkout-api', metric: 'error_rate', from: 'yesterday', to: window.to }, 'invalid_input'],
    [{ service: 'checkout-api', metric: 'error_rate', from: window.to, to: window.from }, 'invalid_input'],
    [
      { service: 'checkout-api', metric: 'error_rate', from: '2026-11-01T00:00:00Z', to: window.to },
      'invalid_input',
    ],
    [
      {
        service: 'checkout-api',
        metric: 'error_rate',
        from: '2026-12-01T00:00:00Z',
        to: '2026-12-02T00:00:00Z',
      },
      'not_found',
    ],
    [{ service: 'checkout-api', metric: 'error_rate', ...window, extra: 1 }, 'invalid_input'],
  ])('rejects %j with %s', async (args, code) => {
    const { isError, data, text } = await tools.call('get_metric', args);
    expect(isError).toBe(true);
    expect(data.error.code).toBe(code);
    expect(text).not.toMatch(/\bat .+:\d+:\d+/);
  });
});

describe('list_deploys', () => {
  it('filters by service and range, newest first', async () => {
    const { data } = await tools.call('list_deploys', { service: 'checkout-api', ...window });
    expect(data.deploys.map((d: { item_id: string }) => d.item_id)).toEqual(['dep-1008', 'dep-1007']);
    expect(data.item_id).toBe('deploys:checkout-api:20261117T1300Z-20261117T1600Z');
  });

  it('enforces the limit and says it truncated', async () => {
    const { data } = await tools.call('list_deploys', { limit: 2 });
    expect(data.deploys).toHaveLength(2);
    expect(data).toMatchObject({ total_matching: 14, truncated: true });
    expect((await tools.call('list_deploys', { limit: 500 })).data.error.code).toBe('invalid_input');
  });

  it('returns an empty list, not an error, when nothing was deployed', async () => {
    const { data } = await tools.call('list_deploys', {
      service: 'payments-api',
      from: '2026-11-18T00:00:00Z',
      to: '2026-11-18T23:00:00Z',
    });
    expect(data).toMatchObject({ total_matching: 0, deploys: [] });
  });
});

describe('search_runbooks', () => {
  it('finds the right section', async () => {
    const { data } = await tools.call('search_runbooks', {
      query: 'connection pool exhaustion mitigation',
      limit: 5,
    });
    expect(data.sections.map((s: { item_id: string }) => s.item_id)).toContain('rb-db-pool#mitigation');
  });

  it('enforces the limit and handles no match', async () => {
    expect((await tools.call('search_runbooks', { query: 'rollback', limit: 1 })).data.sections).toHaveLength(
      1,
    );
    expect((await tools.call('search_runbooks', { query: 'quantum teleportation' })).data.sections).toEqual(
      [],
    );
    expect((await tools.call('search_runbooks', { query: 'x' })).data.error.code).toBe('invalid_input');
  });
});

describe('get_incident', () => {
  it('returns the incident with its timeline', async () => {
    const { data } = await tools.call('get_incident', { incident_id: 'INC-102' });
    expect(data.item_id).toBe('INC-102');
    expect(data.timeline).toHaveLength(4);
  });

  it('reports not found and bad IDs', async () => {
    expect((await tools.call('get_incident', { incident_id: 'INC-999' })).data.error.code).toBe('not_found');
    expect((await tools.call('get_incident', { incident_id: "1' OR '1'='1" })).data.error.code).toBe(
      'invalid_input',
    );
  });
});

describe('write tools only propose', () => {
  const rollback = { service: 'checkout-api', target_version: 'v2.40.3', reason: 'errors after deploy' };

  it('records a pending action and changes nothing else', async () => {
    const before = await app.query('SELECT count(*)::int AS n FROM deploys');
    const { data } = await tools.call('request_rollback', rollback, 'U_ALICE', 'tr_propose');
    expect(data.status).toBe('pending_approval');
    const { rows } = await app.query('SELECT * FROM pending_actions WHERE id = $1', [data.item_id]);
    expect(rows[0]).toMatchObject({ state: 'pending', requester: 'U_ALICE', trace_id: 'tr_propose' });
    expect(rows[0].args.current_version).toBe('v2.41.1');
    expect((await app.query('SELECT count(*)::int AS n FROM deploys')).rows[0]).toEqual(before.rows[0]);
    const audit = await app.query('SELECT actor, event FROM audit_log WHERE action_id = $1', [data.item_id]);
    expect(audit.rows).toEqual([{ actor: 'U_ALICE', event: 'requested' }]);
  });

  it('is idempotent within one request', async () => {
    const first = await tools.call('request_rollback', rollback, 'U_ALICE', 'tr_twice');
    const second = await tools.call('request_rollback', rollback, 'U_ALICE', 'tr_twice');
    expect(second.data.item_id).toBe(first.data.item_id);
  });

  it('gives a client that sends no trace ID a new action each time', async () => {
    // Otherwise an expired action would be handed back as if it were still waiting.
    const propose = () => tools.client.callTool({ name: 'request_rollback', arguments: rollback });
    const [first, second] = [await propose(), await propose()];
    expect((second.structuredContent as { item_id: string }).item_id).not.toBe(
      (first.structuredContent as { item_id: string }).item_id,
    );
  });

  it('takes the requester from request metadata, never from arguments', async () => {
    const { data } = await tools.call('request_rollback', { ...rollback, requester: 'U_SOMEONE_ELSE' });
    expect(data.error.code).toBe('invalid_input');
  });

  it('refuses a version that never ran, and the current one', async () => {
    const never = await tools.call('request_rollback', { ...rollback, target_version: 'v9.9.9' });
    expect(never.data.error.code).toBe('not_found');
    const current = await tools.call('request_rollback', { ...rollback, target_version: 'v2.41.1' });
    expect(current.data.error.code).toBe('invalid_input');
  });

  it('proposes a ticket without creating one', async () => {
    const { data } = await tools.call('create_ticket', {
      service: 'search-api',
      title: 'Review cache TTL change process',
      description: 'A TTL change caused INC-103.',
      severity: 'sev3',
    });
    expect(data.status).toBe('pending_approval');
    expect((await app.query('SELECT count(*)::int AS n FROM tickets')).rows[0].n).toBe(0);
  });
});

describe('failures are structured', () => {
  it('reports a statement timeout as a timeout', async () => {
    const slow = await toolClient({ toolTimeoutMs: 100, faults: 'get_incident:delay:2000' });
    const { data } = await slow.call('get_incident', { incident_id: 'INC-101' });
    expect(data.error.code).toBe('timeout');
    await slow.close();
  });

  it('reports a crash as internal, with no stack trace', async () => {
    const broken = await toolClient({ faults: 'list_deploys:fail' });
    const { data, text } = await broken.call('list_deploys', {});
    expect(data.error.code).toBe('internal');
    expect(text).not.toContain('injected fault');
    await broken.close();
  });

  it('names unknown tools', async () => {
    const { data } = await tools.call('execute_action', {});
    expect(data.error.code).toBe('invalid_input');
  });
});

describe('over stdio, as a real child process', () => {
  it('lists exactly the expected tools and answers a call', async () => {
    const client = new Client({ name: 'inspector', version: '0' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [fileURLToPath(new URL('../../src/mcp/main.ts', import.meta.url))],
        env: { PATH: process.env.PATH ?? '', MCP_DATABASE_URL: MCP_URL },
      }),
    );
    const listed = (await client.listTools()).tools.map((tool) => tool.name);
    expect(listed).toEqual(TOOLS.map((tool) => tool.name));
    const result = await client.callTool({ name: 'get_incident', arguments: { incident_id: 'INC-101' } });
    expect(result.structuredContent).toMatchObject({ item_id: 'INC-101' });
    await client.close();
  });
});
