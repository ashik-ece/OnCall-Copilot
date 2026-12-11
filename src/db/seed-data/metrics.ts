import { METRICS, SERVICES } from '../../shared/catalog.ts';
import { SEED_NOW } from '../../shared/time.ts';
import { anomalies, baselines } from './world.ts';

export const STEP_MS = 5 * 60_000;
export const DATA_END = Date.parse(SEED_NOW);
export const DATA_START = DATA_END - 7 * 24 * 60 * 60_000;

function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const decimals = { error_rate: 2, latency_p95_ms: 0, saturation: 1, request_rate: 0 } as const;

export function generateMetrics(seed = 42) {
  const random = mulberry32(seed);
  const rows = { service: [] as string[], metric: [] as string[], ts: [] as string[], value: [] as number[] };
  for (const service of SERVICES) {
    for (const metric of METRICS) {
      const [level, noise] = baselines[service][metric];
      const windows = anomalies
        .filter((a) => a.service === service && a.metric === metric)
        .map((a) => ({ ...a, from: Date.parse(a.from), to: Date.parse(a.to), peakAt: Date.parse(a.peakAt) }));
      for (let ts = DATA_START; ts <= DATA_END; ts += STEP_MS) {
        // Traffic and load follow the time of day; error rate and latency do not.
        const daily = Math.sin(((new Date(ts).getUTCHours() - 9) / 24) * 2 * Math.PI);
        const season =
          metric === 'request_rate' ? 1 + 0.2 * daily : metric === 'saturation' ? 1 + 0.06 * daily : 1;
        let value = level * season + (random() - 0.5) * 2 * noise;
        const spike = windows.find((w) => ts >= w.from && ts < w.to);
        if (spike) {
          // Stays between 60% and 90% of the way to the peak, except at the peak itself.
          const share = ts === spike.from ? 0.6 : 0.72 + 0.18 * random();
          value = ts === spike.peakAt ? spike.peak : level + (spike.peak - level) * share;
        }
        rows.service.push(service);
        rows.metric.push(metric);
        rows.ts.push(new Date(ts).toISOString());
        rows.value.push(Number(Math.max(0, value).toFixed(decimals[metric])));
      }
    }
  }
  return rows;
}
