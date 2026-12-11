import type { Db } from '../db/pool.ts';

export type Turn = { question: string; answer: string };

const HISTORY_TURNS = 4;
const HISTORY_CHARS = 1_500;

export function createSlackStore(db: Db) {
  return {
    /** False when this event was already handled. */
    async firstSight(eventId: string): Promise<boolean> {
      const { rowCount } = await db.query(
        'INSERT INTO processed_events (event_id) VALUES ($1) ON CONFLICT DO NOTHING',
        [eventId],
      );
      return rowCount === 1;
    },
    async forgetOldEvents(): Promise<void> {
      await db.query(`DELETE FROM processed_events WHERE received_at < now() - interval '1 day'`);
    },
    async history(channel: string, threadTs: string): Promise<Turn[]> {
      const { rows } = await db.query<Turn>(
        `SELECT question, left(answer, $4) AS answer FROM thread_turns
         WHERE channel = $1 AND thread_ts = $2 ORDER BY id DESC LIMIT $3`,
        [channel, threadTs, HISTORY_TURNS, HISTORY_CHARS],
      );
      return rows.reverse();
    },
    async addTurn(channel: string, threadTs: string, turn: Turn): Promise<void> {
      await db.query(
        'INSERT INTO thread_turns (channel, thread_ts, question, answer) VALUES ($1, $2, $3, $4)',
        [channel, threadTs, turn.question, turn.answer],
      );
    },
  };
}

export type SlackStore = ReturnType<typeof createSlackStore>;
