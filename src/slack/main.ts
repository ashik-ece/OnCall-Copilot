// The Slack bot: npm run slack
import { App, LogLevel } from '@slack/bolt';
import { createAssistant } from '../agent/assistant.ts';
import { loadSystemPrompt } from '../agent/prompt.ts';
import { connectToolHost, stdioToolServer } from '../agent/tool-host.ts';
import { loadConfigOrExit, slackSchema } from '../config.ts';
import { createPool } from '../db/pool.ts';
import { createProvider } from '../providers/index.ts';
import { loadPrices } from '../providers/pricing.ts';
import { createLogger } from '../shared/log.ts';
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

registerQuestions(
  app,
  createQuestionHandler({
    assistant,
    messenger: createMessenger(app.client),
    store,
    log,
    webBaseUrl: config.WEB_BASE_URL,
    maxConcurrent: config.MAX_CONCURRENT_REQUESTS,
  }),
  log,
);

await app.start();
log.info('connected to Slack over Socket Mode', { provider: config.PROVIDER, model: config.MODEL });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void Promise.allSettled([app.stop(), tools.close(), db.end()]).then(() => process.exit(0));
  });
}
