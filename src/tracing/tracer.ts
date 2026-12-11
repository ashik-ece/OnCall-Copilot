// Writes what happened during a request. Secrets are removed and large payloads cut
// before anything is stored, and a failure to record never fails the request itself.
import type { AgentResult, Span } from '../agent/loop.ts';
import type { Db } from '../db/pool.ts';
import type { Logger } from '../shared/log.ts';
import { redact, redactString } from '../shared/redact.ts';

export const MAX_ARGS_CHARS = 4_000;
export const MAX_RESULT_CHARS = 8_000;

export type TraceStart = {
  id: string;
  source: string;
  userId: string;
  channel?: string;
  threadTs?: string;
  question: string;
  model: string;
  promptHash: string;
  firstStatusMs?: number;
};

export type Recording = {
  span: (span: Span) => Promise<void>;
  finish: (result: AgentResult) => Promise<void>;
  fail: (error: unknown) => Promise<void>;
};

export type Tracer = { start: (trace: TraceStart) => Promise<Recording> };

// Postgres text cannot hold a NUL character.
const noNul = (text: string) => text.replaceAll('\u0000', '');
const clean = (text: string) => noNul(redactString(text));
// Redaction happens on each value before it is encoded. Pattern-matching the finished JSON
// could run across its quotes and leave something that no longer parses.
const serialize = (value: unknown) =>
  JSON.stringify(redact(value), (_key, item) => (typeof item === 'string' ? noNul(item) : item)) ?? 'null';

function payload(value: unknown) {
  if (value === undefined) return { text: null, size: null };
  const text = typeof value === 'string' ? clean(value) : serialize(value);
  return { text: text.slice(0, MAX_RESULT_CHARS), size: text.length };
}

function argumentsJson(value: unknown): string | null {
  if (value === undefined) return null;
  const text = serialize(value);
  if (text.length <= MAX_ARGS_CHARS) return text;
  return JSON.stringify({ truncated: true, size: text.length, preview: text.slice(0, MAX_ARGS_CHARS) });
}

export function createTracer(db: Db, log: Logger): Tracer {
  const safely = async (what: string, traceId: string, work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (error) {
      log.error(`could not record ${what}`, { traceId, error });
    }
  };

  return {
    async start(trace) {
      // Latency runs from when the message arrived, so it includes posting the status line.
      const startedAt = Date.now() - (trace.firstStatusMs ?? 0);
      let seq = 0;
      await safely('trace start', trace.id, () =>
        db.query(
          `INSERT INTO traces (id, source, user_id, channel, thread_ts, question, model, prompt_hash, first_status_ms)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            trace.id,
            trace.source,
            trace.userId,
            trace.channel,
            trace.threadTs,
            clean(trace.question),
            trace.model,
            trace.promptHash,
            trace.firstStatusMs,
          ],
        ),
      );

      return {
        async span(span) {
          // Numbered before any await, so parallel tool calls cannot collide.
          const number = ++seq;
          const result = payload(span.result);
          await safely('a span', trace.id, () =>
            db.query(
              `INSERT INTO spans (trace_id, seq, type, name, args, result, result_size, latency_ms,
                                  input_tokens, output_tokens, cost_usd, error_code, is_retry, started_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
              [
                trace.id,
                number,
                span.type,
                clean(span.name).slice(0, 100),
                argumentsJson(span.args),
                result.text,
                result.size,
                Math.round(span.latencyMs),
                span.inputTokens,
                span.outputTokens,
                span.costUsd,
                span.errorCode,
                span.isRetry ?? false,
                span.startedAt,
              ],
            ),
          );
        },

        async finish(result) {
          const { usage } = result;
          await safely('trace end', trace.id, () =>
            db.query(
              `UPDATE traces SET status = $2, finished_at = now(), duration_ms = $3, model = $4, input_tokens = $5,
                 output_tokens = $6, cache_read_tokens = $7, cost_usd = $8, steps = $9, answer = $10, verdict = $11,
                 citations = $12
               WHERE id = $1`,
              [
                trace.id,
                result.status,
                Date.now() - startedAt,
                result.model,
                usage.inputTokens + usage.cacheWriteTokens,
                usage.outputTokens,
                usage.cacheReadTokens,
                result.costUsd,
                result.steps,
                clean(result.answer),
                result.verdict &&
                  serialize({
                    ...result.verdict,
                    repaired: result.repaired,
                    firstVerdict: result.firstVerdict,
                  }),
                serialize(result.citations),
              ],
            ),
          );
        },

        async fail(error) {
          await safely('a failed trace', trace.id, () =>
            db.query(
              `UPDATE traces SET status = 'error', finished_at = now(), duration_ms = $2, error = $3 WHERE id = $1`,
              [
                trace.id,
                Date.now() - startedAt,
                clean(error instanceof Error ? error.message : String(error)),
              ],
            ),
          );
        },
      };
    },
  };
}
