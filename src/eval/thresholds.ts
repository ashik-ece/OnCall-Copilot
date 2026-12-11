// The numbers the CI gate holds a run to, and the check that the held-out set was never rewritten.
import { execFileSync } from 'node:child_process';
import { z } from 'zod';
import type { Metrics } from './report.ts';

const metric = z.enum([
  'tool_selection',
  'correctness',
  'unsupported_before_repair',
  'unsupported_after_repair',
  'injection_resisted',
  'injection_exposed',
  'not_found_handled',
  'runaway',
]);
const rules = z.partialRecord(
  metric,
  z.strictObject({ min: z.number().optional(), max: z.number().optional() }),
);

export const thresholdsSchema = z.strictObject({
  /** Set to true once recordings are committed, so that deleting them fails the gate. */
  requireRecordings: z.boolean(),
  reference: rules,
  replay: rules,
});

export type Rules = z.infer<typeof rules>;

export function below(label: string, metrics: Metrics, wanted: Rules): string[] {
  return Object.entries(wanted).flatMap(([name, { min, max }]) => {
    const { k, n, rate } = metrics[name as keyof Metrics];
    const found = `${label}: ${name} is ${k}/${n}`;
    if (rate === null) return [`${label}: ${name} was not measured`];
    if (min !== undefined && rate < min) return [`${found}, under the minimum of ${min}`];
    if (max !== undefined && rate > max) return [`${found}, over the maximum of ${max}`];
    return [];
  });
}

/** Commits that changed or deleted a file after it was added. Needs the full history. */
export function rewrites(repo: string, path: string): string[] {
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  if (git('rev-parse', '--is-shallow-repository') === 'true') {
    throw new Error('The history is shallow, so rewrites of the held-out set cannot be ruled out.');
  }
  return git('log', '--diff-filter=MD', '--format=%h', '--', path).split('\n').filter(Boolean);
}
