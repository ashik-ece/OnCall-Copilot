// What happens after Slack has been acknowledged: dedupe, status line, answer.
import { newTraceId, type Assistant } from '../agent/assistant.ts';
import type { Logger } from '../shared/log.ts';
import { createLimiter } from './limiter.ts';
import {
  clipEscaped,
  context,
  escape,
  renderAnswer,
  renderFailure,
  statusLine,
  type Message,
} from './render.ts';
import type { SlackStore } from './store.ts';

export type Messenger = {
  post: (message: Message & { channel: string; threadTs?: string }) => Promise<{ ts: string }>;
  update: (message: Message & { channel: string; ts: string }) => Promise<void>;
};

export type Incoming = {
  eventId: string;
  userId: string;
  channel: string;
  /** Absent for a slash command, which starts its own thread. */
  threadTs?: string;
  text: string;
  /** How to reach the user when posting to the channel fails. */
  fallback?: (text: string) => Promise<unknown>;
};

export type QuestionDeps = {
  assistant: Assistant;
  messenger: Messenger;
  store: SlackStore;
  log: Logger;
  webBaseUrl: string;
  maxConcurrent: number;
  statusIntervalMs?: number;
  /** Runs after the reply, even a failed one: used to add approval cards to the thread. */
  afterAnswer?: (where: { traceId: string; channel: string; threadTs: string }) => Promise<void>;
};

const MAX_QUESTION = 2_000;

// Slack sends &, < and > as entities. "&amp;" is undone last, so a typed "&lt;" survives.
const unescape = (text: string) =>
  text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

export function createQuestionHandler(deps: QuestionDeps) {
  const limiter = createLimiter(deps.maxConcurrent);
  const interval = deps.statusIntervalMs ?? 1_000;

  return async function handle(incoming: Incoming): Promise<void> {
    const received = Date.now();
    const { channel, userId } = incoming;
    const reply = (text: string) => deps.messenger.post({ channel, threadTs: incoming.threadTs, text });

    try {
      if (!(await deps.store.firstSight(incoming.eventId))) return;
    } catch (error) {
      const traceId = newTraceId();
      deps.log.error('could not record the event', { traceId, error });
      await reply(renderFailure(traceId).text).catch(() => {});
      return;
    }

    const question = unescape(incoming.text.replace(/<@[A-Z0-9_]+(\|[^>]*)?>/g, ''))
      .trim()
      .slice(0, MAX_QUESTION);

    try {
      if (!question)
        return void (await reply(
          'Ask me about an incident, for example: why did checkout-api fail on 17 November?',
        ));
      if (question.toLowerCase() === 'ping') return void (await reply('pong'));

      const release = limiter.acquire(userId);
      if (!release)
        return void (await reply("I'm still working on an earlier question. Ask again when it's done."));

      const traceId = newTraceId();
      try {
        const asked = incoming.threadTs ? '' : `<@${userId}> asked: ${escape(question)}\n`;
        const status = await deps.messenger.post({
          channel,
          threadTs: incoming.threadTs,
          text: `${asked}⏳ Working…`,
        });
        const threadTs = incoming.threadTs ?? status.ts;
        const firstStatusMs = Date.now() - received;

        // Slack rate-limits edits: at most one per interval, and always in order.
        let edits = Promise.resolve();
        let lastEdit = 0;
        const onStatus = (tool: string, args: unknown) => {
          if (Date.now() - lastEdit < interval) return;
          lastEdit = Date.now();
          const text = asked + statusLine(tool, args);
          edits = edits.then(() => deps.messenger.update({ channel, ts: status.ts, text })).catch(() => {});
        };

        let message: Message;
        try {
          const history = incoming.threadTs ? await deps.store.history(channel, threadTs) : [];
          const result = await deps.assistant.ask({
            question,
            history,
            requester: userId,
            traceId,
            source: 'slack',
            channel,
            threadTs,
            firstStatusMs,
            onStatus,
          });
          message = renderAnswer(result, traceId, deps.webBaseUrl);
          // Without it a follow-up lacks context, which is no reason to lose this answer.
          await deps.store
            .addTurn(channel, threadTs, { question, answer: result.answer })
            .catch((error) => deps.log.error('could not save the thread turn', { traceId, error }));
        } catch (error) {
          // The details go to the log. Slack only gets the trace ID.
          deps.log.error('question failed', { traceId, error });
          message = renderFailure(traceId);
        }

        await edits;
        // A slash command leaves no message of its own, so keep the question visible above the answer.
        const blocks =
          message.blocks && asked
            ? [context(clipEscaped(asked.trim(), 2_900)), ...message.blocks]
            : message.blocks;
        try {
          await deps.messenger.update({ channel, ts: status.ts, text: asked + message.text, blocks });
        } catch (error) {
          // The status line must not be left saying "Working…".
          deps.log.error('could not post the answer', { traceId, error });
          await deps.messenger.update({ channel, ts: status.ts, text: renderFailure(traceId).text });
        }
        // A proposal may have been recorded even if the answer then failed.
        await deps.afterAnswer?.({ traceId, channel, threadTs });
      } finally {
        release();
      }
    } catch (error) {
      deps.log.error('could not reply in Slack', { channel, error });
      await incoming
        .fallback?.("I couldn't post in this channel. Invite me to it and try again.")
        .catch(() => {});
    }
  };
}
