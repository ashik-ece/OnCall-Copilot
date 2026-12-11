import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** The hash goes into every trace, so an answer can be tied to the prompt that produced it. */
export function loadSystemPrompt(path = new URL('./system-prompt.md', import.meta.url)) {
  const text = readFileSync(path, 'utf8').trim();
  return { text, hash: createHash('sha256').update(text).digest('hex').slice(0, 12) };
}
