// npm run eval:gate: what CI runs. It never calls a model.
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { evalSchema, loadConfigOrExit } from '../config.ts';
import { evalsPath, loadCases } from './dataset.ts';
import { format } from './format.ts';
import { openHarness } from './harness.ts';
import { ReplayMiss } from './providers.ts';
import { runCases } from './runner.ts';
import { below, rewrites, thresholdsSchema } from './thresholds.ts';

const config = loadConfigOrExit(evalSchema);
const thresholds = thresholdsSchema.parse(JSON.parse(await readFile(evalsPath('thresholds.json'), 'utf8')));
const problems: string[] = [];

// Loading checks the file against its hash. The history check stops both being changed together.
await loadCases('heldout');
const repo = fileURLToPath(new URL('../..', import.meta.url));
const changed = rewrites(repo, 'evals/HELDOUT.sha256');
if (changed.length) problems.push(`The held-out hash was rewritten in ${changed.join(', ')}.`);

const recordings = await readdir(evalsPath('recordings/dev')).catch(() => []);
const harness = await openHarness(config);
try {
  const { cases, hash } = await loadCases('dev');
  const run = (mode: 'reference' | 'replay') =>
    runCases({ ...harness.options, cases, split: 'dev', mode, datasetHash: hash });

  const reference = await run('reference');
  console.log(format(reference));
  problems.push(...below('reference', reference.metrics, thresholds.reference));

  if (recordings.some((name) => name.endsWith('.json'))) {
    try {
      const replay = await run('replay');
      console.log(`\n${format(replay)}`);
      problems.push(...below('replay', replay.metrics, thresholds.replay));
    } catch (error) {
      if (!(error instanceof ReplayMiss)) throw error;
      problems.push(error.message);
    }
  } else if (thresholds.requireRecordings) {
    problems.push('evals/thresholds.json requires recordings and there are none.');
  } else {
    console.log('\nREPLAY NOT RUN: there are no recordings. Only the hand-written solutions were scored,');
    console.log('so this gate says nothing about a model or about the system prompt.');
  }
} finally {
  await harness.close();
}

if (problems.length) {
  console.error(`\nEvaluation gate FAILED:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
  process.exitCode = 1;
} else {
  console.log('\nEvaluation gate passed.');
}
