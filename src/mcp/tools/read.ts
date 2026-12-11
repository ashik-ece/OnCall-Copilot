import { z } from 'zod';
import { METRIC_UNITS, METRICS, type Metric } from '../../shared/catalog.ts';
import { ToolError } from '../errors.ts';
import { service, timestamp } from '../schemas.ts';
import { defineTool, isoSeconds } from '../tool.ts';

const MAX_POINTS = 100;
const MAX_RANGE_MS = 7 * 24 * 60 * 60_000;
const RESOLUTIONS = { '5m': 5, '15m': 15, '1h': 60, '6h': 360 } as const;
type Resolution = keyof typeof RESOLUTIONS;

const round = (value: number) => Math.round(value * 100) / 100;
const compact = (date: Date) => date.toISOString().slice(0, 16).replace(/[-:]/g, '') + 'Z';

export const getMetric = defineTool({
  name: 'get_metric',
  kind: 'read',
  description:
    'Time series for one metric of one service, with summary statistics (min, max, avg, first, last and when the max and min happened). ' +
    'error_rate is a percentage, latency_p95_ms is milliseconds, saturation is a percentage of the connection pool or workers, request_rate is requests per second. ' +
    'The range may span at most 7 days. At most 100 points are returned; a finer resolution than fits is coarsened. Each point is [bucket start, average, max].',
  input: z.strictObject({
    service,
    metric: z.enum(METRICS),
    from: timestamp,
    to: timestamp,
    resolution: z.enum(['5m', '15m', '1h', '6h']).optional(),
  }),
  output: z.object({
    item_id: z.string(),
    service: z.string(),
    metric: z.string(),
    unit: z.string(),
    from: z.string(),
    to: z.string(),
    resolution: z.string(),
    summary: z.object({
      samples: z.number(),
      min: z.number(),
      max: z.number(),
      avg: z.number(),
      first: z.number(),
      last: z.number(),
      max_at: z.string(),
      min_at: z.string(),
    }),
    // Not a tuple: its JSON Schema form is rejected by the MCP client's validator.
    points: z.array(z.array(z.union([z.string(), z.number()])).length(3)).max(MAX_POINTS),
  }),
  async run(args, { query }) {
    const from = new Date(args.from);
    const to = new Date(args.to);
    if (from >= to) throw new ToolError('invalid_input', '"from" must be earlier than "to".');
    if (to.getTime() - from.getTime() > MAX_RANGE_MS) {
      throw new ToolError('invalid_input', 'The time range may span at most 7 days.');
    }

    const rows = await query<{ ts: Date; value: number }>(
      'SELECT ts, value FROM metrics WHERE service = $1 AND metric = $2 AND ts >= $3 AND ts <= $4 ORDER BY ts',
      [args.service, args.metric, from, to],
    );
    if (rows.length === 0) {
      const [range] = await query<{ lo: Date; hi: Date }>('SELECT min(ts) AS lo, max(ts) AS hi FROM metrics');
      throw new ToolError(
        'not_found',
        `No data in that range. Data covers ${isoSeconds(range.lo)} to ${isoSeconds(range.hi)}.`,
      );
    }

    const span = to.getTime() - from.getTime();
    const wanted = args.resolution ? RESOLUTIONS[args.resolution] : 5;
    const resolution = (Object.entries(RESOLUTIONS) as [Resolution, number][]).find(
      ([, minutes]) => minutes >= wanted && Math.ceil(span / (minutes * 60_000)) <= MAX_POINTS - 1,
    ) ?? ['6h', 360];

    const buckets = new Map<number, number[]>();
    for (const row of rows) {
      const bucket = Math.floor((row.ts.getTime() - from.getTime()) / (resolution[1] * 60_000));
      buckets.set(bucket, [...(buckets.get(bucket) ?? []), row.value]);
    }

    const values = rows.map((row) => row.value);
    const max = Math.max(...values);
    const min = Math.min(...values);
    return {
      item_id: `metric:${args.service}:${args.metric}:${compact(from)}-${compact(to)}`,
      service: args.service,
      metric: args.metric,
      unit: METRIC_UNITS[args.metric as Metric],
      from: isoSeconds(from),
      to: isoSeconds(to),
      resolution: resolution[0],
      summary: {
        samples: rows.length,
        min,
        max,
        avg: round(values.reduce((sum, value) => sum + value, 0) / values.length),
        first: values[0],
        last: values.at(-1)!,
        max_at: isoSeconds(rows[values.indexOf(max)].ts),
        min_at: isoSeconds(rows[values.indexOf(min)].ts),
      },
      points: [...buckets.entries()].map(([bucket, group]): [string, number, number] => [
        isoSeconds(new Date(from.getTime() + bucket * resolution[1] * 60_000)),
        round(group.reduce((sum, value) => sum + value, 0) / group.length),
        Math.max(...group),
      ]),
    };
  },
});

const deploy = z.object({
  item_id: z.string(),
  service: z.string(),
  version: z.string(),
  kind: z.string(),
  deployed_at: z.string(),
  author: z.string(),
  summary: z.string(),
});

