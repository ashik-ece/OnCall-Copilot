// Saved evaluation runs, read from the files `npm run eval` writes.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

// Also what stops a request from naming any other file.
const RUN_ID = /^\d{17}-(dev|heldout)-(reference|replay|record|live)$/;
const MAX_RUNS = 50;

export async function getRun(dir: string, id: string): Promise<Record<string, unknown> | null> {
  if (!RUN_ID.test(id)) return null;
  try {
    return JSON.parse(await readFile(join(dir, `${id}.json`), 'utf8')) as Record<string, unknown>;
  } catch {
    // Missing, or only half written.
    return null;
  }
}

/** Newest first, without the per-case details. */
export async function listRuns(dir: string): Promise<Record<string, unknown>[]> {
  const names = await readdir(dir).catch(() => []);
  const ids = names.map((name) => name.replace(/\.json$/, '')).filter((id) => RUN_ID.test(id));
  const runs = await Promise.all(
    ids
      .sort()
      .reverse()
      .slice(0, MAX_RUNS)
      .map((id) => getRun(dir, id)),
  );
  return runs.filter((run) => run !== null).map((run) => ({ ...run, cases: undefined }));
}
