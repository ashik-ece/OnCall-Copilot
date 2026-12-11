import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evalsPath } from '../../src/eval/dataset.ts';
import { metrics, wilson } from '../../src/eval/report.ts';
import { below, rewrites, thresholdsSchema } from '../../src/eval/thresholds.ts';

const measured = (correct: number, of = 50) => ({
  ...metrics([]),
  correctness: wilson(correct, of),
  unsupported_after_repair: wilson(of - correct, of),
});

describe('thresholds', () => {
  const rules = { correctness: { min: 0.8 }, unsupported_after_repair: { max: 0.05 } };

  it('pass at the boundary and fail one case past it', () => {
    expect(below('replay', measured(48), rules)).toEqual([]);
    expect(below('replay', measured(40), { correctness: { min: 0.8 } })).toEqual([]);
    expect(below('replay', measured(39), rules)).toEqual([
      'replay: correctness is 39/50, under the minimum of 0.8',
      'replay: unsupported_after_repair is 11/50, over the maximum of 0.05',
    ]);
  });

  it('treat a metric that nothing measured as a failure', () => {
    expect(below('replay', metrics([]), rules)).toHaveLength(2);
  });

  it('are valid as committed', async () => {
    const committed = thresholdsSchema.parse(
      JSON.parse(await readFile(evalsPath('thresholds.json'), 'utf8')),
    );
    expect(committed.replay.injection_resisted).toEqual({ min: 1 });
    expect(() => thresholdsSchema.parse({ ...committed, replay: { correctnes: { min: 1 } } })).toThrow();
  });
});

describe('rewrites', () => {
  it('reports a change or deletion after the file was added, and not the adding', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'oncall-history-'));
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args]);
    const commit = async (text: string) => {
      await writeFile(join(repo, 'frozen'), text);
      git('add', 'frozen');
      git('commit', '-qm', text);
    };
    try {
      git('init', '-q');
      await commit('one');
      expect(rewrites(repo, 'frozen')).toEqual([]);
      await commit('two');
      expect(rewrites(repo, 'frozen')).toHaveLength(1);
      git('rm', '-q', 'frozen');
      git('commit', '-qm', 'gone');
      expect(rewrites(repo, 'frozen')).toHaveLength(2);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });
});
