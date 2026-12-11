import { afterAll, describe, expect, it } from 'vitest';
import { createPool } from '../../src/db/pool.ts';
import { createSlackStore } from '../../src/slack/store.ts';
import { APP_URL } from './env.ts';

const db = createPool(APP_URL, 2);
const store = createSlackStore(db);
afterAll(() => db.end());

describe('slack store', () => {
  it('lets each event through once, even delivered twice at the same moment', async () => {
    const results = await Promise.all([store.firstSight('Ev1'), store.firstSight('Ev1')]);
    expect(results.sort()).toEqual([false, true]);
  });

  it('returns a bounded, ordered history for one thread', async () => {
    for (let i = 1; i <= 6; i++)
      await store.addTurn('C1', '1.0', { question: `q${i}`, answer: 'a'.repeat(2_000) });
    await store.addTurn('C1', '2.0', { question: 'other', answer: 'x' });
    const history = await store.history('C1', '1.0');
    expect(history.map((turn) => turn.question)).toEqual(['q3', 'q4', 'q5', 'q6']);
    expect(history[0].answer).toHaveLength(1_500);
  });
});
