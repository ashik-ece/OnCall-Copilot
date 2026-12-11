// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { EvalRunView } from '../../src/web/ui/EvalRunView.tsx';
import type { EvalCaseResult, EvalRun } from '../../src/web/ui/types.ts';

afterEach(cleanup);

const testCase = (id: string, problems: string[]): EvalCaseResult => ({
  id,
  category: 'single_lookup',
  question: `question ${id}`,
  status: 'answered',
  answer: 'a',
  traceId: `tr_eval_${id}`,
  score: { correct: problems.length === 0, problems },
});

const run: EvalRun = {
  runId: '20261120120000000-dev-live',
  startedAt: '2026-11-20T12:00:00.000Z',
  split: 'dev',
  mode: 'live',
  model: 'claude-opus-5-5',
  promptHash: 'abc123',
  commit: `${'a'.repeat(40)}+dirty`,
  datasetSha256: 'f'.repeat(64),
  n: 2,
  metrics: { correctness: { k: 1, n: 2, rate: 0.5, low: 0.095, high: 0.905 } },
  byCategory: { single_lookup: { n: 2, correct: 1, tool_selection: 2 } },
  efficiency: { meanSteps: 2, meanTokens: 900, totalCostUsd: 0.02, medianMs: 800, p95Ms: 1200 },
  cases: [testCase('s-d01', []), testCase('s-d02', ['did not call list_deploys'])],
};

describe('EvalRunView', () => {
  it('shows counts with their interval, and says the run came from uncommitted code', () => {
    render(<EvalRunView run={run} />);
    const row = screen.getByRole('row', { name: /Answer correctness/ });
    expect(within(row).getByText('1/2')).toBeTruthy();
    expect(within(row).getByText('50.0%')).toBeTruthy();
    expect(within(row).getByText('9.5% – 90.5%')).toBeTruthy();
    expect(screen.getByText('aaaaaaa+dirty')).toBeTruthy();
    expect(screen.queryByText(/says nothing about/)).toBeNull();
  });

  it('narrows the cases to those with problems', () => {
    render(<EvalRunView run={run} />);
    expect(screen.getByText('question s-d01')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'With problems 1' }));
    expect(screen.queryByText('question s-d01')).toBeNull();
    expect(screen.getByText('did not call list_deploys')).toBeTruthy();
  });

  it('warns that a reference run says nothing about a model', () => {
    render(<EvalRunView run={{ ...run, mode: 'reference' }} />);
    expect(screen.getByText(/says nothing about/)).toBeTruthy();
  });
});
