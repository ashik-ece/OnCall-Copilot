const none = '—';

export const ms = (value: number | null) =>
  value === null ? none : value < 1_000 ? `${Math.round(value)} ms` : `${(value / 1_000).toFixed(1)} s`;

export const usd = (value: number | null) =>
  value === null ? none : value === 0 ? '$0' : value < 0.01 ? `$${value.toFixed(4)}` : `$${value.toFixed(3)}`;

export const percent = (value: number | null) => (value === null ? none : `${(value * 100).toFixed(1)}%`);

export const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

export function pretty(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    // Cut off when it was stored, so show it as it is.
    return text;
  }
}
