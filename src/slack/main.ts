// The Slack bot: npm run slack
import { App, LogLevel } from '@slack/bolt';
import { createAssistant } from '../agent/assistant.ts';
import { loadSystemPrompt } from '../agent/prompt.ts';
import { connectToolHost, stdioToolServer } from '../agent/tool-host.ts';
import { loadConfigOrExit, slackSchema } from '../config.ts';
import { createApprovalService } from '../approvals/service.ts';
import { createPool } from '../db/pool.ts';
import { createProvider } from '../providers/index.ts';
import { loadPrices } from '../providers/pricing.ts';
import { createLogger } from '../shared/log.ts';
import { createApprovalFlow, registerApprovals } from './approvals.ts';
import { createMessenger } from './messenger.ts';
import { createQuestionHandler } from './question.ts';
import { registerQuestions } from './register.ts';
import { createSlackStore } from './store.ts';

const log = createLogger('slack');
const config = loadConfigOrExit(slackSchema);

const db = createPool(config.DATABASE_URL);
const tools = await connectToolHost(
  stdioToolServer({
    MCP_DATABASE_URL: config.MCP_DATABASE_URL,
    SIM_NOW: config.SIM_NOW,
    TOOL_TIMEOUT_MS: process.env.TOOL_TIMEOUT_MS,
    ACTION_TTL_MINUTES: process.env.ACTION_TTL_MINUTES,
    FAULT_INJECT: process.env.FAULT_INJECT,
  }),
);
const assistant = createAssistant({
  provider: createProvider(config),
  tools,
  prompt: loadSystemPrompt(),
  prices: loadPrices(),
  now: config.SIM_NOW,
  limits: { maxSteps: config.MAX_STEPS, tokenBudget: config.TOKEN_BUDGET, wallClockMs: config.WALL_CLOCK_MS },
});

const app = new App({
  token: config.SLACK_BOT_TOKEN,
  appToken: config.SLACK_APP_TOKEN,
  socketMode: true,
  logLevel: LogLevel.WARN,
});
const store = createSlackStore(db);
await store.forgetOldEvents();

const messenger = createMessenger(app.client);
const approvals = createApprovalFlow({
  service: createApprovalService({
    db,
    simNow: config.SIM_NOW,
    allowSelfApproval: config.ALLOW_SELF_APPROVAL,
    log,
  }),
  messenger,
  webBaseUrl: config.WEB_BASE_URL,
  log,
});
registerApprovals(app, approvals, log);

registerQuestions(
  app,
  createQuestionHandler({
    assistant,
    messenger,
    afterAnswer: approvals.postCards,
    store,
    log,
    webBaseUrl: config.WEB_BASE_URL,
    maxConcurrent: config.MAX_CONCURRENT_REQUESTS,
  }),
  log,
);

await app.start();

// Approvals live in the database, so a restart loses none of them.
const sweep = () => void approvals.sweep().catch((error) => log.error('expiry sweep failed', { error }));
sweep();
setInterval(sweep, 30_000).unref();
const roster = await db.query('SELECT count(*)::int AS n FROM oncall_roster');
if (roster.rows[0].n === 0) {
  log.warn('the on-call roster is empty, so nobody can approve. Run: npm run db:roster -- <user id>');
}
log.info('connected to Slack over Socket Mode', { provider: config.PROVIDER, model: config.MODEL });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void Promise.allSettled([app.stop(), tools.close(), db.end()]).then(() => process.exit(0));
  });
}
