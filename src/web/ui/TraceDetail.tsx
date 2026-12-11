// One request: what was answered, how it was verified, and every step on a timeline.
import { describeFailure, type Failure } from '../../agent/verifier.ts';
import { Badge, StatusBadge } from './Badge.tsx';
import { ms, pretty, usd, when } from './format.ts';
import type { Span, Trace } from './types.ts';

const TYPE_LABELS = { model: 'Model call', tool: 'Tool call', verify: 'Verification' } as const;

function Citations({ trace }: { trace: Trace }) {
  const { verdict } = trace;
  if (!verdict) return <p className="muted">No answer reached verification.</p>;
  const described = new Map(trace.citations?.map((c) => [`${c.call_id} ${c.item_id}`, c.description]));
  return (
    <>
      <p>
        {verdict.ok && verdict.citations.length === 0 ? (
          // Nothing was cited, so nothing was checked against data. Do not call that verified.
          <Badge tone="neutral">No claims to check: the answer says the evidence is insufficient</Badge>
        ) : (
          <Badge tone={verdict.ok ? 'good' : 'critical'}>
            {verdict.ok ? 'Answer verified' : 'Answer rejected'}
          </Badge>
        )}
        {verdict.repaired && <span className="muted"> after one repair attempt</span>}
      </p>
      <ul className="citations">
        {verdict.citations.map((citation) => (
          <li key={`${citation.call_id} ${citation.item_id}`}>
            <Badge tone={citation.ok ? 'good' : 'critical'}>{citation.ok ? 'found' : 'not found'}</Badge>
            <code>{citation.item_id}</code>
            <span className="muted">
              from {citation.call_id}
              {described.has(`${citation.call_id} ${citation.item_id}`) &&
                ` · ${described.get(`${citation.call_id} ${citation.item_id}`)}`}
            </span>
          </li>
        ))}
      </ul>
      {verdict.failures.length > 0 && (
        <ul className="failures">
          {verdict.failures.map((failure, index) => (
            <li key={index}>{describeFailure(failure as Failure)}</li>
          ))}
        </ul>
      )}
    </>
  );
}

function Timeline({ spans }: { spans: Span[] }) {
  if (spans.length === 0) return <p className="muted">No steps were recorded.</p>;
  const origin = Math.min(...spans.map((span) => Date.parse(span.started_at)));
  const offset = (span: Span) => Date.parse(span.started_at) - origin;
  const total = Math.max(1, ...spans.map((span) => offset(span) + span.latency_ms));

  return (
    <>
      <ul className="legend">
        {(['model', 'tool', 'verify'] as const).map((type) => (
          <li key={type}>
            <span className={`swatch ${type}`} />
            {TYPE_LABELS[type]}
          </li>
        ))}
        <li className="muted">0 to {ms(total)}</li>
      </ul>
      <ol className="timeline">
        {spans.map((span) => (
          <li key={span.seq} className={span.error_code ? 'errored' : undefined}>
            <details>
              <summary>
                <span className="span-name">
                  <span className={`swatch ${span.type}`} />
                  {span.name}
                  {span.is_retry && <span className="muted"> (retry)</span>}
                </span>
                <span className="track">
                  <span
                    className={`bar ${span.type}`}
                    style={{
                      left: `${(offset(span) / total) * 100}%`,
                      width: `${(span.latency_ms / total) * 100}%`,
                    }}
                  />
                  <span className="tip" role="tooltip">
                    {TYPE_LABELS[span.type]} · starts at {ms(offset(span))} · takes {ms(span.latency_ms)}
                  </span>
                </span>
                <span className="span-meta">
                  {ms(span.latency_ms)}
                  {span.error_code && <Badge tone="critical">{span.error_code}</Badge>}
                </span>
              </summary>
              <div className="span-body">
                {span.input_tokens !== null && (
                  <p className="muted">
                    {span.input_tokens} tokens in · {span.output_tokens} out · {usd(span.cost_usd)}
                  </p>
                )}
                {span.args !== null && (
                  <>
                    <h4>Arguments</h4>
                    <pre>{JSON.stringify(span.args, null, 2)}</pre>
                  </>
                )}
                {span.result !== null && (
                  <>
                    <h4>
                      Result
                      {(span.result_size ?? 0) > span.result.length &&
                        ` (first ${span.result.length} of ${span.result_size} characters)`}
                    </h4>
                    <pre>{pretty(span.result)}</pre>
                  </>
                )}
              </div>
            </details>
          </li>
        ))}
      </ol>
    </>
  );
}

export function TraceDetail({ trace, spans }: { trace: Trace; spans: Span[] }) {
  const facts: [string, string][] = [
    ['When', when(trace.started_at)],
    ['From', `${trace.user_id} via ${trace.source}`],
    ['Latency', ms(trace.duration_ms)],
    ['First status', ms(trace.first_status_ms)],
    ['Cost', usd(trace.cost_usd)],
    ['Tokens', `${trace.input_tokens} in · ${trace.output_tokens} out · ${trace.cache_read_tokens} cached`],
    ['Model', trace.model],
    ['Prompt', trace.prompt_hash],
    ['Trace', trace.id],
  ];
  return (
    <article>
      <p>
        <a href="#/">← All traces</a>
      </p>
      <h2>{trace.question}</h2>
      <p>
        <StatusBadge status={trace.status} />
      </p>
      <dl className="facts">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {trace.error && <p className="problem">{trace.error}</p>}
      <section>
        <h3>Answer shown to the user</h3>
        <p className="answer">{trace.answer ?? 'Nothing was shown.'}</p>
      </section>
      <section>
        <h3>Citations</h3>
        <Citations trace={trace} />
      </section>
      <section>
        <h3>Steps</h3>
        <Timeline spans={spans} />
      </section>
    </article>
  );
}
