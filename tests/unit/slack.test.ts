import { describe, expect, it, vi } from 'vitest';
import type { AgentResult } from '../../src/agent/loop.ts';
import { createLogger } from '../../src/shared/log.ts';
import { createLimiter } from '../../src/slack/limiter.ts';
import {
  createQuestionHandler,
  type Incoming,
  type Messenger,
  type QuestionDeps,
} from '../../src/slack/question.ts';
import { registerQuestions, type SlackApp } from '../../src/slack/register.ts';
import { renderAnswer, statusLine } from '../../src/slack/render.ts';
import type { SlackStore, Turn } from '../../src/slack/store.ts';

const result = (extra: Partial<AgentResult> = {}): AgentResult => ({
  status: 'answered',
  answer: 'It peaked at 9.4%.',
  draft: 'It peaked at 9.4%.',
  citations: [{ call_id: 'c1', item_id: 'dep-1007', description: 'checkout-api v2.41.0' }],
  verdict: { ok: true, citations: [], failures: [] },
  firstVerdict: null,
  repaired: false,
  calls: [],
  proposals: [],
  steps: 2,
  usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
  costUsd: 0,
  model: 'stub',
  ...extra,
});

function memoryStore(): SlackStore {
  const seen = new Set<string>();
  const turns: Turn[] = [];
  return {
    firstSight: async (id) => !seen.has(id) && Boolean(seen.add(id)),
    forgetOldEvents: async () => {},
    history: async () => [...turns],
    addTurn: async (_channel, _thread, turn) => void turns.push(turn),
  };
}

function setup(
  ask: QuestionDeps['assistant']['ask'] = async () => result(),
  overrides: Partial<QuestionDeps> = {},
) {
  const posted: Parameters<Messenger['post']>[0][] = [];
  const updated: Parameters<Messenger['update']>[0][] = [];
  const logs: string[] = [];
  const messenger: Messenger = {
    post: async (message) => ({ ts: `ts-${posted.push(message)}` }),
    update: async (message) => void updated.push(message),
  };
  const asked = vi.fn(ask);
  const handle = createQuestionHandler({
    assistant: { ask: asked },
    messenger,
    store: memoryStore(),
    log: createLogger('test', 'error', (line) => logs.push(line)),
    webBaseUrl: 'http://127.0.0.1:8788',
    maxConcurrent: 2,
    statusIntervalMs: 0,
    ...overrides,
  });
  return { handle, asked, posted, updated, logs };
}

let events = 0;
const mention = (text: string, extra: Partial<Incoming> = {}): Incoming => ({
  eventId: `E${events++}`,
  userId: 'U1',
  channel: 'C1',
  threadTs: '100.1',
  text,
  ...extra,
});

