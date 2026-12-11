// One command: create roles, apply migrations, load the synthetic world.
import { dbSetupSchema, loadConfigOrExit } from '../config.ts';
import { createLogger } from '../shared/log.ts';
import { migrate } from './migrate.ts';
import { seed } from './seed.ts';

const log = createLogger('db-setup');
const config = loadConfigOrExit(dbSetupSchema);

const applied = await migrate({
  admin: config.ADMIN_DATABASE_URL,
  app: config.DATABASE_URL,
  mcp: config.MCP_DATABASE_URL,
});
log.info('migrations applied', { applied });
const counts = await seed(config.ADMIN_DATABASE_URL, config.ONCALL_SLACK_USER_IDS.split(',').filter(Boolean));
log.info('seeded', counts);
