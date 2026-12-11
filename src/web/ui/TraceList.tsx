import { useState } from 'react';
import { useData } from './api.ts';
import { Badge, StatusBadge } from './Badge.tsx';
import { ms, percent, usd, when } from './format.ts';
import { Problem } from './Problem.tsx';
import type { Stats, TraceRow } from './types.ts';

const FAILED_STATUSES = ['error', 'unverified', 'budget_exceeded', 'refused'];

const FILTERS = [
  ['all', 'All'],
  ['failed', 'Failed'],
  ['slow', 'Slow'],
] as const;

function Tiles({ stats }: { stats: Stats }) {
  const tiles: [string, string][] = [
    ['Requests', stats.requests.toLocaleString()],
    ['Median latency', ms(stats.median_ms)],
    ['p95 latency', ms(stats.p95_ms)],
    ['Median first status', ms(stats.median_first_status_ms)],
    ['Cost per question', usd(stats.avg_cost_usd)],
    ['Tool error rate', percent(stats.tool_error_rate)],
    ['Retry rate', percent(stats.retry_rate)],
  ];
  return (
    <dl className="tiles">
      {tiles.map(([label, value]) => (
        <div key={label} className="tile">
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function TraceList() {
  const [filter, setFilter] = useState<(typeof FILTERS)[number][0]>('all');
  const list = useData<{ traces: TraceRow[]; slow_ms: number }>(`/api/traces?filter=${filter}`);
  const stats = useData<Stats>('/api/stats');
  const error = list.error ?? stats.error;
  const reload = () => {
    list.reload();
    stats.reload();
  };
  if (error) return <Problem error={error} retry={reload} />;

  return (
    <>
      {stats.data && <Tiles stats={stats.data} />}
      <div className="filters" role="group" aria-label="Filter traces">
        {FILTERS.map(([value, label]) => (
          <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>
            {label}
          </button>
        ))}
        <button onClick={reload}>Refresh</button>
        {list.data && <span className="muted">Slow means {ms(list.data.slow_ms)} or more.</span>}
      </div>
      {!list.data ? (
        <p className="muted">Loading…</p>
      ) : list.data.traces.length === 0 ? (
        <p className="muted">
          {filter === 'all'
            ? 'No requests yet. Evaluation cases keep their own traces: open one from the Evaluation tab.'
            : 'No traces here yet.'}
        </p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Time</th>
              <th>Question</th>
              <th className="number">Latency</th>
              <th className="number">Cost</th>
              <th>Status</th>
              <th>Verdict</th>
            </tr>
          </thead>
          <tbody>
            {list.data.traces.map((trace) => (
              <tr key={trace.id}>
                <td className="nowrap">{when(trace.started_at)}</td>
                <td>
                  <a href={`#/trace/${trace.id}`}>{trace.question}</a>
                </td>
                <td className="number">
                  {ms(trace.duration_ms)}
                  {trace.slow && <Badge tone="warning">slow</Badge>}
                </td>
                <td className="number">{usd(trace.cost_usd)}</td>
                <td>
                  <StatusBadge status={trace.status} />
                  {trace.failed && !FAILED_STATUSES.includes(trace.status) && (
                    <Badge tone="warning">a call failed</Badge>
                  )}
                </td>
                <td>
                  {trace.verified === null ? (
                    '—'
                  ) : (
                    <Badge tone={trace.verified ? 'good' : 'critical'}>
                      {trace.verified ? (trace.repaired ? 'verified after repair' : 'verified') : 'rejected'}
                    </Badge>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
