// A change to tool names, descriptions or schemas changes the prompt. It must be deliberate.
import { describe, expect, it } from 'vitest';
import { listEntries, TOOLS, WRITE_TOOL_NAMES } from '../../src/mcp/server.ts';

describe('tool contract', () => {
  it('has four read tools and two write tools', () => {
    expect(TOOLS.map((tool) => `${tool.kind}:${tool.name}`)).toEqual([
      'read:get_metric',
      'read:list_deploys',
      'read:search_runbooks',
      'read:get_incident',
      'write:create_ticket',
      'write:request_rollback',
    ]);
  });

  it('offers no tool that approves or executes an action', () => {
    expect(TOOLS.filter((tool) => /approve|execute|confirm|apply|run_/i.test(tool.name))).toEqual([]);
    expect([...WRITE_TOOL_NAMES]).toEqual(['create_ticket', 'request_rollback']);
    for (const tool of listEntries().filter((entry) => WRITE_TOOL_NAMES.has(entry.name))) {
      expect(tool.description).toContain('PROPOSE');
    }
  });

  it('matches the snapshot', () => {
    expect(listEntries()).toMatchSnapshot();
  });
});
