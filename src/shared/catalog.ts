// The closed sets the tools accept. Adding a service means adding seed data for it too.
export const SERVICES = [
  'checkout-api',
  'payments-api',
  'auth-service',
  'search-api',
  'notification-worker',
] as const;
export const METRICS = ['error_rate', 'latency_p95_ms', 'saturation', 'request_rate'] as const;
export const SEVERITIES = ['sev1', 'sev2', 'sev3', 'sev4'] as const;

export type Service = (typeof SERVICES)[number];
export type Metric = (typeof METRICS)[number];

export const METRIC_UNITS: Record<Metric, string> = {
  error_rate: 'percent of requests',
  latency_p95_ms: 'milliseconds (p95)',
  saturation: 'percent of capacity (database connection pool or workers)',
  request_rate: 'requests per second',
};
