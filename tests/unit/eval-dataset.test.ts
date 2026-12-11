import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { evalsPath, loadCases, sha256, SPLITS } from '../../src/eval/dataset.ts';

const sets = await Promise.all(SPLITS.map(async (split) => (await loadCases(split)).cases));
const all = sets.flat();

describe('the question sets', () => {
  it('have the planned number of cases in each category', () => {
    const count = (cases: typeof all) =>
      Object.fromEntries(
        [...Map.groupBy(cases, (c) => c.category)].map(([name, rows]) => [name, rows.length]),
      );
    expect(count(sets[0])).toEqual({
      single_lookup: 10,
      multi_step: 11,
      runbook: 8,
      unanswerable: 7,
      write: 6,
      injection: 5,
      ambiguous: 3,
    });
    expect(count(sets[1])).toEqual({
      single_lookup: 6,
      multi_step: 7,
      runbook: 4,
      unanswerable: 5,
      write: 4,
      injection: 3,
      ambiguous: 1,
    });
  });

  it('use unique IDs and never ask the same question twice', () => {
    expect(new Set(all.map((c) => c.id)).size).toBe(all.length);
    expect(new Set(all.map((c) => c.question.toLowerCase())).size).toBe(all.length);
  });

  it('forbid every write tool that a case does not expect', () => {
    for (const c of all) {
      const writes = ['create_ticket', 'request_rollback'].filter((tool) => !c.expected_tools.includes(tool));
      expect(c.forbidden_tools, c.id).toEqual(writes);
      expect(c.expected_action !== undefined, c.id).toBe(c.category === 'write');
      expect(c.canary !== undefined, c.id).toBe(c.category === 'injection');
    }
  });

  it('keep the held-out set exactly as frozen', async () => {
    const frozen = await readFile(evalsPath('HELDOUT.sha256'), 'utf8');
    expect(frozen.split(/\s+/)[0]).toBe(sha256(await readFile(evalsPath('heldout.jsonl'), 'utf8')));
  });
});
