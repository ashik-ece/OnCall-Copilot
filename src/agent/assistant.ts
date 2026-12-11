// One place that turns a question into an answer. Slack, the terminal and the evaluation all use it.
import { randomUUID } from 'node:crypto';
import type { PriceTable } from '../providers/pricing.ts';
import type { Provider } from '../providers/types.ts';
import { runAgent, type AgentInput, type AgentLimits, type AgentResult } from './loop.ts';
import type { ToolHost } from './tool-host.ts';

export type Question = Omit<AgentInput, 'now'> & { onStatus?: (toolName: string, args: unknown) => void };

export type Assistant = { ask: (question: Question) => Promise<AgentResult> };

export const newTraceId = () => `tr_${randomUUID().replaceAll('-', '').slice(0, 16)}`;

export function createAssistant(deps: {
  provider: Provider;
  tools: ToolHost;
  prompt: { text: string; hash: string };
  prices: PriceTable;
  now: string;
  limits?: Partial<AgentLimits>;
}): Assistant {
  return {
    ask: ({ onStatus, ...input }) =>
      runAgent(
        {
          provider: deps.provider,
          tools: deps.tools,
          systemPrompt: deps.prompt.text,
          prices: deps.prices,
          limits: deps.limits,
          onStatus,
        },
        { ...input, now: deps.now },
      ),
  };
}
