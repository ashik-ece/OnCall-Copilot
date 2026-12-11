import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getRun, listRuns } from '../../src/web/api/evals.ts';

const OLDER = '20261120120000000-dev-reference';
const NEWER = '20261121120000000-heldout-live';
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'oncall-evals-'));
  const save = (name: string, body: string) => writeFile(join(dir, name), body);
  await save(`${OLDER}.json`, JSON.stringify({ runId: OLDER, cases: [{ id: 's-d01' }] }));
  await save(`${NEWER}.json`, JSON.stringify({ runId: NEWER, cases: [] }));
  await save('20261122120000000-dev-live.json', '{"half written');
  await save('notes.json', '{"secret": true}');
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe('saved evaluation runs', () => {
  it('are listed newest first without case details, skipping other and broken files', async () => {
    const runs = await listRuns(dir);
    expect(runs.map((run) => run.runId)).toEqual([NEWER, OLDER]);
    expect(runs[1].cases).toBeUndefined();
  });

  it('are read one at a time, by run ID only', async () => {
    expect((await getRun(dir, OLDER))?.cases).toHaveLength(1);
    for (const id of ['notes', '../notes', `../${dir}/${OLDER}`, '20261120120000000-dev-live']) {
      expect(await getRun(dir, id), id).toBeNull();
    }
  });

  it('are an empty list before anything has been run', async () => {
    expect(await listRuns(join(dir, 'missing'))).toEqual([]);
  });
});
