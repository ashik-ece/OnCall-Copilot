// Deterministic checks between the model and the user. It proves the evidence exists:
// every citation points at something a tool returned in this request, and every number,
// time, date, version and ID in the answer is in the cited items. It does not prove the
// reasoning drawn from them is right; the evaluation set measures that.
import type { Citation, Submission } from './submit-answer.ts';

export type EvidenceCall = { callId: string; ok: boolean; result: unknown };

export type Failure =
  | { kind: 'no_citations' }
  | { kind: 'unknown_call'; value: string }
  | { kind: 'item_not_in_result'; value: string }
  | { kind: 'unsupported_value'; value: string };

export type Verdict = {
  ok: boolean;
  citations: (Citation & { ok: boolean })[];
  failures: Failure[];
};

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// Whole month words only: "declined 12" and "maybe 3" are not dates. "May" needs its capital,
// or "only 5 may be affected" would be one.
const MONTH_NAMES =
  '[Jj]an(?:uary)?|[Ff]eb(?:ruary)?|[Mm]ar(?:ch)?|[Aa]pr(?:il)?|May|[Jj]une?|[Jj]uly?|[Aa]ug(?:ust)?|' +
  '[Ss]ep(?:t(?:ember)?)?|[Oo]ct(?:ober)?|[Nn]ov(?:ember)?|[Dd]ec(?:ember)?';
const MONTH = `(${MONTH_NAMES})(?![A-Za-z])\\.?`;
const DAY = '(\\d{1,2})(?:st|nd|rd|th)?';

// Order matters: each pattern removes what it matched, so later ones do not see its digits.
const PATTERNS = {
  timestamp: /(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?Z?/g,
  isoDate: /\b(\d{4})-(\d{2})-(\d{2})\b/g,
  dayMonth: new RegExp(`\\b${DAY}(?:\\s+of)?\\s+${MONTH}(?:,?\\s+(\\d{4})\\b)?`, 'g'),
  monthDay: new RegExp(`\\b${MONTH}\\s+${DAY}(?![A-Za-z\\d])(?:,?\\s+(\\d{4})\\b)?`, 'g'),
  time: /\b([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?\b/g,
  identifier: /\b(?:v\d+\.\d+\.\d+|INC-\d+|dep-\d+|TKT-\d+|act_[0-9a-f]+)\b/gi,
  // Labels that contain digits but state no quantity: p95, sev2, 5xx, c1.
  label: /\b(?:p\d{2}|sev[1-4]|[1-5]xx|c\d+)\b/gi,
  listMarker: /^\s*\d+[.)]\s/gm,
  footnote: /\[\d{1,2}\]/g,
  number: /(?<![A-Za-z_\d])\d{1,3}(?:,\d{3})+(?:\.\d+)?|(?<![A-Za-z_\d.])\d+(?:\.\d+)?/g,
};

type Facts = { numbers: string[]; times: string[]; dates: string[]; identifiers: string[] };

const pad = (value: string | number) => String(value).padStart(2, '0');
const monthNumber = (name: string) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;

/** Pulls the checkable values out of a piece of text, whatever format they are written in. */
export function extractFacts(text: string): Facts {
  const facts: Facts = { numbers: [], times: [], dates: [], identifiers: [] };
  const date = (year: string | undefined, month: string | number, day: string) =>
    facts.dates.push(`${year ?? '*'}-${pad(month)}-${pad(day)}`);
  const take = (pattern: RegExp, use: (match: RegExpMatchArray) => void) => {
    for (const match of text.matchAll(pattern)) use(match);
    text = text.replace(pattern, ' ');
  };

  take(PATTERNS.timestamp, (m) => {
    date(m[1], m[2], m[3]);
    facts.times.push(m[4]);
  });
  take(PATTERNS.isoDate, (m) => date(m[1], m[2], m[3]));
  take(PATTERNS.dayMonth, (m) => date(m[3], monthNumber(m[2]), m[1]));
  take(PATTERNS.monthDay, (m) => date(m[3], monthNumber(m[1]), m[2]));
  take(PATTERNS.time, (m) => facts.times.push(`${pad(m[1])}:${m[2]}`));
  take(PATTERNS.identifier, (m) => facts.identifiers.push(m[0].toLowerCase()));
  take(PATTERNS.label, () => {});
  take(PATTERNS.listMarker, () => {});
  take(PATTERNS.footnote, () => {});
  take(PATTERNS.number, (m) => facts.numbers.push(m[0].replaceAll(',', '')));
  return facts;
}

/** Every object with an item_id inside a tool result, keyed by that ID. */
export function itemsIn(value: unknown, found = new Map<string, Record<string, unknown>>()) {
  if (Array.isArray(value)) value.forEach((entry) => itemsIn(entry, found));
  else if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.item_id === 'string') found.set(record.item_id, record);
    Object.values(record).forEach((entry) => itemsIn(entry, found));
  }
  return found;
}

