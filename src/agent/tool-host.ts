// The agent's side of MCP: list the server's tools, call them with a timeout, and turn
// results and errors into one shape.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { fileURLToPath } from 'node:url';
import { META_REQUESTER, META_TRACE_ID } from '../mcp/server.ts';
import type { ToolSpec } from '../providers/types.ts';

export type ToolOutcome =
  { ok: true; data: Record<string, unknown> } | { ok: false; error: { code: string; message: string } };

export type CallMeta = { requester: string; traceId: string };

export type ToolHost = {
  tools: (ToolSpec & { write: boolean })[];
  call: (name: string, args: unknown, meta: CallMeta, timeoutMs: number) => Promise<ToolOutcome>;
  close: () => Promise<void>;
};

const fail = (code: string, message: string): ToolOutcome => ({ ok: false, error: { code, message } });

export async function connectToolHost(transport: Transport): Promise<ToolHost> {
  const client = new Client({ name: 'oncall-copilot-agent', version: '0.1.0' });
  await client.connect(transport);
  const { tools } = await client.listTools();

  return {
    tools: tools.map((tool) => ({
      name: tool.name,
      description: tool.description ?? '',
      inputSchema: tool.inputSchema,
      // A tool is treated as a write unless the server says it only reads.
      write: tool.annotations?.readOnlyHint !== true,
    })),
    async call(name, args, meta, timeoutMs) {
      if (typeof args !== 'object' || args === null || Array.isArray(args)) {
        return fail('invalid_input', 'Tool arguments must be a JSON object.');
      }
      try {
        const result = await client.callTool(
          {
            name,
            arguments: args as Record<string, unknown>,
            _meta: { [META_REQUESTER]: meta.requester, [META_TRACE_ID]: meta.traceId },
          },
          undefined,
          { timeout: timeoutMs },
        );
        const text = (result.content as { type: string; text?: string }[])[0]?.text ?? '';
        const parsed = JSON.parse(text);
        return result.isError ? { ok: false, error: parsed.error } : { ok: true, data: parsed };
      } catch (error) {
        if (error instanceof McpError && error.code === ErrorCode.RequestTimeout) {
          return fail('timeout', `${name} did not answer within ${timeoutMs} ms.`);
        }
        return fail('internal', `${name} could not be called.`);
      }
    },
    close: () => client.close(),
  };
}

// Settings the tool server reads, taken from this process's environment when set there.
const INHERITED = ['PATH', 'LOG_LEVEL', 'SIM_NOW', 'TOOL_TIMEOUT_MS', 'ACTION_TTL_MINUTES', 'FAULT_INJECT'];

/** Starts the MCP server as a child process. It gets only the variables it needs. */
export function stdioToolServer(env: Record<string, string | number | undefined>): Transport {
  const passed = Object.fromEntries(
    Object.entries({ ...Object.fromEntries(INHERITED.map((key) => [key, process.env[key]])), ...env })
      .filter(([, value]) => value !== undefined && value !== '')
      .map(([key, value]) => [key, String(value)]),
  );
  return new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../mcp/main.ts', import.meta.url))],
    env: passed,
    stderr: 'inherit',
  });
}
