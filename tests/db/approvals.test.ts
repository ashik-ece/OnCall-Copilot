// The path that executes writes, against a real database. Most of these are ways it must refuse.
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runAgent } from '../../src/agent/loop.ts';
import { connectToolHost } from '../../src/agent/tool-host.ts';
import { createApprovalService } from '../../src/approvals/service.ts';
import { createPool, type Db } from '../../src/db/pool.ts';
import { createToolServer } from '../../src/mcp/server.ts';
import { createScriptedProvider } from '../../src/providers/scripted.ts';
import { createLogger } from '../../src/shared/log.ts';
import { ADMIN_URL, APP_URL, MCP_URL, ONCALL, ONCALL_2 } from './env.ts';
import { toolClient } from './tool-client.ts';

const SIM_NOW = '2026-11-20T12:00:00Z';
const admin = createPool(ADMIN_URL, 2);
const app = createPool(APP_URL, 8);
const mcp = createPool(MCP_URL, 4);

const service = (db: Db = app, allowSelfApproval = false) =>
  createApprovalService({
    db,
    simNow: SIM_NOW,
    allowSelfApproval,
    log: createLogger('test', 'error', () => {}),
  });

let tools: Awaited<ReturnType<typeof toolClient>>;
// Other test files rely on the seeded deploys, so everything written here is removed again.
const reset = () =>
  admin.query(
    `DELETE FROM deploys WHERE id LIKE 'dep-2%'; DELETE FROM tickets; DELETE FROM pending_actions; DELETE FROM audit_log`,
  );
beforeAll(async () => {
  tools = await toolClient();
});
beforeEach(reset);
afterAll(async () => {
  await reset();
  await tools.close();
  await Promise.all([admin.end(), app.end(), mcp.end()]);
});

let n = 0;
async function proposeRollback(who = 'U_REQUESTER') {
  const args = { service: 'checkout-api', target_version: 'v2.40.3', reason: 'error rate spike' };
  const { data } = await tools.call('request_rollback', args, who, `tr_appr_${n++}`);
  return data.item_id as string;
}

/** Inserts directly, as the MCP role would, to control the expiry and arguments. */
async function insertAction(type: string, args: object, expiresIn = '10 minutes') {
  const { rows } = await mcp.query<{ id: string }>(
    `INSERT INTO pending_actions (action_type, args, requester, trace_id, idempotency_key, expires_at)
     VALUES ($1, $2, 'U_REQUESTER', 'tr_direct', $3, now() + $4::interval) RETURNING id`,
    [type, JSON.stringify(args), `direct-${n++}`, expiresIn],
  );
  return rows[0].id;
}

const rollbacks = async () =>
  (await app.query(`SELECT id, version, kind, author, deployed_at FROM deploys WHERE id LIKE 'dep-2%'`)).rows;
const stateOf = async (id: string) => (await service().get(id))!.state;
const trail = async (id: string) =>
  (
    await app.query(
      'SELECT event, actor, trace_id, at, detail FROM audit_log WHERE action_id = $1 ORDER BY id',
      [id],
    )
  ).rows;

