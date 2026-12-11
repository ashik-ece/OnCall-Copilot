// npm run eval -- [--split dev|heldout] [--mode reference|replay|record|live|offline] [--case ID] [--blind-run]
// "offline" replays recordings if there are any, and otherwise plays the hand-written solutions.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { agentSchema, evalSchema, loadConfigOrExit } from '../config.ts';
import { createProvider } from '../providers/index.ts';
import { evalsPath, hasRecordings, loadCases, SPLITS, type Split } from './dataset.ts';
import { format } from './format.ts';
import { openHarness } from './harness.ts';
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
if (!SPLITS.includes(split)) stop(`--split must be one of ${SPLITS.join(', ')}.`);
const offline = (await hasRecordings(split)) ? 'replay' : 'reference';
const mode = (values.mode === 'offline' ? offline : values.mode) as Mode;
if (!MODES.includes(mode)) stop(`--mode must be one of ${MODES.join(', ')} or offline.`);
if (split === 'heldout' && mode === 'record')
  stop('The held-out set is never recorded: recordings invite tuning to it.');
if (split === 'heldout' && mode === 'live' && !values['blind-run']) {
  stop(
    'A live held-out run is the blind run. Do it once, with the prompt frozen, and pass --blind-run to confirm.',
  );
}

const config = loadConfigOrExit(evalSchema);
const live = mode === 'live' || mode === 'record' ? createProvider(loadConfigOrExit(agentSchema)) : undefined;

const { cases, hash } = await loadCases(split);
const chosen = values.case ? cases.filter((c) => c.id === values.case) : cases;
if (chosen.length === 0) stop(`There is no case ${values.case} in the ${split} set.`);

const harness = await openHarness(config);
try {
  const run = await runCases({
    ...harness.options,
    cases: chosen,
    split,
    mode,
    datasetHash: hash,
    live,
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
  await harness.close();
}
