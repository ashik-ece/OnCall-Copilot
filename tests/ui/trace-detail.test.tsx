// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { TraceDetail } from '../../src/web/ui/TraceDetail.tsx';
import type { Span, Trace } from '../../src/web/ui/types.ts';

afterEach(cleanup);

const trace: Trace = {
  id: 'tr_1',
  started_at: '2026-11-20T12:00:00.000Z',
  source: 'slack',
  user_id: 'U1',
  question: 'why did checkout fail?',
  status: 'unverified',
  error: null,
  duration_ms: 4200,
  first_status_ms: 300,
  model: 'claude-opus-5-5',
  prompt_hash: 'abc123',
  input_tokens: 100,
  output_tokens: 20,
  cache_read_tokens: 5,
  cost_usd: 0.0123,
  steps: 3,
  answer: 'I could not verify my answer.',
  verdict: {
    ok: false,
    repaired: true,
    citations: [
      { call_id: 'c1', item_id: 'dep-1007', ok: true },
      { call_id: 'c9', item_id: 'dep-9999', ok: false },
    ],
    failures: [{ kind: 'unknown_call', value: 'c9' }],
  },
  citations: [{ call_id: 'c1', item_id: 'dep-1007', description: 'checkout-api v2.41.0' }],
};

const span = (seq: number, extra: Partial<Span>): Span => ({
  seq,
  type: 'tool',
  name: 'list_deploys',
  args: null,
  result: null,
  result_size: null,
  latency_ms: 100,
  input_tokens: null,
  output_tokens: null,
  cost_usd: null,
  error_code: null,
  is_retry: false,
  started_at: '2026-11-20T12:00:00.000Z',
  ...extra,
});

const spans = [
  span(1, { type: 'model', name: 'claude-opus-5-5', latency_ms: 1000, input_tokens: 100, output_tokens: 20 }),
  span(2, {
    started_at: '2026-11-20T12:00:01.000Z',
    latency_ms: 3000,
    error_code: 'timeout',
    args: { service: 'checkout-api' },
    result: '{"code":"timeout"}',
    result_size: 18,
  }),
  span(3, { type: 'verify', name: 'verify_answer', latency_ms: 0, started_at: '2026-11-20T12:00:04.000Z' }),
];

describe('trace detail', () => {
  it('draws every step in order, placed and sized by time', () => {
    const { container } = render(<TraceDetail trace={trace} spans={spans} />);
    const rows = container.querySelectorAll('.timeline > li');
    expect([...rows].map((row) => row.querySelector('.span-name')!.textContent)).toEqual([
      'claude-opus-5-5',
      'list_deploys',
      'verify_answer',
    ]);
    expect(rows[1].querySelector<HTMLElement>('.bar')!.style).toMatchObject({ left: '25%', width: '75%' });
  });

  it('flags the failed step with its error and shows arguments and result', () => {
    const { container } = render(<TraceDetail trace={trace} spans={spans} />);
    const errored = container.querySelectorAll('.timeline > li.errored');
    expect(errored).toHaveLength(1);
    const row = within(errored[0] as HTMLElement);
    expect(row.getByText('timeout', { selector: '.badge' })).toBeTruthy();
    expect(errored[0].textContent).toContain('"service": "checkout-api"');
    expect(errored[0].textContent).toContain('"code": "timeout"');
  });

  it('shows the verdict and each citation with its result', () => {
    render(<TraceDetail trace={trace} spans={spans} />);
    expect(screen.getByText('Answer rejected')).toBeTruthy();
    const good = screen.getByText('dep-1007').closest('li')!;
    expect(good.textContent).toContain('found');
    expect(good.textContent).toContain('checkout-api v2.41.0');
    expect(screen.getByText('dep-9999').closest('li')!.textContent).toContain('not found');
    expect(screen.getByText('there is no successful tool call "c9"')).toBeTruthy();
  });

  it('does not call an answer verified when there was nothing to check', () => {
    const insufficient = { ...trace, verdict: { ok: true, repaired: false, citations: [], failures: [] } };
    render(<TraceDetail trace={insufficient} spans={spans} />);
    expect(screen.queryByText('Answer verified')).toBeNull();
    expect(screen.getByText(/No claims to check/)).toBeTruthy();
  });

  it('copes with a request that never produced an answer', () => {
    const failed = { ...trace, status: 'error', answer: null, verdict: null, error: 'connection lost' };
    render(<TraceDetail trace={failed} spans={[]} />);
    expect(screen.getByText('Nothing was shown.')).toBeTruthy();
    expect(screen.getByText('connection lost')).toBeTruthy();
    expect(screen.getByText('No steps were recorded.')).toBeTruthy();
  });
});