function gather(value: unknown, facts: Facts): void {
  if (typeof value === 'number') facts.numbers.push(String(value));
  else if (typeof value === 'string') {
    const found = extractFacts(value);
    for (const key of Object.keys(facts) as (keyof Facts)[]) facts[key].push(...found[key]);
  } else if (value && typeof value === 'object') {
    for (const entry of Object.values(value)) gather(entry, facts);
  }
}

/** Accepts the evidence value itself, or that value correctly rounded to the digits shown. */
export function numberSupported(claimed: string, evidence: string[]): boolean {
  const value = Number(claimed);
  const decimals = claimed.split('.')[1]?.length ?? 0;
  return evidence.some((raw) => {
    const actual = Number(raw);
    if (actual === value) return true;
    if (decimals > 0) return Number(actual.toFixed(decimals)) === value;
    return Math.abs(actual) >= 100 && Math.round(actual) === value;
  });
}

const dateSupported = (claimed: string, evidence: string[]) => {
  const [year, month, day] = claimed.split('-');
  return evidence.some((known) => {
    const [y, m, d] = known.split('-');
    return m === month && d === day && (year === '*' || y === '*' || y === year);
  });
};

export function verify(submission: Submission, calls: EvidenceCall[], context: string): Verdict {
  const failures: Failure[] = [];
  const evidence: Facts = { numbers: [], times: [], dates: [], identifiers: [] };

  const citations = submission.citations.map((citation) => {
    const call = calls.find((candidate) => candidate.callId === citation.call_id && candidate.ok);
    if (!call) {
      failures.push({ kind: 'unknown_call', value: citation.call_id });
      return { ...citation, ok: false };
    }
    const item = itemsIn(call.result).get(citation.item_id);
    if (!item) {
      failures.push({ kind: 'item_not_in_result', value: `${citation.call_id} ${citation.item_id}` });
      return { ...citation, ok: false };
    }
    gather(item, evidence);
    // Totals and ranges on the result itself belong to every item in it.
    gather(
      Object.values(call.result as object).filter((entry) => typeof entry !== 'object'),
      evidence,
    );
    return { ...citation, ok: true };
  });

  if (!submission.insufficient_evidence && submission.citations.length === 0) {
    failures.push({ kind: 'no_citations' });
  }

  // Repeating a time, date or ID from the question is framing, not a claim about the data.
  // Repeating a quantity is only harmless when the answer says it cannot tell.
  const asked = extractFacts(context);
  const claimed = extractFacts(submission.answer);
  const unsupported = [
    ...claimed.numbers.filter(
      (value) =>
        !numberSupported(value, evidence.numbers) &&
        !(submission.insufficient_evidence && numberSupported(value, asked.numbers)),
    ),
    ...claimed.times.filter((value) => !evidence.times.includes(value) && !asked.times.includes(value)),
    ...claimed.dates
      .filter((value) => !dateSupported(value, [...evidence.dates, ...asked.dates]))
      .map((value) => value.replace('*-', '')),
    ...claimed.identifiers.filter(
      (value) => !evidence.identifiers.includes(value) && !asked.identifiers.includes(value),
    ),
  ];
  for (const value of new Set(unsupported)) failures.push({ kind: 'unsupported_value', value });

  return { ok: failures.length === 0, citations, failures };
}

export function describeFailure(failure: Failure): string {
  switch (failure.kind) {
    case 'no_citations':
      return 'the answer cites nothing';
    case 'unknown_call':
      return `there is no successful tool call "${failure.value}"`;
    case 'item_not_in_result':
      return `the cited item "${failure.value}" is not in that result`;
    case 'unsupported_value':
      return `"${failure.value}" does not appear in the cited items`;
  }
}
