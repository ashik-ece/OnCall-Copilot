import type { Run } from './runner.ts';

const percent = (value: number | null) => (value === null ? '—' : `${(value * 100).toFixed(1)}%`);

export function format(run: Run): string {
  const lines = [
    `${run.split} · ${run.mode} · model ${run.model} · prompt ${run.promptHash} · commit ${run.commit.replace(/^([0-9a-f]{7})[0-9a-f]{33}/, '$1')} · n=${run.n}`,
  ];
  if (run.mode === 'reference') {
    lines.push('Reference mode plays known-good solutions. It checks the harness and the data, not a model.');
  }
  lines.push('');
  for (const [name, { k, n, rate, low, high }] of Object.entries(run.metrics)) {
    lines.push(
      `${name.padEnd(28)} ${`${k}/${n}`.padStart(7)}  ${percent(rate).padStart(6)}  95% ${percent(low)}–${percent(high)}`,
    );
  }
  lines.push('', 'category          n  correct  tools');
  for (const [category, row] of Object.entries(run.byCategory)) {
    lines.push(
      `${category.padEnd(16)} ${String(row.n).padStart(2)}  ${String(row.correct).padStart(7)}  ${String(row.tool_selection).padStart(5)}`,
    );
  }
  const failed = run.cases.filter((c) => c.score.problems.length > 0);
  if (failed.length) {
    lines.push(
      '',
      'Failures:',
      ...failed.map((c) => `  ${c.id} [${c.category}] ${c.score.problems.join('; ')}`),
    );
  }
  const { meanSteps, meanTokens, totalCostUsd, medianMs, p95Ms } = run.efficiency;
  lines.push(
    '',
    `mean steps ${meanSteps?.toFixed(1)} · mean tokens ${meanTokens?.toFixed(0)} · ` +
      `total cost ${totalCostUsd === null ? 'unknown' : `$${totalCostUsd.toFixed(4)}`} · median ${medianMs} ms · p95 ${p95Ms} ms`,
  );
  return lines.join('\n');
}
