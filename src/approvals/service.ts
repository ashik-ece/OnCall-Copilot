// The only code that executes a write. It is not an MCP tool, so the model has no way to reach it:
// a person's click arrives here, is checked, and moves one pending action forward.
import { withTransaction, type Db, type Tx } from '../db/pool.ts';
import type { Logger } from '../shared/log.ts';

export type ActionState = 'pending' | 'approved' | 'executed' | 'rejected' | 'expired';

export type PendingAction = {
  id: string;
  type: 'create_ticket' | 'request_rollback';
  args: Record<string, string>;
  requester: string;
  traceId: string;
  state: ActionState;
  expiresAt: Date;
  decidedBy: string | null;
  /** The ticket or deploy an executed action created. */
  record: string | null;
  cardChannel: string | null;
  cardTs: string | null;
};

export type Decision = 'approve' | 'reject';

export type Outcome =
  | { kind: 'executed'; action: PendingAction; record: string }
  | {
      kind: 'rejected' | 'expired' | 'already_decided' | 'not_on_roster' | 'self_approval' | 'failed';
      action: PendingAction;
    }
  | { kind: 'superseded'; action: PendingAction; currentVersion: string }
  | { kind: 'not_found' };

type Row = {
  id: string;
  action_type: PendingAction['type'];
  args: Record<string, string>;
  requester: string;
  trace_id: string;
  state: ActionState;
  expires_at: Date;
  decided_by: string | null;
  record_id: string | null;
  card_channel: string | null;
  card_ts: string | null;
};

const toAction = (row: Row): PendingAction => ({
  id: row.id,
  type: row.action_type,
  args: row.args,
  requester: row.requester,
  traceId: row.trace_id,
  state: row.state,
  expiresAt: row.expires_at,
  decidedBy: row.decided_by,
  record: row.record_id,
  cardChannel: row.card_channel,
  cardTs: row.card_ts,
});

const audit = (db: Db | Tx, actor: string, action: PendingAction, event: string, detail: object) =>
  db.query('INSERT INTO audit_log (actor, action_id, trace_id, event, detail) VALUES ($1, $2, $3, $4, $5)', [
    actor,
    action.id,
    action.traceId,
    event,
    JSON.stringify(detail),
  ]);

