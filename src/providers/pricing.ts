import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { Usage } from './types.ts';

const price = z.object({
  input: z.number(),
  output: z.number(),
  cache_read: z.number(),
  cache_write: z.number(),
});
export type PriceTable = Record<string, z.infer<typeof price>>;

export function loadPrices(path = new URL('../../config/prices.json', import.meta.url)): PriceTable {
  const { _note, ...models } = JSON.parse(readFileSync(path, 'utf8'));
  return z.record(z.string(), price).parse(models);
}

/** Returns null for a model with no listed price, so a gap shows up instead of reading as free. */
export function costUsd(prices: PriceTable, model: string, usage: Usage): number | null {
  const rate = prices[model];
  if (!rate) return null;
  return (
    (usage.inputTokens * rate.input +
      usage.outputTokens * rate.output +
      usage.cacheReadTokens * rate.cache_read +
      usage.cacheWriteTokens * rate.cache_write) /
    1_000_000
  );
}
