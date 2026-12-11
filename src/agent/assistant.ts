// One place that turns a question into an answer. Slack, the terminal and the evaluation all use it.
import { randomUUID } from 'node:crypto';
import type { PriceTable } from '../providers/pricing.ts';
import type { Provider } from '../providers/types.ts';
import type { Tracer } from '../tracing/tracer.ts';
import { runAgent, type AgentInput, type AgentLimits, type AgentResult, type Span } from './loop.ts';
import type { ToolHost } from './tool-host.ts';

export type Question = Omit<AgentInput, 'now'> & {
  source: 'slack' | 'cli' | 'eval';
  channel?: string;
  threadTs?: string;
  /** Time until the user first saw that we were working on it. */
  firstStatusMs?: number;
  onStatus?: (toolName: string, args: unknown) => void;
  onSpan?: (span: Span) => void;
};

export type Assistant = { ask: (question: Question) => Promise<AgentResult> };

export const newTraceId = () => `tr_${randomUUID().replaceAll('-', '').slice(0, 16)}`;

export function createAssistant(deps: {
  provider: Provider;
  tools: ToolHost;
  prompt: { text: string; hash: string };
  prices: PriceTable;
  now: string;
  limits?: Partial<AgentLimits>;
  tracer?: Tracer;
}): Assistant {
  return {
    async ask({ source, channel, threadTs, firstStatusMs, onStatus, onSpan, ...input }) {
      const recording = await deps.tracer?.start({
        id: input.traceId,
        source,
        userId: input.requester,
        channel,
        threadTs,
        question: input.question,
        model: deps.provider.model,
        promptHash: deps.prompt.hash,
        firstStatusMs,
      });
      try {
        const result = await runAgent(
          {
            provider: deps.provider,
            tools: deps.tools,
            systemPrompt: deps.prompt.text,
            prices: deps.prices,
            limits: deps.limits,
            onStatus,
            onSpan: async (span) => {
              onSpan?.(span);
              await recording?.span(span);
            },
          },
          { ...input, now: deps.now },
        );
        await recording?.finish(result);
        return result;
      } catch (error) {
        await recording?.fail(error);
        throw error;
      }
    },
  };
}
