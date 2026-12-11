import pg from 'pg';
import { migrate } from '../../src/db/migrate.ts';
import { seed } from '../../src/db/seed.ts';
import { ADMIN_URL, APP_URL, MCP_URL, ONCALL, ONCALL_2 } from './env.ts';

async function run(url: string, work: (client: pg.Client) => Promise<unknown>) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await work(client);
  } finally {
    await client.end();
  }
}

export default async function setup() {
  const target = new URL(ADMIN_URL);
  const name = target.pathname.slice(1);
  // This drops the schema, so refuse to touch anything that is not clearly a test database.
  if (!/^[a-z0-9_]+_test$/.test(name))
    throw new Error(`Test database name must end in _test, got "${name}".`);

  const maintenance = new URL(ADMIN_URL);
  maintenance.pathname = '/postgres';
  await run(maintenance.toString(), async (client) => {
    const found = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (!found.rowCount) await client.query(`CREATE DATABASE ${name}`);
  });
  await run(ADMIN_URL, (client) => client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public'));
  await migrate({ admin: ADMIN_URL, app: APP_URL, mcp: MCP_URL });
  await seed(ADMIN_URL, [ONCALL, ONCALL_2]);
}
