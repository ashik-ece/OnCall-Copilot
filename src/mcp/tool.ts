import type { z } from 'zod';

export type ToolContext = {
  /** Runs inside the call's transaction, under the per-tool statement timeout. */
  query: <Row extends object>(sql: string, params?: unknown[]) => Promise<Row[]>;
  /** Taken from the request metadata, never from tool arguments, so the model cannot choose them. */
  requester: string;
  traceId: string;
  actionTtlMinutes: number;
};

export type Tool = {
  name: string;
  kind: 'read' | 'write';
  description: string;
  input: z.ZodType;
  output: z.ZodType;
  run: (args: never, context: ToolContext) => Promise<unknown>;
};

export function defineTool<Input extends z.ZodType, Output extends z.ZodType>(tool: {
  name: string;
  kind: 'read' | 'write';
  description: string;
  input: Input;
  output: Output;
  run: (args: z.infer<Input>, context: ToolContext) => Promise<z.infer<Output>>;
}): Tool {
  return tool;
}

export const isoSeconds = (date: Date): string => date.toISOString().replace('.000Z', 'Z');
