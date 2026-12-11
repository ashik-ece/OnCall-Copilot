// The API's rows. Times arrive as ISO strings.
export type TraceRow = {
  id: string;
  started_at: string;
  source: string;
  user_id: string;
  question: string;
  status: string;
  duration_ms: number | null;
  cost_usd: number | null;
  model: string;
  steps: number;
  verified: boolean | null;
  repaired: boolean;
  failed: boolean;
  slow: boolean;
};

export type Verdict = {
  ok: boolean;
  repaired: boolean;
  citations: { call_id: string; item_id: string; ok: boolean }[];
  failures: { kind: string; value?: string }[];
};

export type Trace = {
  id: string;
  started_at: string;
  source: string;
  user_id: string;
  question: string;
  status: string;
  error: string | null;
  duration_ms: number | null;
  first_status_ms: number | null;
  model: string;
  prompt_hash: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cost_usd: number | null;
  steps: number;
  answer: string | null;
  verdict: Verdict | null;
  citations: { call_id: string; item_id: string; description: string }[] | null;
};

export type Span = {
  seq: number;
  type: 'model' | 'tool' | 'verify';
  name: string;
  args: unknown;
  result: string | null;
  result_size: number | null;
  latency_ms: number;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_usd: number | null;
  error_code: string | null;
  is_retry: boolean;
  started_at: string;
};

export type Rate = { k: number; n: number; rate: number | null; low: number | null; high: number | null };

export type EvalSummary = {
  runId: string;
  startedAt: string;
  split: string;
  mode: string;
  model: string;
  promptHash: string;
  commit: string;
  datasetSha256: string;
  n: number;
  metrics: Record<string, Rate>;
  byCategory: Record<string, { n: number; correct: number; tool_selection: number }>;
  efficiency: {
    meanSteps: number | null;
    meanTokens: number | null;
    totalCostUsd: number | null;
    medianMs: number | null;
    p95Ms: number | null;
  };
};

export type EvalCaseResult = {
  id: string;
  category: string;
  question: string;
  status: string;
  answer: string;
  traceId: string;
  score: { correct: boolean; problems: string[] };
};

export type EvalRun = EvalSummary & { cases: EvalCaseResult[] };

export type Stats = {
  requests: number;
  median_ms: number | null;
  p95_ms: number | null;
  median_first_status_ms: number | null;
  avg_cost_usd: number | null;
  total_cost_usd: number | null;
  tool_calls: number;
  tool_error_rate: number | null;
  retry_rate: number | null;
};
