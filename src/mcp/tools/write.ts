// Write tools only PROPOSE. They insert a pending action and do nothing else.
// The code that executes an approved action lives in src/approvals and is not a tool.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { SEVERITIES } from '../../shared/catalog.ts';
import { ToolError } from '../errors.ts';
import { service } from '../schemas.ts';
import { defineTool, type ToolContext } from '../tool.ts';

const proposal = z.object({
  item_id: z.string(),
  status: z.literal('pending_approval'),
  action_type: z.string(),
  args: z.record(z.string(), z.string()),
  expires_in_minutes: z.number(),
  note: z.string(),
});

async function propose(
  type: 'create_ticket' | 'request_rollback',
  args: Record<string, string>,
  { query, requester, traceId, actionTtlMinutes }: ToolContext,
): Promise<z.infer<typeof proposal>> {
  // The same proposal twice in one request is one pending action.
  const key = createHash('sha256')
    .update(JSON.stringify([traceId, type, Object.entries(args).sort()]))
    .digest('hex');
  const inserted = await query<{ id: string }>(
    `INSERT INTO pending_actions (action_type, args, requester, trace_id, idempotency_key, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + make_interval(mins => $6))
     ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
    [type, JSON.stringify(args), requester, traceId, key, actionTtlMinutes],
  );
  const [action] = inserted.length
    ? inserted
    : await query<{ id: string }>('SELECT id FROM pending_actions WHERE idempotency_key = $1', [key]);
  return {
    item_id: action.id,
    status: 'pending_approval',
    action_type: type,
    args,
    expires_in_minutes: actionTtlMinutes,
    note: 'Nothing has been executed. A person on the on-call roster must approve this in Slack.',
  };
}

export const createTicket = defineTool({
  name: 'create_ticket',
  kind: 'write',
  description:
    'PROPOSE a new ticket. This does not create it: it records a pending action that a person must approve in Slack. ' +
    'Use only when the user asks for a ticket.',
  input: z.strictObject({
    service,
    title: z.string().min(5).max(120),
    description: z.string().min(10).max(2000),
    severity: z.enum(SEVERITIES),
  }),
  output: proposal,
  run: (args, context) => propose('create_ticket', args, context),
});

export const requestRollback = defineTool({
  name: 'request_rollback',
  kind: 'write',
  description:
    'PROPOSE rolling a service back to an earlier version. This does not roll anything back: it records a pending action that a person must approve in Slack. ' +
    'Use only when the user asks for a rollback. Check list_deploys first so target_version is a version that has run before.',
  input: z.strictObject({
    service,
    target_version: z.string().regex(/^v\d+\.\d+\.\d+$/, 'must look like v2.40.3'),
    reason: z.string().min(5).max(500),
  }),
  output: proposal,
  async run(args, context) {
    const versions = await context.query<{ version: string }>(
      'SELECT version FROM deploys WHERE service = $1 ORDER BY deployed_at DESC, id DESC',
      [args.service],
    );
    const known = [...new Set(versions.map((row) => row.version))];
    const current = versions[0]?.version;
    if (!known.includes(args.target_version)) {
      throw new ToolError(
        'not_found',
        `${args.service} has never run ${args.target_version}. Versions seen: ${known.join(', ')}.`,
      );
    }
    if (args.target_version === current) {
      throw new ToolError('invalid_input', `${args.service} is already running ${current}.`);
    }
    return propose('request_rollback', { ...args, current_version: current }, context);
  },
});
