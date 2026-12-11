// What each database role cannot do. These hold even if the application code is wrong.
import { afterAll, describe, expect, it } from 'vitest';
import { createPool } from '../../src/db/pool.ts';
import { APP_URL, MCP_URL } from './env.ts';

const app = createPool(APP_URL, 2);
const mcp = createPool(MCP_URL, 2);
afterAll(async () => {
  await app.end();
  await mcp.end();
});

const denied = { code: '42501' };

const propose = async (key: string) =>
  (
    await mcp.query(
      `INSERT INTO pending_actions (action_type, args, requester, trace_id, idempotency_key, expires_at)
       VALUES ('create_ticket', '{}', 'U_X', 'tr_perm', $1, now() + interval '5 minutes') RETURNING id, state`,
      [key],
    )
  ).rows[0];

describe('audit_log is append-only for the application role', () => {
  it('can read and insert', async () => {
    await app.query(`INSERT INTO audit_log (actor, action_id, event) VALUES ('U_X', 'act_none', 'denied')`);
    expect((await app.query('SELECT count(*) FROM audit_log')).rowCount).toBe(1);
  });

  it.each(['UPDATE audit_log SET actor = $$x$$', 'DELETE FROM audit_log', 'TRUNCATE audit_log'])(
    'refuses %s',
    async (sql) => {
      await expect(app.query(sql)).rejects.toMatchObject(denied);
    },
  );
});

describe('the MCP role can only propose', () => {
  it('creates pending actions and nothing else', async () => {
    expect((await propose('perm-1')).state).toBe('pending');
  });

  it.each([
    [
      'insert an already-approved action',
      `INSERT INTO pending_actions (action_type, args, requester, trace_id, idempotency_key, expires_at, state)
       VALUES ('create_ticket', '{}', 'U_X', 't', 'perm-2', now(), 'approved')`,
    ],
    ['approve an action', `UPDATE pending_actions SET state = 'approved'`],
    ['delete an action', 'DELETE FROM pending_actions'],
    ['record a deploy', `INSERT INTO deploys VALUES ('dep-x', 'search-api', 'v1', 'code', now(), 'x', 'x')`],
    [
      'create a ticket',
      `INSERT INTO tickets (service, title, description, severity, created_by, action_id) VALUES ('search-api','t','d','sev4','x','a')`,
    ],
    ['add itself to the roster', `INSERT INTO oncall_roster (slack_user_id) VALUES ('U_EVIL')`],
    ['write the audit log', `INSERT INTO audit_log (actor, action_id, event) VALUES ('x', 'y', 'executed')`],
  ])('cannot %s', async (_what, sql) => {
    await expect(mcp.query(sql)).rejects.toMatchObject(denied);
  });

  it('cannot give an action a long life', async () => {
    await expect(
      mcp.query(
        `INSERT INTO pending_actions (action_type, args, requester, trace_id, idempotency_key, expires_at)
         VALUES ('create_ticket', '{}', 'U_X', 't', 'perm-3', now() + interval '2 days')`,
      ),
    ).rejects.toMatchObject({ constraint: 'expiry_is_short' });
  });
});

describe('the state machine is enforced by the database', () => {
  it('refuses to skip approval, even for the application role', async () => {
    const { id } = await propose('perm-4');
    await expect(
      app.query(`UPDATE pending_actions SET state = 'executed' WHERE id = $1`, [id]),
    ).rejects.toThrow(/illegal pending action transition/);
  });
});
