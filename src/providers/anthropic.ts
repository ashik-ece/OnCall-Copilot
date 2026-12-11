import Anthropic from '@anthropic-ai/sdk';
import { ProviderError, type Message, type ModelRequest, type Provider, type StopReason } from './types.ts';

export type AnthropicOptions = {
  apiKey: string;
  model: string;
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  refusalFallbacks: boolean;
  /** Tests supply canned responses here. */
  fetch?: typeof fetch;
};

function toMessages(messages: Message[]): Anthropic.Beta.BetaMessageParam[] {
  return messages.map((message): Anthropic.Beta.BetaMessageParam => {
    if (message.role === 'user') return { role: 'user', content: message.text };
    if (message.role === 'tool') {
      return {
        role: 'user',
        content: message.results.map((result) => ({
          type: 'tool_result' as const,
          tool_use_id: result.toolCallId,
          content: result.content,
          is_error: result.isError,
        })),
      };
    }
    // Thinking blocks must go back exactly as they came, so reuse the original content.
    if (message.providerContent) {
      return {
        role: 'assistant',
        content: message.providerContent as Anthropic.Beta.BetaContentBlockParam[],
      };
    }
    return {
      role: 'assistant',
      content: [
        ...(message.text ? [{ type: 'text' as const, text: message.text }] : []),
        ...message.toolCalls.map((call) => ({
          type: 'tool_use' as const,
          id: call.id,
          name: call.name,
          input: call.input as Record<string, unknown>,
        })),
      ],
    };
  });
}

const STOP: Partial<Record<string, StopReason>> = {
  tool_use: 'tool_use',
  end_turn: 'end_turn',
  stop_sequence: 'end_turn',
  max_tokens: 'max_tokens',
  model_context_window_exceeded: 'max_tokens',
  refusal: 'refusal',
};

function toProviderError(error: unknown): ProviderError {
  const cause = { cause: error };
  // APIUserAbortError and APIConnectionError are subclasses of APIError, so they come first.
  if (error instanceof Anthropic.APIUserAbortError)
    return new ProviderError('The model request was aborted.', false, cause);
  if (error instanceof Anthropic.APIConnectionError)
    return new ProviderError('Could not reach the model API.', true, cause);
  if (error instanceof Anthropic.APIError) {
    const status = error.status ?? 0;
    const retryable = status === 408 || status === 409 || status === 429 || status >= 500;
    return new ProviderError(`The model API returned ${status}.`, retryable, cause);
  }
  return new ProviderError('The model request failed.', false, cause);
}

export function createAnthropicProvider(options: AnthropicOptions): Provider {
  // Retries belong to the agent loop, where they are counted and traced.
  const client = new Anthropic({ apiKey: options.apiKey, maxRetries: 0, fetch: options.fetch });

  return {
    name: 'anthropic',
    model: options.model,
    async complete(request: ModelRequest, { signal } = {}) {
      let response: Anthropic.Beta.BetaMessage;
      try {
        response = await client.beta.messages.create(
          {
            model: options.model,
            max_tokens: request.maxTokens,
            system: request.system,
            tools: request.tools.map((tool) => ({
              name: tool.name,
              description: tool.description,
              input_schema: tool.inputSchema as Anthropic.Beta.BetaTool.InputSchema,
            })),
            messages: toMessages(request.messages),
            // Caches tools, system prompt and history, so each step pays full price only for what is new.
            cache_control: { type: 'ephemeral' },
            output_config: { effort: options.effort },
            ...(options.refusalFallbacks
              ? { betas: ['server-side-fallback-2026-07-01' as const], fallbacks: 'default' as const }
              : {}),
          },
          { signal },
        );
      } catch (error) {
        throw toProviderError(error);
      }

      return {
        text: response.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n'),
        toolCalls: response.content.flatMap((block) =>
          block.type === 'tool_use' ? [{ id: block.id, name: block.name, input: block.input }] : [],
        ),
        stopReason: STOP[response.stop_reason ?? ''] ?? 'other',
        usage: {
          inputTokens: response.usage.input_tokens,
          outputTokens: response.usage.output_tokens,
          cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
          cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
        },
        model: response.model,
        providerContent: response.content,
      };
    },
  };
}
