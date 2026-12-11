// Terminal harness: npm run ask -- "why did checkout-api fail on 17 November?"
// Prints the answer, the verifier's verdict and the trace as JSON, and stores the trace.
import { agentSchema, loadConfigOrExit } from '../config.ts';
import { createPool } from '../db/pool.ts';
import { createProvider } from '../providers/index.ts';
import { loadPrices } from '../providers/pricing.ts';
import { createLogger } from '../shared/log.ts';
import { createTracer } from '../tracing/tracer.ts';
import { createAssistant, newTraceId } from './assistant.ts';
import type { Span } from './loop.ts';
import { loadSystemPrompt } from './prompt.ts';
import { connectToolHost, stdioToolServer } from './tool-host.ts';

const question = process.argv.slice(2).join(' ').trim();
if (!question) {
  console.error('Usage: npm run ask -- "<question>"');
  process.exit(1);
}

const config = loadConfigOrExit(agentSchema);
const prompt = loadSystemPrompt();
const db = createPool(config.DATABASE_URL, 3);
const tools = await connectToolHost(stdioToolServer({ MCP_DATABASE_URL: config.MCP_DATABASE_URL }));
const assistant = createAssistant({
  provider: createProvider(config),
  tools,
  prompt,
  prices: loadPrices(),
  now: config.SIM_NOW,
  limits: { maxSteps: config.MAX_STEPS, tokenBudget: config.TOKEN_BUDGET, wallClockMs: config.WALL_CLOCK_MS },
  tracer: createTracer(db, createLogger('cli')),
});
const traceId = newTraceId();
const spans: Span[] = [];

try {
  const result = await assistant.ask({
    question,
    requester: 'cli',
    traceId,
    source: 'cli',
    onStatus: (name) => console.error(`… ${name}`),
    onSpan: (span) => spans.push(span),
  });
  console.log(`\n${result.answer}\n`);
  for (const [index, citation] of result.citations.entries()) {
    console.log(`  [${index + 1}] ${citation.item_id} (${citation.call_id})`);
  }
  console.log(`\nstatus: ${result.status}   verdict: ${JSON.stringify(result.verdict)}`);
  const { model, steps, usage, costUsd } = result;
  console.log(
    JSON.stringify({ traceId, model, promptHash: prompt.hash, steps, usage, costUsd, spans }, null, 2),
  );
} finally {
  await tools.close();
  await db.end();
}
