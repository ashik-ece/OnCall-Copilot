import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';

const MIGRATIONS = new URL('../../db/migrations/', import.meta.url);

/** Creates a runtime role from its connection URL, so no password is ever written in SQL. */
async function ensureRole(client: pg.Client, url: string, expected: string): Promise<void> {
  const { username, password } = new URL(url);
  if (username !== expected) throw new Error(`Expected the database user "${expected}", got "${username}".`);
  const exists = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [expected]);
  const verb = exists.rowCount ? 'ALTER' : 'CREATE';
  const { rows } = await client.query(
    `SELECT format('${verb} ROLE %I LOGIN PASSWORD %L', $1::text, $2::text) AS sql`,
    [expected, decodeURIComponent(password)],
  );
  await client.query(rows[0].sql);
}

export async function migrate(urls: { admin: string; app: string; mcp: string }): Promise<string[]> {
  const client = new pg.Client({ connectionString: urls.admin });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock(727274)');
    await ensureRole(client, urls.app, 'copilot_app');
    await ensureRole(client, urls.mcp, 'copilot_mcp');
    await client.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz DEFAULT now())',
    );
    const done = new Set(
      (await client.query('SELECT name FROM schema_migrations')).rows.map((row) => row.name),
    );
    const applied: string[] = [];
    for (const name of (await readdir(MIGRATIONS)).filter((file) => file.endsWith('.sql')).sort()) {
      if (done.has(name)) continue;
      await client.query('BEGIN');
      await client.query(await readFile(new URL(name, MIGRATIONS), 'utf8'));
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
      await client.query('COMMIT');
      applied.push(name);
    }
    return applied;
  } finally {
    await client.end();
  }
}
