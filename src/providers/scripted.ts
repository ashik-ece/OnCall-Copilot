// A deterministic stand-in for a model: a function decides each reply. Used by tests,
// by the reference evaluation run, and by PROVIDER=stub.
import { NO_USAGE, type ModelRequest, type ModelResponse, type Provider, type ToolCall } from './types.ts';

export type ScriptedReply = {
  text?: string;
  toolCalls?: { name: string; input: unknown }[];
  stopReason?: ModelResponse['stopReason'];
};

export type Script = (request: ModelRequest, step: number) => ScriptedReply | Promise<ScriptedReply>;

// A rough, repeatable token count so budgets can be exercised without a model.
const estimate = (value: unknown) => Math.ceil(JSON.stringify(value).length / 4);

export function createScriptedProvider(script: Script, model = 'stub'): Provider {
  let step = 0;
  return {
    name: 'scripted',
    model,
    async complete(request, { signal } = {}) {
      signal?.throwIfAborted();
      const reply = await script(request, step++);
      const toolCalls: ToolCall[] = (reply.toolCalls ?? []).map((call, index) => ({
        id: `scripted_${step}_${index}`,
        ...call,
      }));
      return {
        text: reply.text ?? '',
        toolCalls,
        stopReason: reply.stopReason ?? (toolCalls.length ? 'tool_use' : 'end_turn'),
        usage: { ...NO_USAGE, inputTokens: estimate(request.messages), outputTokens: estimate(reply) },
        model,
      };
    },
  };
}

/** PROVIDER=stub: runs the whole pipeline with no API key, and says plainly that it did not investigate. */
export function createStubProvider(): Provider {
  return createScriptedProvider(() => ({
    toolCalls: [
      {
        name: 'submit_answer',
        input: {
          answer:
            'The stub provider is active, so nothing was investigated. Set PROVIDER=anthropic to get answers.',
          citations: [],
          insufficient_evidence: true,
        },
      },
    ],
  }));
}
