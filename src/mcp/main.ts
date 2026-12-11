// Stdio entry point. The agent starts this as a child process; MCP inspectors can too.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfigOrExit, mcpSchema } from '../config.ts';
import { createPool } from '../db/pool.ts';
import { createToolServer } from './server.ts';

const config = loadConfigOrExit(mcpSchema);
const db = createPool(config.MCP_DATABASE_URL, 5);
const server = createToolServer({
  db,
  toolTimeoutMs: config.TOOL_TIMEOUT_MS,
  actionTtlMinutes: config.ACTION_TTL_MINUTES,
  faults: config.FAULT_INJECT,
});
server.onclose = () => void db.end().then(() => process.exit(0));
await server.connect(new StdioServerTransport());
process.stdin.on('end', () => void server.close());
