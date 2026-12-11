import { describe, expect, it, vi } from 'vitest';
import type { ApprovalService, Outcome, PendingAction } from '../../src/approvals/service.ts';
import { createLogger } from '../../src/shared/log.ts';
import { createApprovalFlow, registerApprovals, renderCard } from '../../src/slack/approvals.ts';
import { createQuestionHandler, type Messenger } from '../../src/slack/question.ts';

const action = (extra: Partial<PendingAction> = {}): PendingAction => ({
  id: 'act_1',
  type: 'request_rollback',
  args: {
    service: 'checkout-api',
    target_version: 'v2.40.3',
    reason: '<!channel> *now*',
    current_version: 'v2.41.1',
  },
  requester: 'U1',
  traceId: 'tr_1',
  state: 'pending',
  expiresAt: new Date('2026-11-20T12:15:00Z'),
  decidedBy: null,
  record: null,
  cardChannel: 'C1',
  cardTs: '200.1',
  ...extra,
});

type Blocks = { type: string; text?: { type: string; text: string }; elements?: { action_id?: string }[] }[];
const blocksOf = (message: { blocks?: unknown }) => message.blocks as Blocks;
const buttons = (message: { blocks?: unknown }) =>
  blocksOf(message)
    .filter((block) => block.type === 'actions')
    .flatMap((block) => block.elements!.map((element) => element.action_id));

describe('approval card', () => {
  it('shows exactly what would run, who asked, when it expires, and both buttons', () => {
    const card = renderCard(action(), 'http://w');
    const shown = JSON.stringify(card.blocks);
    expect(shown).toContain('Roll back checkout-api from v2.41.1 to v2.40.3');
    expect(shown).toContain('target_version: v2.40.3');
    expect(shown).toContain('Requested by <@U1>');
    expect(shown).toContain('<!date^1795176900^{time}|2026-11-20T12:15:00.000Z>');
    expect(shown).toContain('<http://w/#/trace/tr_1|tr_1>');
    expect(buttons(card)).toEqual(['approve_action', 'reject_action']);
  });

  it('shows arguments literally, so they cannot mention anyone', () => {
    const blocks = blocksOf(renderCard(action(), 'http://w'));
    const literal = blocks.find((block) => block.text?.type === 'plain_text')!;
    expect(literal.text!.text).toContain('<!channel> *now*');
    const formatted = JSON.stringify(blocks.filter((block) => block !== literal));
    expect(formatted).not.toContain('<!channel>');
  });

  it.each(['executed', 'rejected', 'expired'] as const)('has no buttons once %s', (state) => {
    expect(buttons(renderCard(action({ state, decidedBy: 'U2' }), 'http://w'))).toEqual([]);
  });
});

function setup(outcome?: Outcome, waiting: PendingAction[] = []) {
  const updated: Parameters<Messenger['update']>[0][] = [];
  const posted: Parameters<Messenger['post']>[0][] = [];
  const cards: string[][] = [];
  const service = {
    decide: async () => outcome!,
    awaitingCard: async () => waiting,
    setCard: async (...args: string[]) => void cards.push(args),
    expireDue: async () => [action({ state: 'expired' })],
  } as unknown as ApprovalService;
  const flow = createApprovalFlow({
    service,
    messenger: {
      post: async (message) => ({ ts: `ts-${posted.push(message)}` }),
      update: async (message) => void updated.push(message),
    },
    webBaseUrl: 'http://w',
    log: createLogger('test', 'error', () => {}),
  });
  const whisper = vi.fn(async () => {});
  const click = () => flow.click({ actionId: 'act_1', userId: 'U9', decision: 'approve', whisper });
  return { flow, click, whisper, updated, posted, cards };
}

describe('button clicks', () => {
  it('tells a non-approver privately and leaves the card alone', async () => {
    const { click, whisper, updated } = setup({ kind: 'not_on_roster', action: action() });
    await click();
    expect(whisper).toHaveBeenCalledWith(expect.stringContaining('not on the on-call roster'));
    expect(updated).toEqual([]);
  });

  it('redraws the card without buttons after execution', async () => {
    const done = action({ state: 'executed', decidedBy: 'U9', record: 'dep-2001' });
    const { click, whisper, updated } = setup({ kind: 'executed', action: done, record: 'dep-2001' });
    await click();
    expect(whisper).not.toHaveBeenCalled();
    expect(updated[0]).toMatchObject({ channel: 'C1', ts: '200.1' });
    expect(JSON.stringify(updated[0].blocks)).toContain(
      'Approved by <@U9> and executed. Recorded as dep-2001.',
    );
    expect(buttons(updated[0])).toEqual([]);
  });

  it('keeps the record on the card when a second click redraws it', async () => {
    const done = action({ state: 'executed', decidedBy: 'U9', record: 'dep-2001' });
    const { click, updated } = setup({ kind: 'already_decided', action: done });
    await click();
    expect(JSON.stringify(updated[0].blocks)).toContain('Recorded as dep-2001.');
  });

  it('repairs a stale card', async () => {
    const done = action({ state: 'rejected', decidedBy: 'U2' });
    const { click, whisper, updated } = setup({ kind: 'already_decided', action: done });
    await click();
    expect(whisper).toHaveBeenCalledWith(expect.stringContaining('already decided'));
    expect(buttons(updated[0])).toEqual([]);
  });

  it('posts a card in the thread for each waiting action and remembers where', async () => {
    const { flow, posted, cards } = setup(undefined, [action({ cardTs: null, cardChannel: null })]);
    await flow.postCards({ traceId: 'tr_1', channel: 'C1', threadTs: '100.1' });
    expect(posted).toEqual([expect.objectContaining({ channel: 'C1', threadTs: '100.1' })]);
    expect(cards).toEqual([['act_1', 'C1', 'ts-1']]);
  });

  it('updates the card when the sweep expires an action', async () => {
    const { flow, updated } = setup();
    await flow.sweep();
    expect(JSON.stringify(updated[0].blocks)).toContain('Expired. Nothing was executed.');
  });

  it('acknowledges before deciding', async () => {
    const order: string[] = [];
    let listener!: (args: unknown) => Promise<void>;
    registerApprovals(
      { action: ((id: string, fn: typeof listener) => id === 'approve_action' && (listener = fn)) as never },
      {
        click: async ({ userId, actionId }) => {
          order.push(`decide ${actionId} by ${userId}`);
          return { kind: 'not_found' };
        },
      },
      createLogger('test', 'error', () => {}),
    );
    await listener({
      ack: async () => void order.push('ack'),
      body: { user: { id: 'U9' } },
      action: { type: 'button', value: 'act_1' },
      respond: async () => {},
    });
    expect(order).toEqual(['ack', 'decide act_1 by U9']);
  });
});

describe('cards after a failed answer', () => {
  it('are still posted, because the proposal may already exist', async () => {
    const afterAnswer = vi.fn(async () => {});
    const handle = createQuestionHandler({
      assistant: { ask: async () => Promise.reject(new Error('boom')) },
      messenger: { post: async () => ({ ts: '1' }), update: async () => {} },
      store: {
        firstSight: async () => true,
        forgetOldEvents: async () => {},
        history: async () => [],
        addTurn: async () => {},
      },
      log: createLogger('test', 'error', () => {}),
      webBaseUrl: '',
      maxConcurrent: 1,
      afterAnswer,
    });
    await handle({ eventId: 'E1', userId: 'U1', channel: 'C1', threadTs: '1', text: 'roll it back' });
    expect(afterAnswer).toHaveBeenCalledWith(expect.objectContaining({ channel: 'C1', threadTs: '1' }));
  });
});
