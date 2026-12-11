// Approval cards and button clicks. A card is built from the stored pending action, never from
// the model's prose, so the person decides on exactly what would run.
import type { App } from '@slack/bolt';
import type { ApprovalService, Decision, Outcome, PendingAction } from '../approvals/service.ts';
import type { Logger } from '../shared/log.ts';
import type { Messenger } from './question.ts';
import { escape, traceLink, type Block, type Message } from './render.ts';

const APPROVE = 'approve_action';
const REJECT = 'reject_action';

const heading = ({ type, args }: PendingAction) =>
  type === 'request_rollback'
    ? `Roll back ${args.service} from ${args.current_version} to ${args.target_version}`
    : `Create a ${args.severity} ticket for ${args.service}`;

function status(action: PendingAction, note?: string): string {
  const who = action.decidedBy ? ` by <@${action.decidedBy}>` : '';
  const text = {
    pending: 'Waiting for someone on the on-call roster.',
    approved: `Approved${who}.`,
    executed: `✅ Approved${who} and executed.${action.record ? ` Recorded as ${action.record}.` : ''}`,
    rejected: `❌ Rejected${who}. Nothing was executed.`,
    expired: '⌛ Expired. Nothing was executed.',
  }[action.state];
  return note ? `${text} ${escape(note)}` : text;
}

export function renderCard(action: PendingAction, webBaseUrl: string, note?: string): Message {
  const title = heading(action);
  const epoch = Math.floor(action.expiresAt.getTime() / 1000);
  const exact = Object.entries(action.args)
    .map(([key, value]) => `${key}: ${value}`)
    .join('\n');
  const button = (actionId: string, label: string, style: string) => ({
    type: 'button',
    action_id: actionId,
    value: action.id,
    style,
    text: { type: 'plain_text', text: label },
  });
  const blocks: Block[] = [
    { type: 'section', text: { type: 'mrkdwn', text: `*${escape(title)}*\n${status(action, note)}` } },
    // plain_text is shown literally, so nothing inside the arguments is interpreted.
    { type: 'section', text: { type: 'plain_text', text: exact.slice(0, 3_000), emoji: false } },
    {
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text:
            `Requested by <@${action.requester}> · expires <!date^${epoch}^{time}|${action.expiresAt.toISOString()}>` +
            ` · ${action.id} · Trace ${traceLink(webBaseUrl, action.traceId)}`,
        },
      ],
    },
  ];
  if (action.state === 'pending') {
    blocks.push({
      type: 'actions',
      elements: [button(APPROVE, 'Approve', 'primary'), button(REJECT, 'Reject', 'danger')],
    });
  }
  return { text: escape(title), blocks };
}

const PRIVATE: Partial<Record<Outcome['kind'], string>> = {
  not_on_roster: "You're not on the on-call roster, so nothing changed.",
  self_approval: 'You asked for this, so someone else on the roster has to approve it. Nothing changed.',
  already_decided: 'That was already decided. Nothing changed.',
  expired: 'That request had expired. Nothing was executed.',
  superseded:
    'The service changed since this was proposed, so nothing was executed. Ask again if you still want it.',
  failed: 'It could not be executed and nothing changed. The error is in the bot log.',
  not_found: 'That request no longer exists.',
};

export function createApprovalFlow(deps: {
  service: ApprovalService;
  messenger: Messenger;
  webBaseUrl: string;
  log: Logger;
}) {
  const { service, messenger, webBaseUrl } = deps;

  async function redraw(action: PendingAction, note?: string) {
    if (!action.cardChannel || !action.cardTs) return;
    await messenger.update({
      channel: action.cardChannel,
      ts: action.cardTs,
      ...renderCard(action, webBaseUrl, note),
    });
  }

  return {
    async postCards({ traceId, channel, threadTs }: { traceId: string; channel: string; threadTs: string }) {
      for (const action of await service.awaitingCard(traceId)) {
        const { ts } = await messenger.post({ channel, threadTs, ...renderCard(action, webBaseUrl) });
        await service.setCard(action.id, channel, ts);
      }
    },

    async click(click: {
      actionId: string;
      userId: string;
      decision: Decision;
      /** A message only the person who clicked can see. */
      whisper: (text: string) => Promise<unknown>;
    }): Promise<Outcome> {
      const received = Date.now();
      const outcome = await service.decide(click.actionId, click.userId, click.decision);
      const refusal = PRIVATE[outcome.kind];
      if (refusal) await click.whisper(refusal);
      // A refused person changes nothing, including the card.
      if (outcome.kind === 'executed') {
        await redraw(outcome.action);
        // Approval-to-action latency: from the click arriving to the card showing the result.
        deps.log.info('action executed', { actionId: click.actionId, ms: Date.now() - received });
      } else if (outcome.kind === 'superseded')
        await redraw(outcome.action, `It now runs ${outcome.currentVersion}.`);
      else if (outcome.kind !== 'not_found' && outcome.action.state !== 'pending')
        await redraw(outcome.action);
      return outcome;
    },

    async sweep() {
      for (const action of await service.expireDue()) {
        await redraw(action).catch((error) => deps.log.error('could not update an expired card', { error }));
      }
    },
  };
}

export type ApprovalFlow = ReturnType<typeof createApprovalFlow>;

export function registerApprovals(
  app: Pick<App, 'action'>,
  flow: Pick<ApprovalFlow, 'click'>,
  log: Logger,
): void {
  for (const [actionId, decision] of [
    [APPROVE, 'approve'],
    [REJECT, 'reject'],
  ] as const) {
    app.action(actionId, async ({ ack, body, action, respond }) => {
      await ack();
      if (action.type !== 'button' || !action.value) return;
      void flow
        .click({
          actionId: action.value,
          userId: body.user.id,
          decision,
          whisper: (text) => respond({ response_type: 'ephemeral', replace_original: false, text }),
        })
        .catch((error) => log.error('approval click failed', { actionId: action.value, error }));
    });
  }
}
