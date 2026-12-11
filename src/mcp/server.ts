// The tool server: typed tools over Postgres, spoken over MCP.
import { randomUUID } from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { withTransaction, type Db } from '../db/pool.ts';
import { createLogger } from '../shared/log.ts';
import { ToolError, type ToolErrorCode } from './errors.ts';
import type { Tool } from './tool.ts';
import { getIncident, getMetric, listDeploys, searchRunbooks } from './tools/read.ts';
import { createTicket, requestRollback } from './tools/write.ts';

export const TOOLS: Tool[] = [
  getMetric,
  listDeploys,
  searchRunbooks,
  getIncident,
  createTicket,
  requestRollback,
];
export const WRITE_TOOL_NAMES = new Set(
  TOOLS.filter((tool) => tool.kind === 'write').map((tool) => tool.name),
);

export const MAX_RESULT_CHARS = 16_000;
export const META_REQUESTER = 'oncall-copilot/requester';
export const META_TRACE_ID = 'oncall-copilot/trace-id';

export type ServerOptions = {
  db: Db;
  toolTimeoutMs?: number;
  actionTtlMinutes?: number;
  /** Test hook, "tool:delay:ms" or "tool:fail", comma separated. */
  faults?: string;
};

const log = createLogger('mcp');

function jsonSchema(schema: z.ZodType, io: 'input' | 'output'): { type: 'object' } {
  const converted = z.toJSONSchema(schema, { io });
  delete converted.$schema;
  return converted as { type: 'object' };
}

export function listEntries() {
  return TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: jsonSchema(tool.input, 'input'),
    outputSchema: jsonSchema(tool.output, 'output'),
    annotations: { readOnlyHint: tool.kind === 'read' },
  }));
}

const failure = (code: ToolErrorCode, message: string): CallToolResult => ({
  isError: true,
  content: [{ type: 'text', text: JSON.stringify({ error: { code, message } }) }],
});

export function createToolServer({
  db,
  toolTimeoutMs = 5_000,
  actionTtlMinutes = 15,
  faults = '',
}: ServerOptions): Server {
  const injected = new Map(
    faults
      .split(',')
      .filter(Boolean)
      .map((fault) => {
        const [tool, kind, value] = fault.split(':');
        return [tool, { kind, value: Number(value) }] as const;
      }),
  );

  const server = new Server(
    { name: 'oncall-copilot-tools', version: '0.1.0' },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listEntries() }));

  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    const { name, arguments: rawArgs = {} } = request.params;
    const tool = TOOLS.find((candidate) => candidate.name === name);
    if (!tool) return failure('invalid_input', `There is no tool called "${name}".`);

    const parsed = tool.input.safeParse(rawArgs);
    if (!parsed.success) {
      const issues = parsed.error.issues
        .slice(0, 3)
        .map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`);
      return failure('invalid_input', issues.join('; '));
    }

    const meta = (request.params._meta ?? {}) as Record<string, unknown>;
    try {
      const result = await withTransaction(db, async (client) => {
        await client.query(`SELECT set_config('statement_timeout', $1, true)`, [String(toolTimeoutMs)]);
        const fault = injected.get(name);
        if (fault?.kind === 'fail') throw new Error('injected fault');
        if (fault?.kind === 'delay') await client.query('SELECT pg_sleep($1)', [fault.value / 1000]);
        return tool.run(parsed.data as never, {
          query: async (sql, params) => (await client.query(sql, params)).rows,
          requester: typeof meta[META_REQUESTER] === 'string' ? meta[META_REQUESTER] : 'external-mcp-client',
          // An outside client sends no trace ID, so each of its calls counts as its own request.
          traceId: typeof meta[META_TRACE_ID] === 'string' ? meta[META_TRACE_ID] : `external-${randomUUID()}`,
          actionTtlMinutes,
        });
      });

      const output = tool.output.parse(result) as Record<string, unknown>;
      const text = JSON.stringify(output);
      if (text.length > MAX_RESULT_CHARS) {
        return failure('invalid_input', 'The result is too large. Narrow the time range or lower the limit.');
      }
      return { content: [{ type: 'text', text }], structuredContent: output };
    } catch (error) {
      if (error instanceof ToolError) return failure(error.code, error.message);
      // 57014 is Postgres "query_canceled", which is how statement_timeout reports.
      if ((error as { code?: string }).code === '57014') {
        return failure('timeout', `${name} took longer than ${toolTimeoutMs} ms.`);
      }
      log.error('tool failed', { tool: name, error });
      return failure('internal', `${name} failed. Try another approach.`);
    }
  });

  return server;
}