export const listDeploys = defineTool({
  name: 'list_deploys',
  kind: 'read',
  description:
    'Deploys, newest first, optionally for one service and a time range. kind is "code", "config" or "rollback". ' +
    'The version running at a time is the one from the latest deploy before it. ' +
    'The result has its own item_id, which can be cited to show what was or was not deployed in the range.',
  input: z.strictObject({
    service: service.optional(),
    from: timestamp.optional(),
    to: timestamp.optional(),
    limit: z.number().int().min(1).max(20).optional(),
  }),
  output: z.object({
    item_id: z.string(),
    total_matching: z.number(),
    truncated: z.boolean(),
    deploys: z.array(deploy).max(20),
  }),
  async run(args, { query }) {
    const from = args.from ? new Date(args.from) : null;
    const to = args.to ? new Date(args.to) : null;
    if (from && to && from >= to) throw new ToolError('invalid_input', '"from" must be earlier than "to".');
    const filter =
      'WHERE ($1::text IS NULL OR service = $1) AND ($2::timestamptz IS NULL OR deployed_at >= $2) AND ($3::timestamptz IS NULL OR deployed_at <= $3)';
    const params = [args.service ?? null, from, to];
    const [{ total }] = await query<{ total: number }>(
      `SELECT count(*)::int AS total FROM deploys ${filter}`,
      params,
    );
    const rows = await query<{
      id: string;
      service: string;
      version: string;
      kind: string;
      deployed_at: Date;
      author: string;
      summary: string;
    }>(`SELECT * FROM deploys ${filter} ORDER BY deployed_at DESC, id DESC LIMIT $4`, [
      ...params,
      args.limit ?? 10,
    ]);
    return {
      item_id: `deploys:${args.service ?? 'all'}:${from ? compact(from) : 'start'}-${to ? compact(to) : 'now'}`,
      total_matching: total,
      truncated: total > rows.length,
      deploys: rows.map(({ id, deployed_at, ...row }) => ({
        item_id: id,
        ...row,
        deployed_at: isoSeconds(deployed_at),
      })),
    };
  },
});

const MAX_SECTION_CHARS = 800;

export const searchRunbooks = defineTool({
  name: 'search_runbooks',
  kind: 'read',
  description:
    'Full-text search of the runbooks. Returns the best matching sections, each with an item_id such as "rb-db-pool#mitigation". ' +
    "Give service to include that service's own runbooks plus the general ones. Use a few keywords, not a sentence.",
  input: z.strictObject({
    query: z.string().min(2).max(200),
    service: service.optional(),
    limit: z.number().int().min(1).max(5).optional(),
  }),
  output: z.object({
    sections: z
      .array(
        z.object({
          item_id: z.string(),
          runbook: z.string(),
          service: z.string().nullable(),
          heading: z.string(),
          text: z.string(),
        }),
      )
      .max(5),
  }),
  async run(args, { query }) {
    // Any word may match (OR), ranked; requiring every word returns nothing too often.
    const rows = await query<{
      id: string;
      title: string;
      service: string | null;
      heading: string;
      body: string;
    }>(
      `WITH q AS (SELECT replace(plainto_tsquery('english', $1)::text, '&', '|')::tsquery AS query)
       SELECT s.id, r.title, r.service, s.heading, s.body
       FROM runbook_sections s JOIN runbooks r ON r.id = s.runbook_id, q
       WHERE (to_tsvector('english', r.title) || s.search) @@ q.query
         AND ($2::text IS NULL OR r.service = $2 OR r.service IS NULL)
       ORDER BY ts_rank(to_tsvector('english', r.title) || s.search, q.query) DESC, s.id
       LIMIT $3`,
      [args.query, args.service ?? null, args.limit ?? 3],
    );
    return {
      sections: rows.map((row) => ({
        item_id: row.id,
        runbook: row.title,
        service: row.service,
        heading: row.heading,
        text: row.body.length > MAX_SECTION_CHARS ? `${row.body.slice(0, MAX_SECTION_CHARS)}…` : row.body,
      })),
    };
  },
});

export const getIncident = defineTool({
  name: 'get_incident',
  kind: 'read',
  description:
    'One incident by ID (for example "INC-101"): service, severity, status, summary, start and end times, and the timeline.',
  input: z.strictObject({ incident_id: z.string().regex(/^INC-\d{3,6}$/, 'must look like INC-101') }),
  output: z.object({
    item_id: z.string(),
    service: z.string(),
    severity: z.string(),
    status: z.string(),
    title: z.string(),
    summary: z.string(),
    started_at: z.string(),
    resolved_at: z.string().nullable(),
    timeline: z.array(z.object({ at: z.string(), note: z.string() })).max(30),
  }),
  async run(args, { query }) {
    const [incident] = await query<{
      id: string;
      service: string;
      severity: string;
      status: string;
      title: string;
      summary: string;
      started_at: Date;
      resolved_at: Date | null;
    }>('SELECT * FROM incidents WHERE id = $1', [args.incident_id]);
    if (!incident) throw new ToolError('not_found', `There is no incident ${args.incident_id}.`);
    const events = await query<{ at: Date; note: string }>(
      'SELECT at, note FROM incident_events WHERE incident_id = $1 ORDER BY at LIMIT 30',
      [incident.id],
    );
    const { id, started_at, resolved_at, ...fields } = incident;
    return {
      item_id: id,
      ...fields,
      started_at: isoSeconds(started_at),
      resolved_at: resolved_at ? isoSeconds(resolved_at) : null,
      timeline: events.map((event) => ({ at: isoSeconds(event.at), note: event.note })),
    };
  },
});