describe('question handling', () => {
  it('posts a status line, updates it per tool, then shows the answer with footnotes and a trace link', async () => {
    const { handle, posted, updated, asked } = setup(async ({ onStatus }) => {
      onStatus!('list_deploys', { service: 'checkout-api' });
      onStatus!('search_runbooks', {});
      return result();
    });
    await handle(mention('<@UBOT> why did checkout fail?'));
    expect(asked.mock.calls[0][0].question).toBe('why did checkout fail?');
    expect(posted).toEqual([expect.objectContaining({ threadTs: '100.1', text: '⏳ Working…' })]);
    expect(updated.map((m) => m.text)).toEqual([
      '⏳ Working… checking recent deploys for checkout-api',
      '⏳ Working… searching runbooks',
      'It peaked at 9.4%.',
    ]);
    const blocks = JSON.stringify(updated.at(-1)!.blocks);
    expect(blocks).toContain('[1] `dep-1007` checkout-api v2.41.0');
    expect(blocks).toMatch(/<http:\/\/127\.0\.0\.1:8788\/#\/trace\/tr_[0-9a-f]+\|tr_[0-9a-f]+>/);
  });

  it('gives the model the characters the user typed, not Slack entities', async () => {
    const { handle, asked } = setup();
    await handle(mention('<@UBOT> was error_rate &gt; 5% &amp; p95 &lt; 2s? literally &amp;lt;'));
    expect(asked.mock.calls[0][0].question).toBe('was error_rate > 5% & p95 < 2s? literally &lt;');
  });

  it('keeps the answer when the thread history cannot be saved', async () => {
    const store = { ...memoryStore(), addTurn: async () => Promise.reject(new Error('db down')) };
    const { handle, updated } = setup(undefined, { store });
    await handle(mention('what happened?'));
    expect(updated.at(-1)!.text).toBe('It peaked at 9.4%.');
  });

  it('says so when the final answer is rejected, instead of leaving "Working…"', async () => {
    const updated: string[] = [];
    const messenger: Messenger = {
      post: async () => ({ ts: '1' }),
      update: async ({ text, blocks }) => {
        if (blocks) throw new Error('invalid_blocks');
        updated.push(text);
      },
    };
    const { handle } = setup(undefined, { messenger });
    await handle(mention('what happened?'));
    expect(updated.at(-1)).toMatch(/Something went wrong.*Trace `tr_[0-9a-f]+`/);
  });

  it('replies even when the event cannot be recorded', async () => {
    const store = { ...memoryStore(), firstSight: async () => Promise.reject(new Error('db down')) };
    const { handle, posted, asked } = setup(undefined, { store });
    await handle(mention('what happened?'));
    expect(posted.at(-1)!.text).toContain('Something went wrong');
    expect(asked).not.toHaveBeenCalled();
  });

  it('passes earlier turns of the thread to a follow-up', async () => {
    const { handle, asked } = setup();
    await handle(mention('what happened?'));
    await handle(mention('and the latency?'));
    expect(asked.mock.calls[1][0].history).toEqual([
      { question: 'what happened?', answer: 'It peaked at 9.4%.' },
    ]);
  });

  it('handles a redelivered event once', async () => {
    const { handle, asked } = setup();
    const event = mention('what happened?');
    await Promise.all([handle(event), handle(event)]);
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it('replies pong to ping without asking the model', async () => {
    const { handle, asked, posted } = setup();
    await handle(mention('<@UBOT> ping'));
    expect(posted[0]).toMatchObject({ text: 'pong', threadTs: '100.1' });
    expect(asked).not.toHaveBeenCalled();
  });

  it('refuses a second question from the same user while one is running', async () => {
    let finish!: () => void;
    const { handle, posted, asked } = setup(
      () => new Promise((resolve) => (finish = () => resolve(result()))),
    );
    const first = handle(mention('slow one'));
    await vi.waitFor(() => expect(asked).toHaveBeenCalled());
    await handle(mention('another'));
    expect(posted.at(-1)!.text).toContain('still working');
    finish();
    await first;
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it('shows a short message with the trace ID when something breaks, never a stack trace', async () => {
    const { handle, updated, logs } = setup(async () => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:5433');
    });
    await handle(mention('what happened?'));
    const shown = JSON.stringify(updated.at(-1));
    expect(shown).toMatch(/Trace `tr_[0-9a-f]+`/);
    expect(shown).not.toMatch(/ECONNREFUSED|at .+\.ts/);
    expect(logs.join('')).toContain('ECONNREFUSED');
  });

  it('keeps the question visible for a slash command', async () => {
    const { handle, posted, updated } = setup();
    await handle(mention('why <b>?', { threadTs: undefined }));
    expect(posted[0]).toMatchObject({
      threadTs: undefined,
      text: '<@U1> asked: why &lt;b&gt;?\n⏳ Working…',
    });
    expect(JSON.stringify(updated.at(-1)!.blocks)).toContain('<@U1> asked: why &lt;b&gt;?');
  });

  it('keeps a long question inside the context block limit', async () => {
    const { handle, updated } = setup();
    await handle(mention('<'.repeat(1_900), { threadTs: undefined }));
    const [first] = updated.at(-1)!.blocks as { elements: { text: string }[] }[];
    expect(first.elements[0].text.length).toBeLessThanOrEqual(3_000);
  });

  it('falls back to a private reply when it cannot post in the channel', async () => {
    const fallback = vi.fn(async () => {});
    const { handle } = setup();
    const broken = createQuestionHandler({
      assistant: { ask: async () => result() },
      messenger: { post: async () => Promise.reject(new Error('not_in_channel')), update: async () => {} },
      store: memoryStore(),
      log: createLogger('test', 'error', () => {}),
      webBaseUrl: '',
      maxConcurrent: 1,
    });
    await broken(mention('hello?', { fallback }));
    expect(fallback).toHaveBeenCalledWith(expect.stringContaining('Invite me'));
    expect(handle).toBeDefined();
  });
});

describe('rendering', () => {
  it('escapes anything that could ping a channel or disguise a link', () => {
    const message = renderAnswer(
      result({
        answer: 'Alert <!channel> see <http://evil.example|the runbook>',
        citations: [{ call_id: 'c1', item_id: 'x', description: '<!here>' }],
      }),
      'tr_1',
      'http://w',
    );
    expect(JSON.stringify(message)).not.toMatch(/<!channel>|<!here>|<http:\/\/evil/);
  });

  it('truncates a long answer and points to the trace', () => {
    const message = renderAnswer(result({ answer: 'x'.repeat(5_000) }), 'tr_1', 'http://w');
    expect(message.text.length).toBeLessThanOrEqual(3_000);
    expect(JSON.stringify(message.blocks)).toContain('Truncated. The full answer is in the trace.');
  });

  it('stays inside the block limit when escaping makes the text longer', () => {
    for (const answer of ['> '.repeat(1_400), 'a&'.repeat(1_400), `${'x'.repeat(2_797)}<<<`]) {
      const message = renderAnswer(result({ answer }), 'tr_1', 'http://w');
      const [section] = message.blocks as { text: { text: string } }[];
      expect(section.text.text.length).toBeLessThanOrEqual(3_000);
      expect(section.text.text).not.toMatch(/&(?!amp;|lt;|gt;)/);
      expect(section.text.text).toContain('Truncated');
    }
  });

  it('labels answers that did not fully succeed', () => {
    expect(JSON.stringify(renderAnswer(result({ status: 'unverified' }), 'tr_1', '').blocks)).toContain(
      'Could not be verified',
    );
  });

  it('never echoes unknown tool names in the status line', () => {
    expect(statusLine('<!channel>', {})).toBe('⏳ Working… looking things up');
  });

  it('limits total concurrency', () => {
    const limiter = createLimiter(2);
    const release = limiter.acquire('a')!;
    expect(limiter.acquire('b')).not.toBeNull();
    expect(limiter.acquire('c')).toBeNull();
    release();
    expect(limiter.acquire('c')).not.toBeNull();
  });
});

describe('Bolt listeners', () => {
  function fakeApp() {
    const listeners: Record<string, (args: any) => Promise<void>> = {}; // eslint-disable-line @typescript-eslint/no-explicit-any
    const app = {
      event: (name: string, listener: never) => void (listeners[name] = listener),
      command: (name: string, listener: never) => void (listeners[name] = listener),
      error: () => {},
    } as unknown as SlackApp;
    return { app, listeners };
  }

  it('acknowledges a command before doing any work, and does not wait for the work', async () => {
    const order: string[] = [];
    const { app, listeners } = fakeApp();
    registerQuestions(
      app,
      () => {
        order.push('work');
        return new Promise<void>(() => {});
      },
      createLogger('test', 'error', () => {}),
    );
    await listeners['/oncall']({
      command: { trigger_id: 't', user_id: 'U1', channel_id: 'C1', text: 'hi' },
      ack: async () => void order.push('ack'),
      respond: async () => {},
    });
    expect(order).toEqual(['ack', 'work']);
  });

  it('ignores mentions from bots', async () => {
    const handle = vi.fn(async () => {});
    const { app, listeners } = fakeApp();
    registerQuestions(
      app,
      handle,
      createLogger('test', 'error', () => {}),
    );
    const event = { bot_id: 'B1', user: 'U1', channel: 'C1', ts: '1', text: 'x' };
    await listeners.app_mention({ event, body: { event_id: 'E' } });
    expect(handle).not.toHaveBeenCalled();
    await listeners.app_mention({ event: { ...event, bot_id: undefined }, body: { event_id: 'E' } });
    expect(handle).toHaveBeenCalledWith(expect.objectContaining({ eventId: 'E', threadTs: '1' }));
  });
});
