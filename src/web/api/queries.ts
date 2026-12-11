// Read-only queries behind the traces page.
import type { Db } from '../../db/pool.ts';

export type TraceFilter = { failed?: boolean; slow?: boolean; status?: string; limit: number };

// A request "failed" if it did not end well, or if any model or tool call inside it did not.
const FAILED = `(t.status IN ('error', 'unverified', 'budget_exceeded', 'refused')
  OR EXISTS (SELECT 1 FROM spans s WHERE s.trace_id = t.id AND s.type <> 'verify' AND s.error_code IS NOT NULL))`;

// Evaluation runs store traces too, 80 at a time. They stay out of the list and the totals, so those
// describe requests people made; each one is still reachable by ID from its evaluation case.

export async function listTraces(db: Db, filter: TraceFilter, slowMs: number) {
  const { rows } = await db.query(
    `SELECT t.id, t.started_at, t.source, t.user_id, left(t.question, 300) AS question, t.status, t.duration_ms,
            t.cost_usd, t.model, t.steps, (t.verdict->>'ok')::boolean AS verified,
            coalesce((t.verdict->>'repaired')::boolean, false) AS repaired,
            ${FAILED} AS failed, coalesce(t.duration_ms >= $1, false) AS slow
     FROM traces t
     WHERE t.source <> 'eval'
       AND ($2::boolean IS NOT TRUE OR ${FAILED})
       AND ($3::boolean IS NOT TRUE OR t.duration_ms >= $1)
       AND ($4::text IS NULL OR t.status = $4)
     ORDER BY t.started_at DESC, t.id DESC LIMIT $5`,
    [slowMs, filter.failed ?? false, filter.slow ?? false, filter.status ?? null, filter.limit],
  );
  return rows;
}

export async function getTrace(db: Db, id: string) {
  const { rows } = await db.query('SELECT * FROM traces WHERE id = $1', [id]);
  if (!rows[0]) return null;
  const spans = await db.query('SELECT * FROM spans WHERE trace_id = $1 ORDER BY seq', [id]);
  return { trace: rows[0], spans: spans.rows };
}

const rate = (part: number, whole: number) => (whole ? part / whole : null);

export async function getStats(db: Db) {
  const requests = await db.query(
    `SELECT count(*)::int AS requests,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) AS median_ms,
            percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_ms,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY first_status_ms) AS median_first_status_ms,
            avg(cost_usd) AS avg_cost_usd, sum(cost_usd) AS total_cost_usd
     FROM traces WHERE status <> 'running' AND source <> 'eval'`,
  );
  const spans = await db.query(
    `SELECT count(*) FILTER (WHERE type = 'tool')::int AS tool_calls,
            count(*) FILTER (WHERE type = 'tool' AND error_code IS NOT NULL)::int AS tool_errors,
            count(*) FILTER (WHERE type <> 'verify')::int AS calls,
            count(*) FILTER (WHERE is_retry)::int AS retries
     FROM spans s JOIN traces t ON t.id = s.trace_id AND t.source <> 'eval'`,
  );
  const { tool_calls, tool_errors, calls, retries } = spans.rows[0];
  return {
    ...requests.rows[0],
    tool_calls,
    tool_error_rate: rate(tool_errors, tool_calls),
    retry_rate: rate(retries, calls),
  };
}
