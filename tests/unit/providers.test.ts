// One contract, run against every adapter. The Anthropic adapter talks to canned HTTP responses.
import { describe, expect, it } from 'vitest';
import { createAnthropicProvider } from '../../src/providers/anthropic.ts';
import { costUsd, loadPrices } from '../../src/providers/pricing.ts';
import { createScriptedProvider } from '../../src/providers/scripted.ts';
import { ProviderError, type ModelRequest, type Provider } from '../../src/providers/types.ts';

const request: ModelRequest = {
  system: 'You are a test.',
  messages: [{ role: 'user', text: 'what happened?' }],
  tools: [{ name: 'get_incident', description: 'd', inputSchema: { type: 'object', properties: {} } }],
  maxTokens: 100,
};

const message = (content: unknown[], stop_reason: string) => ({
  id: 'msg_1',
  type: 'message',
  role: 'assistant',
  model: 'claude-opus-5-5',
  content,
  stop_reason,
  usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3, cache_creation_input_tokens: 2 },
});

const toolTurn = message(
  [
    { type: 'thinking', thinking: '', signature: 'sig' },
    { type: 'tool_use', id: 'toolu_1', name: 'get_incident', input: { incident_id: 'INC-101' } },
  ],
  'tool_use',
);
const textTurn = message([{ type: 'text', text: 'done' }], 'end_turn');

function anthropic(responses: { status: number; body: unknown }[]) {
  const sent: { url: string; headers: Headers; body: Record<string, any> }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  const provider = createAnthropicProvider({
    apiKey: 'test-key',
    model: 'claude-opus-5-5',
    effort: 'medium',
    refusalFallbacks: true,
    fetch: async (url, init) => {
      sent.push({
        url: String(url),
        headers: new Headers(init!.headers),
        body: JSON.parse(String(init!.body)),
      });
      const next = responses.shift()!;
      return new Response(JSON.stringify(next.body), {
        status: next.status,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  return { provider, sent };
}

const adapters: [string, () => Provider, () => Provider][] = [
  [
    'anthropic',
    () =>
      anthropic([
        { status: 200, body: toolTurn },
        { status: 200, body: textTurn },
      ]).provider,
    () =>
      anthropic([{ status: 529, body: { type: 'error', error: { type: 'overloaded_error', message: 'x' } } }])
        .provider,
  ],
  [
    'scripted',
    () =>
      createScriptedProvider((_request, step) =>
        step === 0
          ? { toolCalls: [{ name: 'get_incident', input: { incident_id: 'INC-101' } }] }
          : { text: 'done' },
      ),
    () =>
      createScriptedProvider(() => {
        throw new ProviderError('The model API returned 529.', true);
      }),
  ],
];

describe.each(adapters)('%s adapter meets the provider contract', (_name, working, failing) => {
  it('returns normalized tool calls, then text, with usage and the answering model', async () => {
    const provider = working();
    const first = await provider.complete(request);
    expect(first.stopReason).toBe('tool_use');
    expect(first.toolCalls).toEqual([
      { id: expect.any(String), name: 'get_incident', input: { incident_id: 'INC-101' } },
    ]);
    expect(first.usage.inputTokens).toBeGreaterThan(0);
    expect(first.usage.outputTokens).toBeGreaterThan(0);

    const second = await provider.complete({
      ...request,
      messages: [
        ...request.messages,
        { role: 'assistant', text: '', toolCalls: first.toolCalls, providerContent: first.providerContent },
        { role: 'tool', results: [{ toolCallId: first.toolCalls[0].id, content: '{}', isError: false }] },
      ],
    });
    expect(second).toMatchObject({ text: 'done', stopReason: 'end_turn', toolCalls: [] });
    expect(second.model).toBeTruthy();
  });

  it('reports failures as ProviderError', async () => {
    await expect(failing().complete(request)).rejects.toMatchObject({
      name: 'ProviderError',
      retryable: true,
    });
  });
});

describe('anthropic request shape', () => {
  it('sends effort, caching and fallbacks, no sampling parameters, and echoes thinking blocks', async () => {
    const { provider, sent } = anthropic([{ status: 200, body: textTurn }]);
    await provider.complete({
      ...request,
      messages: [
        ...request.messages,
        { role: 'assistant', text: '', toolCalls: [], providerContent: toolTurn.content },
        { role: 'tool', results: [{ toolCallId: 'toolu_1', content: 'boom', isError: true }] },
      ],
    });
    const [{ body, headers }] = sent;
    expect(body).toMatchObject({
      model: 'claude-opus-5-5',
      output_config: { effort: 'medium' },
      cache_control: { type: 'ephemeral' },
      fallbacks: 'default',
    });
    expect(headers.get('anthropic-beta')).toContain('server-side-fallback-2026-07-01');
    for (const forbidden of ['temperature', 'top_p', 'top_k', 'tool_choice', 'thinking']) {
      expect(body).not.toHaveProperty(forbidden);
    }
    expect(body.messages[1].content[0]).toEqual({ type: 'thinking', thinking: '', signature: 'sig' });
    expect(body.messages[2].content[0]).toMatchObject({
      type: 'tool_result',
      tool_use_id: 'toolu_1',
      is_error: true,
    });
  });

  it('does not retry inside the SDK and marks client errors as final', async () => {
    const { provider, sent } = anthropic([
      { status: 401, body: { type: 'error', error: { type: 'authentication_error', message: 'bad key' } } },
    ]);
    await expect(provider.complete(request)).rejects.toMatchObject({ retryable: false });
    expect(sent).toHaveLength(1);
  });
});

describe('pricing', () => {
  it('prices every token kind and returns null for unknown models', () => {
    const usage = {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheReadTokens: 1_000_000,
      cacheWriteTokens: 0,
    };
    const prices = loadPrices();
    expect(costUsd(prices, 'claude-opus-5-5', usage)).toBeCloseTo(24.2);
    expect(costUsd(prices, 'some-new-model', usage)).toBeNull();
  });
});
