// Runs a set of cases through the real agent, tools and verifier, and scores each one.
import { join } from 'node:path';
import { createAssistant } from '../agent/assistant.ts';
import type { AgentLimits } from '../agent/loop.ts';
import type { ToolHost } from '../agent/tool-host.ts';
import type { PriceTable } from '../providers/pricing.ts';
import type { Provider } from '../providers/types.ts';
import type { Tracer } from '../tracing/tracer.ts';
import type { EvalCase, Split } from './dataset.ts';
import {
  recordingProvider,
  referenceProvider,
  ReplayMiss,
  replayProvider,
  type Requested,
} from './providers.ts';
import { byCategory, efficiency, metrics, type CaseOutcome } from './report.ts';
import { score } from './scorers.ts';

export const MODES = ['reference', 'replay', 'record', 'live'] as const;
export type Mode = (typeof MODES)[number];

export type RunOptions = {
  cases: EvalCase[];
  split: Split;
  mode: Mode;
  datasetHash: string;
  tools: ToolHost;
  prompt: { text: string; hash: string };
  prices: PriceTable;
  now: string;
  recordingsDir: string;
  commit: string;
  requested: Requested;
  /** Required for live and record. */
  live?: Provider;
  limits?: Partial<AgentLimits>;
  tracer?: Tracer;
  onCase?: (outcome: CaseOutcome) => void;
};

export async function runCases(options: RunOptions) {
  const { mode, split } = options;
  const startedAt = new Date();
  const runId = `${startedAt.toISOString().replace(/\D/g, '').slice(0, 17)}-${split}-${mode}`;
  const outcomes: CaseOutcome[] = [];
  let model = '';

  for (const test of options.cases) {
    const file = join(options.recordingsDir, split, `${test.id}.json`);
    const recorder = mode === 'record' ? recordingProvider(options.live!, file, options.requested) : null;
    const provider =
      recorder ??
      (mode === 'reference'
        ? referenceProvider(test)
        : mode === 'replay'
          ? await replayProvider(file, options.requested)
          : options.live!);

    // The agent turns a provider failure into an "error" answer. A replay miss must not be scored: it stops the run.
    let miss: ReplayMiss | undefined;
    const watched: Provider = {
      name: provider.name,
      model: provider.model,
      complete: (request, opts) =>
        provider.complete(request, opts).catch((error: unknown) => {
          if (error instanceof ReplayMiss) miss = error;
          throw error;
        }),
    };
    const assistant = createAssistant({ ...options, provider: watched });
    const traceId = `tr_eval_${runId.slice(0, 17)}_${test.id.replace('-', '_')}`;
    const began = Date.now();
    const result = await assistant.ask({
      question: test.question,
      requester: 'U_EVAL',
      traceId,
      source: 'eval',
    });
    if (miss) throw new ReplayMiss(`${test.id}: ${miss.message}`);
    // A recording of a failed model call would replay the failure forever.
    if (recorder && result.status === 'error') throw new Error(`${test.id}: the model could not be reached.`);
    await recorder?.save();
    model = result.model;

    const { usage } = result;
    const outcome: CaseOutcome = {
      id: test.id,
      category: test.category,
      question: test.question,
      status: result.status,
      answer: result.answer,
      score: score(test, result),
      calls: result.calls.map(({ name, input, ok }) => ({ name, input, ok })),
      steps: result.steps,
      tokens: usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens,
      costUsd: result.costUsd,
      latencyMs: Date.now() - began,
      traceId,
    };
    outcomes.push(outcome);
    options.onCase?.(outcome);
  }

  return {
    runId,
    startedAt: startedAt.toISOString(),
    split,
    mode,
    model,
    promptHash: options.prompt.hash,
    commit: options.commit,
    datasetSha256: options.datasetHash,
    n: outcomes.length,
    metrics: metrics(outcomes),
    byCategory: byCategory(outcomes),
    efficiency: efficiency(outcomes),
    cases: outcomes,
  };
}

export type Run = Awaited<ReturnType<typeof runCases>>;
