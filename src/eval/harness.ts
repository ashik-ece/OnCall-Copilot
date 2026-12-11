// What both the evaluation command and the CI gate need around a run.
import { execFileSync } from 'node:child_process';
import { loadSystemPrompt } from '../agent/prompt.ts';
import { connectToolHost, stdioToolServer } from '../agent/tool-host.ts';
import type { z } from 'zod';
import type { evalSchema } from '../config.ts';
import { createPool } from '../db/pool.ts';
import { loadPrices } from '../providers/pricing.ts';
import { createLogger } from '../shared/log.ts';
import { createTracer } from '../tracing/tracer.ts';
import { evalsPath } from './dataset.ts';

// "+dirty" marks a run of code that is not in any commit, so its numbers are not quoted as that commit's.
function commit(): string {
  try {
    const git = (...args: string[]) =>
      execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return git('rev-parse', 'HEAD') + (git('status', '--porcelain') ? '+dirty' : '');
  } catch {
    return process.env.GIT_COMMIT ?? 'unknown';
  }
}

export async function openHarness(config: z.infer<typeof evalSchema>) {
  const db = config.DATABASE_URL ? createPool(config.DATABASE_URL, 3) : null;
  const tools = await connectToolHost(stdioToolServer({ MCP_DATABASE_URL: config.MCP_DATABASE_URL }));
  return {
    /** The run options that do not depend on which cases are run, or how. */
    options: {
      tools,
      prompt: loadSystemPrompt(),
      prices: loadPrices(),
      now: config.SIM_NOW,
      recordingsDir: evalsPath('recordings'),
      commit: commit(),
      requested: { model: config.MODEL, effort: config.EFFORT },
      limits: {
        maxSteps: config.MAX_STEPS,
        tokenBudget: config.TOKEN_BUDGET,
        wallClockMs: config.WALL_CLOCK_MS,
      },
      tracer: db ? createTracer(db, createLogger('eval')) : undefined,
    },
    async close() {
      await tools.close();
      await db?.end();
    },
  };
}
