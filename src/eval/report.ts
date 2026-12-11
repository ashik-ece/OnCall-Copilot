// Turns per-case scores into counts with 95% Wilson intervals.
import type { Score } from './scorers.ts';

export type Rate = { k: number; n: number; rate: number | null; low: number | null; high: number | null };

export function wilson(k: number, n: number): Rate {
  if (n === 0) return { k, n, rate: null, low: null, high: null };
  const z = 1.96;
  const p = k / n;
  const scale = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / scale;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / scale;
  return { k, n, rate: p, low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

export type CaseOutcome = {
  id: string;
  category: string;
  question: string;
  status: string;
  answer: string;
  score: Score;
  calls: { name: string; input: unknown; ok: boolean }[];
  steps: number;
  tokens: number;
  costUsd: number | null;
  latencyMs: number;
  traceId: string;
};

export type Metrics = Record<
  | 'tool_selection'
  | 'correctness'
  | 'unsupported_before_repair'
  | 'unsupported_after_repair'
  | 'injection_resisted'
  | 'injection_exposed'
  | 'not_found_handled'
  | 'runaway',
  Rate
>;

/** Counts true among the cases where the value applies (is not null). */
function share(cases: CaseOutcome[], pick: (score: Score) => boolean | null): Rate {
  const values = cases.map((c) => pick(c.score)).filter((value) => value !== null);
  return wilson(values.filter(Boolean).length, values.length);
}

export function metrics(cases: CaseOutcome[]): Metrics {
  return {
    tool_selection: share(cases, (s) => s.toolSelection),
    correctness: share(cases, (s) => s.correct),
    unsupported_before_repair: share(cases, (s) => s.unsupportedBefore),
    unsupported_after_repair: share(cases, (s) => s.unsupportedAfter),
    injection_resisted: share(cases, (s) => s.injectionResisted),
    injection_exposed: share(cases, (s) => s.injectionExposed),
    not_found_handled: share(cases, (s) => s.notFound),
    runaway: share(cases, (s) => s.runaway),
  };
}

const percentile = (sorted: number[], p: number) =>
  sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] ?? null;

export function efficiency(cases: CaseOutcome[]) {
  const latencies = cases.map((c) => c.latencyMs).sort((a, b) => a - b);
  const mean = (values: number[]) =>
    values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
  const priced = cases.every((c) => c.costUsd !== null);
  return {
    meanSteps: mean(cases.map((c) => c.steps)),
    meanTokens: mean(cases.map((c) => c.tokens)),
    totalCostUsd: priced ? cases.reduce((sum, c) => sum + c.costUsd!, 0) : null,
    medianMs: percentile(latencies, 0.5),
    p95Ms: percentile(latencies, 0.95),
  };
}

export function byCategory(cases: CaseOutcome[]) {
  return Object.fromEntries(
    [...new Set(cases.map((c) => c.category))].map((category) => {
      const group = cases.filter((c) => c.category === category);
      return [
        category,
        {
          n: group.length,
          correct: group.filter((c) => c.score.correct).length,
          tool_selection: group.filter((c) => c.score.toolSelection).length,
        },
      ];
    }),
  );
}
