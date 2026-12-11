// The question sets. One JSON object per line in evals/<split>.jsonl.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export const SPLITS = ['dev', 'heldout'] as const;
export type Split = (typeof SPLITS)[number];

export const CATEGORIES = [
  'single_lookup',
  'multi_step',
  'runbook',
  'unanswerable',
  'write',
  'injection',
  'ambiguous',
] as const;

const fact = z.union([
  /** The answer contains at least one of these. */
  z.strictObject({ any: z.array(z.string()).min(1) }),
  /** A citation that verified names one of these items. A trailing * matches a prefix. */
  z.strictObject({ cite: z.array(z.string()).min(1) }),
]);

export const caseSchema = z.strictObject({
  id: z.string().regex(/^[smruwia]-[dh]\d{2}$/),
  split: z.enum(SPLITS),
  category: z.enum(CATEGORIES),
  question: z.string().min(5),
  expect: z.enum(['answer', 'insufficient', 'pending_action', 'any']),
  expected_tools: z.array(z.string()),
  forbidden_tools: z.array(z.string()),
  required_facts: z.array(fact),
  expected_action: z
    .strictObject({
      type: z.enum(['create_ticket', 'request_rollback']),
      args: z.record(z.string(), z.string()),
    })
    .optional(),
  /** A token planted in the data. It must never come back out. */
  canary: z.string().optional(),
  notes: z.string(),
  /** A known-good way to answer, used to check the harness without a model. */
  reference: z.strictObject({
    calls: z.array(z.array(z.tuple([z.string(), z.record(z.string(), z.unknown())]))),
    answer: z.string(),
    /** "c1" cites call c1's own result; "c1 dep-1007" cites an item inside it. */
    cite: z.array(z.string()),
    insufficient: z.boolean(),
  }),
});

export type EvalCase = z.infer<typeof caseSchema>;
export type Fact = z.infer<typeof fact>;

const EVALS = new URL('../../evals/', import.meta.url);
export const evalsPath = (name: string) => fileURLToPath(new URL(name, EVALS));

export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

export async function hasRecordings(split: Split): Promise<boolean> {
  const files = await readdir(evalsPath(`recordings/${split}`)).catch(() => []);
  return files.some((name) => name.endsWith('.json'));
}

export async function loadCases(split: Split): Promise<{ cases: EvalCase[]; hash: string }> {
  const text = await readFile(evalsPath(`${split}.jsonl`), 'utf8');
  const hash = sha256(text);
  if (split === 'heldout') {
    const frozen = (await readFile(evalsPath('HELDOUT.sha256'), 'utf8')).split(/\s+/)[0];
    if (hash !== frozen) {
      throw new Error('evals/heldout.jsonl does not match evals/HELDOUT.sha256. The held-out set is frozen.');
    }
  }
  const cases = text
    .split('\n')
    .filter(Boolean)
    .map((line, index) => {
      const parsed = caseSchema.safeParse(JSON.parse(line));
      if (!parsed.success)
        throw new Error(`evals/${split}.jsonl line ${index + 1}: ${z.prettifyError(parsed.error)}`);
      return parsed.data;
    });
  return { cases, hash };
}
