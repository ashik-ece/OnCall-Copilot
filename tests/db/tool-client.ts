import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createPool } from '../../src/db/pool.ts';
import { createToolServer, META_REQUESTER, META_TRACE_ID, type ServerOptions } from '../../src/mcp/server.ts';
import { MCP_URL } from './env.ts';

export async function toolClient(options: Omit<ServerOptions, 'db'> = {}) {
  const db = createPool(MCP_URL, 3);
  const server = createToolServer({ db, ...options });
  const client = new Client({ name: 'test', version: '0' });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  // Real clients list tools first, and from then on validate every result against its output schema.
  await client.listTools();

  return {
    client,
    async call(name: string, args: Record<string, unknown>, who = 'U_TESTER', traceId = 'tr_test') {
      const result = await client.callTool({
        name,
        arguments: args,
        _meta: { [META_REQUESTER]: who, [META_TRACE_ID]: traceId },
      });
      const text = (result.content as { text: string }[])[0].text;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { isError: Boolean(result.isError), text, data: JSON.parse(text) as any };
    },
    async close() {
      await client.close();
      await db.end();
    },
  };
}
