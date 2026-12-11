// Usage: npm run db:roster -- U0123ABC [U0456DEF ...]
import { z } from 'zod';
import { loadConfigOrExit } from '../config.ts';
import { createPool } from './pool.ts';

const config = loadConfigOrExit(z.object({ DATABASE_URL: z.string() }));
const ids = process.argv.slice(2);
if (ids.length === 0 || !ids.every((id) => /^[UW][A-Z0-9_]+$/.test(id))) {
  console.error('Usage: npm run db:roster -- <slack user id> [...]  (for example U0123ABC)');
  process.exit(1);
}
const pool = createPool(config.DATABASE_URL);
for (const id of ids) {
  await pool.query('INSERT INTO oncall_roster (slack_user_id) VALUES ($1) ON CONFLICT DO NOTHING', [id]);
}
const { rows } = await pool.query('SELECT slack_user_id FROM oncall_roster ORDER BY 1');
console.log(`On-call roster: ${rows.map((row) => row.slack_user_id).join(', ')}`);
await pool.end();