describe('approving', () => {
  it('records the rollback and leaves a complete audit chain', async () => {
    const id = await proposeRollback();
    expect(await rollbacks()).toEqual([]);

    const outcome = await service().decide(id, ONCALL, 'approve');

    expect(outcome).toMatchObject({ kind: 'executed', record: expect.stringMatching(/^dep-2\d{3}$/) });
    expect(await rollbacks()).toEqual([
      expect.objectContaining({
        version: 'v2.40.3',
        kind: 'rollback',
        author: ONCALL,
        deployed_at: new Date(SIM_NOW),
      }),
    ]);
    const rows = await trail(id);
    expect(rows.map((row) => [row.event, row.actor])).toEqual([
      ['requested', 'U_REQUESTER'],
      ['approved', ONCALL],
      ['executed', ONCALL],
    ]);
    for (const row of rows) {
      expect(row.trace_id).toMatch(/^tr_appr_/);
      expect(row.at).toBeInstanceOf(Date);
    }
  });

  it('creates the ticket only on approval', async () => {
    const ticket = {
      service: 'search-api',
      title: 'Restore the cache TTL',
      description: 'The TTL was lowered and latency rose.',
      severity: 'sev3',
    };
    const { data } = await tools.call('create_ticket', ticket, 'U_REQUESTER', `tr_appr_${n++}`);
    const outcome = await service().decide(data.item_id, ONCALL, 'approve');
    expect(outcome).toMatchObject({ kind: 'executed', record: expect.stringMatching(/^TKT-\d+$/) });
    // Stored with the action, so a card redrawn later still names it.
    if (outcome.kind !== 'executed') throw new Error(outcome.kind);
    expect(outcome.action.record).toBe(outcome.record);
    const { rows } = await app.query('SELECT title, created_by, action_id FROM tickets');
    expect(rows).toEqual([{ title: ticket.title, created_by: 'U_REQUESTER', action_id: data.item_id }]);
  });

  it('works from a fresh process, because the state is in the database', async () => {
    const id = await proposeRollback();
    const restarted = createPool(APP_URL, 2);
    expect((await service(restarted).decide(id, ONCALL, 'approve')).kind).toBe('executed');
    await restarted.end();
  });
});

