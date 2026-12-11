import { describe, expect, it } from 'vitest';
import type { Submission } from '../../src/agent/submit-answer.ts';
import { extractFacts, verify, type EvidenceCall } from '../../src/agent/verifier.ts';

const metric = {
  item_id: 'metric:checkout-api:error_rate:20261117T1300Z-20261117T1600Z',
  service: 'checkout-api',
  from: '2026-11-17T13:00:00Z',
  summary: { max: 9.43, max_at: '2026-11-17T14:25:00Z', avg: 1234 },
};
const deploys = {
  item_id: 'deploys:checkout-api:start-now',
  total_matching: 2,
  deploys: [
    {
      item_id: 'dep-1007',
      version: 'v2.41.0',
      deployed_at: '2026-11-17T14:05:00Z',
      summary: 'New tax library',
    },
    { item_id: 'dep-1002', version: 'v2.40.3', deployed_at: '2026-11-14T11:20:00Z', summary: 'Rounding fix' },
  ],
};
const calls: EvidenceCall[] = [
  { callId: 'c1', ok: true, result: metric },
  { callId: 'c2', ok: true, result: deploys },
  { callId: 'c3', ok: false, result: { error: { code: 'timeout' } } },
];
const NOW = '2026-11-20T12:00:00Z';

const check = (answer: string, extra: Partial<Submission> = {}, question = 'why did checkout fail?') =>
  verify(
    {
      answer,
      citations: [
        { call_id: 'c1', item_id: metric.item_id },
        { call_id: 'c2', item_id: 'dep-1007' },
      ],
      insufficient_evidence: false,
      ...extra,
    },
    calls,
    `${NOW}\n${question}`,
  );

const failed = (answer: string, extra: Partial<Submission> = {}, question?: string) =>
  check(answer, extra, question).failures.map((failure) =>
    'value' in failure ? failure.value : failure.kind,
  );

describe('verifier', () => {
  it('accepts an answer whose values are all in the cited items', () => {
    expect(
      check(
        'Error rate peaked at 9.43% at 14:25 on 17 November, after v2.41.0 (dep-1007) was deployed at 14:05.',
      ),
    ).toMatchObject({ ok: true, failures: [] });
  });

  it.each([
    ['thousands separators', 'The average was 1,234.'],
    ['correct rounding', 'It peaked at 9.4%.'],
    ['month-day order', 'It happened on November 17, 2026 at 14:25 UTC.'],
    ['ISO timestamps', 'The peak was at 2026-11-17T14:25:00Z.'],
    ['labels with digits', 'This sev2 pushed p95 up and produced 5xx errors.'],
    ['footnote and list markers', '1. dep-1007 deployed v2.41.0 [1]\n2. errors peaked at 9.43% [2]'],
  ])('accepts %s', (_name, answer) => {
    expect(failed(answer)).toEqual([]);
  });

  it.each([
    ['a wrong number', 'It peaked at 12.5%.', '12.5'],
    ['a wrong rounding', 'It peaked at 9.5%.', '9.5'],
    ['a computed ratio', 'That is 47 times the usual rate.', '47'],
    ['a wrong time', 'The peak was at 14:40.', '14:40'],
    ['a wrong date', 'This was on 18 November.', '11-18'],
    ['an invented version', 'Roll back to v2.39.0.', 'v2.39.0'],
    ['an ID from an item that was not cited', 'dep-1002 fixed rounding.', 'dep-1002'],
  ])('rejects %s', (_name, answer, value) => {
    expect(failed(answer)).toContain(value);
  });

  it('rejects fabricated and failed citations', () => {
    expect(failed('Errors rose.', { citations: [{ call_id: 'c9', item_id: 'dep-1007' }] })).toEqual(['c9']);
    expect(failed('Errors rose.', { citations: [{ call_id: 'c1', item_id: 'dep-9999' }] })).toEqual([
      'c1 dep-9999',
    ]);
    expect(failed('It timed out.', { citations: [{ call_id: 'c3', item_id: 'x' }] })).toEqual(['c3']);
  });

  it('requires a citation unless the answer says the evidence is insufficient', () => {
    expect(failed('Errors rose.', { citations: [] })).toEqual(['no_citations']);
    expect(failed('I cannot tell.', { citations: [], insufficient_evidence: true })).toEqual([]);
  });

  it('lets an answer repeat the question without treating that as evidence for a claim', () => {
    const question = 'What happened on 12 November at 10:00 over 30 days?';
    expect(
      failed(
        'I have no data for 30 days back to 12 November 10:00.',
        { citations: [], insufficient_evidence: true },
        question,
      ),
    ).toEqual([]);
    expect(failed('Yes, over those 30 days it rose.', {}, question)).toContain('30');
  });

  it('reads counts on a result as part of its items', () => {
    expect(
      failed('There were 2 deploys.', { citations: [{ call_id: 'c2', item_id: deploys.item_id }] }),
    ).toEqual([]);
  });

  it.each([
    'Errors declined 12% after the rollback.',
    'Latency decreased 40 ms.',
    'Maybe 3 deploys matter.',
    'It marked 2 hosts and separately 4 more.',
    'Only 5 may be affected.',
    'The sept 3rd party 8 novel 9 junction 4.',
  ])('does not read an ordinary word as a month: %s', (text) => {
    expect(extractFacts(text).dates.filter((date) => !date.endsWith('-09-03'))).toEqual([]);
  });

  it('still reads dates written with a month name', () => {
    const dates = extractFacts('Nov 20, 3 December, Sept 5, May 7, 2 May, mar. 4').dates;
    expect(dates.sort()).toEqual(['*-03-04', '*-05-02', '*-05-07', '*-09-05', '*-11-20', '*-12-03']);
  });

  it('checks a large number in brackets, which is not a footnote', () => {
    expect(extractFacts('see [1] and [500]').numbers).toEqual(['500']);
  });

  it('does not read digits inside identifiers as quantities', () => {
    expect(extractFacts('INC-101 and dep-1007 hit p95 on v2.41.0').numbers).toEqual([]);
  });
});
