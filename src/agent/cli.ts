// Terminal harness: npm run ask -- "why did checkout-api fail on 17 November?"
// Prints the answer, the verifier's verdict and the trace as JSON.
import { randomUUID } from 'node:crypto';
import { agentSchema, loadConfigOrExit } from '../config.ts';
import { createProvider } from '../providers/index.ts';
import { loadPrices } from '../providers/pricing.ts';
import { runAgent, type Span } from './loop.ts';
import { loadSystemPrompt } from './prompt.ts';
import { connectToolHost, stdioToolServer } from './tool-host.ts';

const question = process.argv.slice(2).join(' ').trim();
if (!question) {
  console.error('Usage: npm run ask -- "<question>"');
  process.exit(1);
}

const config = loadConfigOrExit(agentSchema);
const prompt = loadSystemPrompt();
const tools = await connectToolHost(stdioToolServer({ MCP_DATABASE_URL: config.MCP_DATABASE_URL }));
const traceId = `tr_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
const spans: Span[] = [];

try {
  const result = await runAgent(
    {
      provider: createProvider(config),
      tools,
      systemPrompt: prompt.text,
      prices: loadPrices(),
      limits: {
        maxSteps: config.MAX_STEPS,
        tokenBudget: config.TOKEN_BUDGET,
        wallClockMs: config.WALL_CLOCK_MS,
      },
      onSpan: (span) => void spans.push(span),
      onStatus: (name) => console.error(`… ${name}`),
    },
    { question, requester: 'cli', traceId, now: config.SIM_NOW },
  );
  console.log(`\n${result.answer}\n`);
  for (const [index, citation] of result.citations.entries()) {
    console.log(`  [${index + 1}] ${citation.item_id} (${citation.call_id})`);
  }
  console.log(`\nstatus: ${result.status}   verdict: ${JSON.stringify(result.verdict)}`);
  console.log(
    JSON.stringify(
      {
        traceId,
        model: result.model,
        promptHash: prompt.hash,
        steps: result.steps,
        usage: result.usage,
        costUsd: result.costUsd,
        spans,
      },
      null,
      2,
    ),
  );
} finally {
  await tools.close();
}