export function createApprovalService(deps: {
  db: Db;
  /** The synthetic world's clock: a rollback is recorded as a deploy at this time. */
  simNow: string;
  allowSelfApproval: boolean;
  log: Logger;
}) {
  const { db } = deps;

  async function load(client: Db | Tx, id: string, lock = ''): Promise<PendingAction | null> {
    const { rows } = await client.query<Row>(`SELECT * FROM pending_actions WHERE id = $1 ${lock}`, [id]);
    return rows[0] ? toAction(rows[0]) : null;
  }

  /** Compare-and-set: succeeds only from the expected state. */
  async function move(
    client: Tx,
    action: PendingAction,
    from: ActionState,
    to: ActionState,
    actor: string,
    record: string | null = null,
  ) {
    const decision = from === 'pending' && actor !== 'system';
    const { rows } = await client.query<Row>(
      `UPDATE pending_actions SET state = $3, updated_by = $4
         ${decision ? ', decided_by = $4, decided_at = now()' : ''}
         ${to === 'executed' ? ', executed_at = now()' : ''}
         , record_id = coalesce($5, record_id)
       WHERE id = $1 AND state = $2 RETURNING *`,
      [action.id, from, to, actor, record],
    );
    if (!rows[0]) throw new Error(`Action ${action.id} was no longer ${from}.`);
    return toAction(rows[0]);
  }

  async function runningVersion(client: Tx, service: string): Promise<string> {
    // Two rollbacks of one service must not both pass this check at once.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [service]);
    const { rows } = await client.query<{ version: string }>(
      'SELECT version FROM deploys WHERE service = $1 ORDER BY deployed_at DESC, id DESC LIMIT 1',
      [service],
    );
    return rows[0]?.version ?? 'nothing';
  }

  async function execute(client: Tx, action: PendingAction, approver: string): Promise<string> {
    const { args } = action;
    const { rows } =
      action.type === 'create_ticket'
        ? await client.query<{ id: string }>(
            `INSERT INTO tickets (service, title, description, severity, created_by, action_id)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
            [args.service, args.title, args.description, args.severity, action.requester, action.id],
          )
        : await client.query<{ id: string }>(
            `INSERT INTO deploys (id, service, version, kind, deployed_at, author, summary)
             VALUES ('dep-' || nextval('rollback_deploy_seq'), $1, $2, 'rollback', $3, $4, $5) RETURNING id`,
            // The model-written reason stays in the pending action; it does not become world data.
            [
              args.service,
              args.target_version,
              deps.simNow,
              approver,
              `Rollback approved in Slack (${action.id})`,
            ],
          );
    return rows[0].id;
  }

  async function decideIn(
    client: Tx,
    action: PendingAction,
    userId: string,
    decision: Decision,
  ): Promise<Outcome> {
    const deny = async <K extends 'not_on_roster' | 'self_approval' | 'already_decided' | 'expired'>(
      kind: K,
      current = action,
    ) => {
      await audit(client, userId, action, 'denied', { reason: kind, attempted: decision });
      return { kind, action: current };
    };

    const roster = await client.query('SELECT 1 FROM oncall_roster WHERE slack_user_id = $1', [userId]);
    if (!roster.rowCount) return deny('not_on_roster');
    if (action.state === 'expired') return deny('expired');
    if (action.state !== 'pending') return deny('already_decided');

    const clock = await client.query<{ over: boolean }>('SELECT $1::timestamptz <= now() AS over', [
      action.expiresAt,
    ]);
    if (clock.rows[0].over)
      return deny('expired', await move(client, action, 'pending', 'expired', 'system'));

    if (decision === 'reject') {
      return { kind: 'rejected', action: await move(client, action, 'pending', 'rejected', userId) };
    }
    if (action.requester === userId && !deps.allowSelfApproval) return deny('self_approval');

    if (action.type === 'request_rollback') {
      // The approver agreed to "from X to Y". If X is no longer what runs, that is a different change.
      const currentVersion = await runningVersion(client, action.args.service);
      if (currentVersion !== action.args.current_version) {
        await audit(client, userId, action, 'denied', {
          reason: 'superseded',
          currentVersion,
          attempted: decision,
        });
        return {
          kind: 'superseded',
          currentVersion,
          action: await move(client, action, 'pending', 'expired', 'system'),
        };
      }
    }

    // One transaction: the action is never left approved but not executed.
    const approved = await move(client, action, 'pending', 'approved', userId);
    const record = await execute(client, approved, userId);
    const executed = await move(client, approved, 'approved', 'executed', userId, record);
    return { kind: 'executed', record, action: executed };
  }

  return {
    async decide(actionId: string, userId: string, decision: Decision): Promise<Outcome> {
      let seen: PendingAction | null = null;
      try {
        return await withTransaction(db, async (client) => {
          // The row lock makes a second click wait, then find the new state.
          seen = await load(client, actionId, 'FOR UPDATE');
          return seen ? decideIn(client, seen, userId, decision) : { kind: 'not_found' as const };
        });
      } catch (error) {
        const action = seen as PendingAction | null;
        deps.log.error('could not apply a decision', { actionId, error });
        if (!action) throw error;
        await audit(db, userId, action, 'execution_failed', { attempted: decision });
        return { kind: 'failed', action };
      }
    },

    get: (actionId: string) => load(db, actionId),

    /** Actions proposed during a request that do not have a card in Slack yet. */
    async awaitingCard(traceId: string): Promise<PendingAction[]> {
      const { rows } = await db.query<Row>(
        `SELECT * FROM pending_actions WHERE trace_id = $1 AND state = 'pending' AND card_ts IS NULL ORDER BY created_at`,
        [traceId],
      );
      return rows.map(toAction);
    },

    async setCard(actionId: string, channel: string, ts: string): Promise<void> {
      await db.query('UPDATE pending_actions SET card_channel = $2, card_ts = $3 WHERE id = $1', [
        actionId,
        channel,
        ts,
      ]);
    },

    async expireDue(): Promise<PendingAction[]> {
      const { rows } = await db.query<Row>(
        `UPDATE pending_actions SET state = 'expired', updated_by = 'system'
         WHERE state = 'pending' AND expires_at <= now() RETURNING *`,
      );
      return rows.map(toAction);
    },
  };
}

export type ApprovalService = ReturnType<typeof createApprovalService>;