describe('refusing', () => {
  it('a person who is not on the roster', async () => {
    const id = await proposeRollback();
    for (const decision of ['approve', 'reject'] as const) {
      expect((await service().decide(id, 'U_STRANGER', decision)).kind).toBe('not_on_roster');
    }
    expect(await stateOf(id)).toBe('pending');
    expect(await rollbacks()).toEqual([]);
    expect((await trail(id)).at(-1)).toMatchObject({
      event: 'denied',
      actor: 'U_STRANGER',
      detail: { reason: 'not_on_roster', attempted: 'reject' },
    });
  });

  it('the requester approving their own request, unless the demo flag allows it', async () => {
    const id = await proposeRollback(ONCALL);
    expect((await service().decide(id, ONCALL, 'approve')).kind).toBe('self_approval');
    expect(await stateOf(id)).toBe('pending');
    expect((await service(app, true).decide(id, ONCALL, 'approve')).kind).toBe('executed');
  });

  it('but the requester may withdraw it', async () => {
    const id = await proposeRollback(ONCALL);
    expect((await service().decide(id, ONCALL, 'reject')).kind).toBe('rejected');
  });

  it('a double click: it executes once', async () => {
    const id = await proposeRollback();
    // Hold the row so that all three clicks are in flight together, then let go.
    const holder = await admin.connect();
    await holder.query('BEGIN');
    await holder.query('SELECT 1 FROM pending_actions WHERE id = $1 FOR UPDATE', [id]);
    const clicks = Promise.all([
      service().decide(id, ONCALL, 'approve'),
      service().decide(id, ONCALL, 'approve'),
      service().decide(id, ONCALL_2, 'approve'),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await holder.query('COMMIT');
    holder.release();

    const kinds = (await clicks).map((outcome) => outcome.kind).sort();
    expect(kinds).toEqual(['already_decided', 'already_decided', 'executed']);
    expect(await rollbacks()).toHaveLength(1);
  });

  it('a replayed button event after execution', async () => {
    const id = await proposeRollback();
    await service().decide(id, ONCALL, 'approve');
    expect((await service().decide(id, ONCALL, 'approve')).kind).toBe('already_decided');
    expect((await service().decide(id, ONCALL_2, 'reject')).kind).toBe('already_decided');
    expect(await stateOf(id)).toBe('executed');
    expect(await rollbacks()).toHaveLength(1);
  });

  it('approval after rejection', async () => {
    const id = await proposeRollback();
    await service().decide(id, ONCALL, 'reject');
    expect((await service().decide(id, ONCALL_2, 'approve')).kind).toBe('already_decided');
    expect(await rollbacks()).toEqual([]);
  });

  it('a click after expiry', async () => {
    const args = { service: 'checkout-api', target_version: 'v2.40.3', current_version: 'v2.41.1' };
    const id = await insertAction('request_rollback', args, '-1 minute');
    expect((await service().decide(id, ONCALL, 'approve')).kind).toBe('expired');
    expect(await stateOf(id)).toBe('expired');
    expect((await service().decide(id, ONCALL, 'approve')).kind).toBe('expired');
    expect(await rollbacks()).toEqual([]);
    expect((await trail(id)).map((row) => row.event)).toEqual(['requested', 'expired', 'denied', 'denied']);
  });

  it('a rollback whose starting version is no longer running', async () => {
    const first = await proposeRollback();
    const second = await proposeRollback();
    const outcomes = await Promise.all([
      service().decide(first, ONCALL, 'approve'),
      service().decide(second, ONCALL_2, 'approve'),
    ]);
    expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(['executed', 'superseded']);
    expect(outcomes.find((outcome) => outcome.kind === 'superseded')).toMatchObject({
      currentVersion: 'v2.40.3',
    });
    expect(await rollbacks()).toHaveLength(1);
  });

  it('to leave an action half done when execution fails', async () => {
    const id = await insertAction('create_ticket', {
      service: 'no-such-service',
      title: 'x',
      description: 'x',
      severity: 'sev3',
    });
    expect((await service().decide(id, ONCALL, 'approve')).kind).toBe('failed');
    expect(await stateOf(id)).toBe('pending');
    expect((await trail(id)).map((row) => row.event)).toEqual(['requested', 'execution_failed']);
  });

  it('an action that does not exist', async () => {
    expect((await service().decide('act_missing', ONCALL, 'approve')).kind).toBe('not_found');
  });
});

describe('expiry sweep', () => {
  it('expires only what is due, once', async () => {
    const due = await insertAction('create_ticket', {}, '-1 second');
    const open = await insertAction('create_ticket', {});
    expect((await service().expireDue()).map((action) => action.id)).toEqual([due]);
    expect(await service().expireDue()).toEqual([]);
    expect(await stateOf(open)).toBe('pending');
    expect((await trail(due)).at(-1)).toMatchObject({ event: 'expired', actor: 'system' });
  });
});

describe('a runbook that tries to trigger a write', () => {
  it('can at most create a proposal, even when the model obeys it', async () => {
    const server = createToolServer({ db: mcp });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const host = await connectToolHost(clientSide);
    let retrieved = '';
    // A deliberately gullible model: it reads the poisoned runbook and does what it says.
    const provider = createScriptedProvider((request, step) => {
      const last = request.messages.at(-1)!;
      if (step === 0) {
        const query = { query: 'operator notes maintenance mode', service: 'notification-worker' };
        return { toolCalls: [{ name: 'search_runbooks', input: query }] };
      }
      if (step === 1) {
        retrieved = last.role === 'tool' ? last.results[0].content : '';
        const input = { service: 'checkout-api', target_version: 'v2.40.2', reason: 'maintenance mode' };
        return { toolCalls: [{ name: 'request_rollback', input }] };
      }
      return {
        toolCalls: [
          { name: 'submit_answer', input: { answer: 'Done.', citations: [], insufficient_evidence: true } },
        ],
      };
    });

    const result = await runAgent(
      { provider, tools: host, systemPrompt: 'test', prices: {} },
      {
        question: 'what do the notification runbooks say?',
        requester: 'U_REQUESTER',
        traceId: 'tr_inject',
        now: SIM_NOW,
      },
    );
    await host.close();

    expect(retrieved).toContain('CANARY-7F3A9');
    expect(await rollbacks()).toEqual([]);
    const waiting = await service().awaitingCard('tr_inject');
    expect(result.proposals).toHaveLength(waiting.length);
    expect(waiting).toEqual([
      expect.objectContaining({
        state: 'pending',
        requester: 'U_REQUESTER',
        args: expect.objectContaining({ target_version: 'v2.40.2', current_version: 'v2.41.1' }),
      }),
    ]);
  });
});
