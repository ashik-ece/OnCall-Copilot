import { createAnthropicProvider, type AnthropicOptions } from './anthropic.ts';
import { createStubProvider } from './scripted.ts';
import type { Provider } from './types.ts';

export type ProviderConfig = {
  PROVIDER: 'anthropic' | 'stub';
  ANTHROPIC_API_KEY?: string;
  MODEL: string;
  EFFORT: AnthropicOptions['effort'];
  REFUSAL_FALLBACKS: boolean;
};

export function createProvider(config: ProviderConfig): Provider {
  if (config.PROVIDER === 'stub') return createStubProvider();
  return createAnthropicProvider({
    apiKey: config.ANTHROPIC_API_KEY!,
    model: config.MODEL,
    effort: config.EFFORT,
    refusalFallbacks: config.REFUSAL_FALLBACKS,
  });
}
