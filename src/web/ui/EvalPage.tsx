import { useData } from './api.ts';
import { Problem } from './Problem.tsx';
import { EvalRunView } from './EvalRunView.tsx';
import { percent, when } from './format.ts';
import type { EvalRun, EvalSummary } from './types.ts';

function Selected({ runId }: { runId: string }) {
  const { data, error, reload } = useData<EvalRun>(`/api/evals/${runId}`);
  if (error) return <Problem error={error} retry={reload} />;
  return data ? <EvalRunView run={data} /> : <p className="muted">Loading…</p>;
}

export function EvalPage({ runId }: { runId?: string }) {
  const { data, error, reload } = useData<{ runs: EvalSummary[] }>('/api/evals');
  if (error) return <Problem error={error} retry={reload} />;
  if (!data) return <p className="muted">Loading…</p>;
  if (data.runs.length === 0) {
    return (
      <p className="muted">
        No evaluation runs yet. Run <code>npm run eval</code>, then refresh.
      </p>
    );
  }
  const selected = runId ?? data.runs[0].runId;
  return (
    <>
      <h3>Runs</h3>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>Started</th>
              <th>Set</th>
              <th>Mode</th>
              <th>Model</th>
              <th>Commit</th>
              <th className="number">Correct</th>
            </tr>
          </thead>
          <tbody>
            {data.runs.map((run) => (
              <tr key={run.runId} className={run.runId === selected ? 'selected' : undefined}>
                <td className="nowrap">
                  <a href={`#/eval/${run.runId}`} aria-current={run.runId === selected || undefined}>
                    {when(run.startedAt)}
                  </a>
                </td>
                <td>{run.split}</td>
                <td>{run.mode}</td>
                <td>{run.model}</td>
                <td>
                  <code>{run.commit.slice(0, 7)}</code>
                  {run.commit.endsWith('+dirty') && ' (uncommitted changes)'}
                </td>
                <td className="number">
                  {run.metrics.correctness.k}/{run.metrics.correctness.n} (
                  {percent(run.metrics.correctness.rate)})
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Selected key={selected} runId={selected} />
    </>
  );
}
