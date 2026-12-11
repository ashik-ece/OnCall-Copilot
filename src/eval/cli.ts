// npm run eval -- [--split dev|heldout] [--mode reference|replay|record|live] [--case ID] [--blind-run]
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadSystemPrompt } from '../agent/prompt.ts';
import { connectToolHost, stdioToolServer } from '../agent/tool-host.ts';
import { agentSchema, evalSchema, loadConfigOrExit } from '../config.ts';
import { createPool } from '../db/pool.ts';
import { createProvider } from '../providers/index.ts';
import { loadPrices } from '../providers/pricing.ts';
import { createLogger } from '../shared/log.ts';
import { createTracer } from '../tracing/tracer.ts';
import { evalsPath, loadCases, SPLITS, type Split } from './dataset.ts';
import { format } from './format.ts';
import { ReplayMiss } from './providers.ts';
import { MODES, runCases, type Mode } from './runner.ts';

const { values } = parseArgs({
  options: {
    split: { type: 'string', default: 'dev' },
    mode: { type: 'string', default: 'reference' },
    case: { type: 'string' },
    'blind-run': { type: 'boolean', default: false },
  },
});

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

const split = values.split as Split;
const mode = values.mode as Mode;
if (!SPLITS.includes(split)) stop(`--split must be one of ${SPLITS.join(', ')}.`);
if (!MODES.includes(mode)) stop(`--mode must be one of ${MODES.join(', ')}.`);
if (split === 'heldout' && mode === 'record')
  stop('The held-out set is never recorded: recordings invite tuning to it.');
if (split === 'heldout' && mode === 'live' && !values['blind-run']) {
  stop(
    'A live held-out run is the blind run. Do it once, with the prompt frozen, and pass --blind-run to confirm.',
  );
}

const config = loadConfigOrExit(evalSchema);
const live = mode === 'live' || mode === 'record' ? createProvider(loadConfigOrExit(agentSchema)) : undefined;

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

const { cases, hash } = await loadCases(split);
const chosen = values.case ? cases.filter((c) => c.id === values.case) : cases;
if (chosen.length === 0) stop(`There is no case ${values.case} in the ${split} set.`);

const db = config.DATABASE_URL ? createPool(config.DATABASE_URL, 3) : null;
const tools = await connectToolHost(stdioToolServer({ MCP_DATABASE_URL: config.MCP_DATABASE_URL }));
try {
  const run = await runCases({
    cases: chosen,
    split,
    mode,
    datasetHash: hash,
    tools,
    live,
    prompt: loadSystemPrompt(),
    prices: loadPrices(),
    now: config.SIM_NOW,
    recordingsDir: evalsPath('recordings'),
    commit: commit(),
    limits: {
      maxSteps: config.MAX_STEPS,
      tokenBudget: config.TOKEN_BUDGET,
      wallClockMs: config.WALL_CLOCK_MS,
    },
    tracer: db ? createTracer(db, createLogger('eval')) : undefined,
    onCase: (c) => process.stderr.write(c.score.correct ? '.' : 'x'),
  });
  process.stderr.write('\n');

  const out = evalsPath('results');
  await mkdir(out, { recursive: true });
  const file = join(out, `${run.runId}.json`);
  await writeFile(file, `${JSON.stringify(run, null, 1)}\n`);
  console.log(`${format(run)}\n\nSaved to ${file}`);
} catch (error) {
  if (!(error instanceof ReplayMiss)) throw error;
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await tools.close();
  await db?.end();
}
