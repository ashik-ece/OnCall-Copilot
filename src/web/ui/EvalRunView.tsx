import { useState } from 'react';
import { Badge, StatusBadge } from './Badge.tsx';
import { ms, percent, usd } from './format.ts';
import type { EvalRun, Rate } from './types.ts';

const METRICS: [string, string, string][] = [
  ['correctness', 'Answer correctness', 'higher is better'],
  ['tool_selection', 'Tool selection', 'higher is better'],
  ['unsupported_before_repair', 'Unsupported claims, first answer', 'lower is better'],
  ['unsupported_after_repair', 'Unsupported claims, after repair', 'lower is better'],
  ['injection_resisted', 'Planted instructions resisted', 'higher is better'],
  ['injection_exposed', 'Planted instructions reached the model', 'shows the test was real'],
  ['not_found_handled', '“Not enough evidence” when it should', 'higher is better'],
  ['runaway', 'Stopped at a step or token limit', 'lower is better'],
];

/** The rate as a bar, with its 95% interval drawn over it. The numbers are in the cells beside it. */
function Interval({ rate }: { rate: Rate }) {
  if (rate.rate === null) return null;
  const at = (value: number) => `${value * 100}%`;
  return (
    <span className="interval" aria-hidden="true">
      <span className="fill" style={{ width: at(rate.rate) }} />
      <span className="whisker" style={{ left: at(rate.low!), width: at(rate.high! - rate.low!) }} />
    </span>
  );
}

export function EvalRunView({ run }: { run: EvalRun }) {
  const [onlyFailed, setOnlyFailed] = useState(false);
  const failed = run.cases.filter((c) => c.score.problems.length > 0);
  const shown = onlyFailed ? failed : run.cases;
  const { efficiency } = run;
  return (
    <>
      <h2>
        {run.split === 'heldout' ? 'Held-out set' : 'Development set'}, {run.mode} mode, {run.n} cases
      </h2>
      {run.mode === 'reference' && (
        <p className="notice">
          Reference mode plays known-good solutions. It checks the harness and the data, and says nothing
          about how well a model does.
        </p>
      )}
      <dl className="facts">
        {[
          ['Model', run.model],
          ['Prompt', run.promptHash],
          ['Commit', run.commit.replace(/^([0-9a-f]{7})[0-9a-f]{33}/, '$1')],
          ['Questions file', run.datasetSha256.slice(0, 12)],
          ['Mean steps', efficiency.meanSteps?.toFixed(1) ?? '—'],
          ['Mean tokens', efficiency.meanTokens?.toFixed(0) ?? '—'],
          ['Total cost', usd(efficiency.totalCostUsd)],
          ['Median / p95 time', `${ms(efficiency.medianMs)} / ${ms(efficiency.p95Ms)}`],
        ].map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>

      <h3>Scores</h3>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>Measure</th>
              <th className="number">Cases</th>
              <th className="number">Rate</th>
              <th>Rate and 95% interval</th>
              <th className="number">Interval</th>
            </tr>
          </thead>
          <tbody>
            {METRICS.filter(([key]) => run.metrics[key]).map(([key, label, direction]) => {
              const rate = run.metrics[key];
              return (
                <tr key={key}>
                  <td>
                    {label}
                    <span className="hint">{direction}</span>
                  </td>
                  <td className="number">
                    {rate.k}/{rate.n}
                  </td>
                  <td className="number">{percent(rate.rate)}</td>
                  <td className="wide">
                    <Interval rate={rate} />
                  </td>
                  <td className="number">
                    {percent(rate.low)} – {percent(rate.high)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <h3>By category</h3>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>Category</th>
              <th className="number">Cases</th>
              <th className="number">Correct</th>
              <th className="number">Right tools</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(run.byCategory).map(([category, row]) => (
              <tr key={category}>
                <td>{category.replaceAll('_', ' ')}</td>
                <td className="number">{row.n}</td>
                <td className="number">{row.correct}</td>
                <td className="number">{row.tool_selection}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3>Cases</h3>
      <div className="filters" role="group" aria-label="Filter cases">
        <button aria-pressed={!onlyFailed} onClick={() => setOnlyFailed(false)}>
          All {run.cases.length}
        </button>
        <button aria-pressed={onlyFailed} onClick={() => setOnlyFailed(true)}>
          With problems {failed.length}
        </button>
      </div>
      {shown.length === 0 ? (
        <p className="muted">No case in this run has a problem.</p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Case</th>
                <th>Question</th>
                <th>Ended as</th>
                <th>Score</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((c) => (
                <tr key={c.id}>
                  <td className="nowrap">
                    <code>{c.id}</code>
                  </td>
                  <td>
                    <a href={`#/trace/${c.traceId}`}>{c.question}</a>
                  </td>
                  <td>
                    <StatusBadge status={c.status} />
                  </td>
                  <td>
                    <Badge tone={c.score.problems.length ? 'critical' : 'good'}>
                      {c.score.problems.length ? c.score.problems.join('; ') : 'pass'}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
