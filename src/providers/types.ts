// The one contract between the agent and a model vendor. It carries only what the agent uses.
export type ToolSpec = { name: string; description: string; inputSchema: Record<string, unknown> };

export type ToolCall = { id: string; name: string; input: unknown };

export type Message =
  | { role: 'user'; text: string }
  /** providerContent is the vendor's own form of the turn, sent back unchanged on the next step. */
  | { role: 'assistant'; text: string; toolCalls: ToolCall[]; providerContent?: unknown }
  | { role: 'tool'; results: { toolCallId: string; content: string; isError: boolean }[] };

export type ModelRequest = { system: string; messages: Message[]; tools: ToolSpec[]; maxTokens: number };

export type Usage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
};

export type StopReason = 'tool_use' | 'end_turn' | 'max_tokens' | 'refusal' | 'other';

export type ModelResponse = {
  text: string;
  toolCalls: ToolCall[];
  stopReason: StopReason;
  usage: Usage;
  /** The model that actually answered, which can differ from the one requested. */
  model: string;
  providerContent?: unknown;
};

export type Provider = {
  name: string;
  model: string;
  complete: (request: ModelRequest, options?: { signal?: AbortSignal }) => Promise<ModelResponse>;
};

export class ProviderError extends Error {
  override name = 'ProviderError';
  retryable: boolean;

  constructor(message: string, retryable: boolean, options?: ErrorOptions) {
    super(message, options);
    this.retryable = retryable;
  }
}

export const NO_USAGE: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
