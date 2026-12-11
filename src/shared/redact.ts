// Secrets are removed here before anything reaches a log line or a stored trace.
const TOKEN_PATTERNS: [RegExp, string][] = [
  [/xox[abeoprs]-[A-Za-z0-9-]{8,}/g, '[redacted-slack-token]'],
  [/xapp-[A-Za-z0-9-]{8,}/g, '[redacted-slack-app-token]'],
  [/sk-ant-[A-Za-z0-9_-]{8,}/g, '[redacted-api-key]'],
  [/(postgres(?:ql)?:\/\/[^:\s/@]+:)[^@\s]+@/g, '$1[redacted]@'],
  [/(Bearer\s+)[A-Za-z0-9._~+/-]{12,}=*/g, '$1[redacted]'],
];

// Matches key names such as SLACK_BOT_TOKEN or apiKey, but not input_tokens.
const SECRET_KEY = /(^|_|-)(token|secret|password|authorization|cookie|api[_-]?key)$|apiKey$/i;

export function redactString(value: string): string {
  return TOKEN_PATTERNS.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), value);
}

export function redact(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') return redactString(value);
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return value;
  if (value instanceof Error) {
    return { name: value.name, message: redactString(value.message) };
  }
  if (seen.has(value)) return '[circular]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => redact(item, seen));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      typeof item === 'string' && SECRET_KEY.test(key) ? '[redacted]' : redact(item, seen),
    ]),
  );
}
