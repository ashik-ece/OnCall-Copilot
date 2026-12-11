import { describe, expect, it } from 'vitest';
import { generateMetrics } from '../../src/db/seed-data/metrics.ts';
import { loadRunbooks, parseRunbook } from '../../src/db/seed-data/runbooks.ts';

describe('seed data', () => {
  it('is the same every time', () => {
    expect(generateMetrics()).toEqual(generateMetrics());
    expect(generateMetrics(1).value).not.toEqual(generateMetrics(2).value);
  });

  it('has 8 to 10 runbooks with unique, stable section IDs', async () => {
    const runbooks = await loadRunbooks();
    expect(runbooks.length).toBeGreaterThanOrEqual(8);
    expect(runbooks.length).toBeLessThanOrEqual(10);
    const ids = runbooks.flatMap((runbook) => runbook.sections.map((section) => section.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('refuses a section without an anchor', () => {
    expect(() => parseRunbook('---\nid: rb-x\ntitle: X\n---\n## No anchor\ntext\n', 'x.md')).toThrow(
      /anchor/,
    );
  });
});
