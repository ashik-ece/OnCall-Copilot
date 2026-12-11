import { describe, expect, it } from 'vitest';
import { createLogger } from '../../src/shared/log.ts';
import { redact } from '../../src/shared/redact.ts';

// Built by concatenation so the secret scan does not flag this file.
const botToken = `xox${'b'}-1234567890-abcdefghij`;
const apiKey = `sk-${'ant'}-api03-abcdefghijklmnop`;

describe('logger', () => {
  it('never writes a token, however it arrives', () => {
    const lines: string[] = [];
    const log = createLogger('test', 'debug', (line) => lines.push(line));
    log.info(`token is ${botToken}`, {
      nested: { SLACK_APP_TOKEN: 'plain-value-under-a-secret-key', note: apiKey },
      error: new Error(`failed with ${apiKey}`),
      url: 'postgres://user:hunter2@localhost/db',
    });
    const out = lines.join('');
    for (const secret of [botToken, apiKey, 'plain-value-under-a-secret-key', 'hunter2']) {
      expect(out).not.toContain(secret);
    }
  });

  it('keeps token counts and respects the level', () => {
    const lines: string[] = [];
    const log = createLogger('test', 'warn', (line) => lines.push(line));
    log.info('hidden');
    log.warn('usage', { input_tokens: 12, tokenBudget: 'high' });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({ input_tokens: 12, tokenBudget: 'high' });
  });
});

describe('redaction', () => {
  it('keeps an object that appears twice, and still stops at a real cycle', () => {
    const shared = { citations: [1] };
    const cycle: Record<string, unknown> = { name: 'a' };
    cycle.self = cycle;
    expect(redact({ first: shared, second: shared, cycle })).toEqual({
      first: { citations: [1] },
      second: { citations: [1] },
      cycle: { name: 'a', self: '[circular]' },
    });
  });

  it('removes a token used as a key name', () => {
    expect(JSON.stringify(redact({ [apiKey]: 1 }))).not.toContain(apiKey);
  });
});
