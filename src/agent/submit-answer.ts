// The only way to answer. Defined here, not in the MCP server: it is the agent's contract, not a data tool.
import { z } from 'zod';
import type { ToolSpec } from '../providers/types.ts';

export const SUBMIT_ANSWER = 'submit_answer';

export const submitAnswerInput = z.strictObject({
  answer: z.string().min(1).max(4000).describe('The reply to the user, as plain text'),
  citations: z
    .array(z.strictObject({ call_id: z.string(), item_id: z.string() }))
    .max(20)
    .describe('Evidence for the claims: the tool call and the item within its result'),
  insufficient_evidence: z.boolean().describe('True when the data cannot support an answer or a cause'),
});

export type Submission = z.infer<typeof submitAnswerInput>;
export type Citation = Submission['citations'][number];

export function submitAnswerSpec(): ToolSpec {
  const schema = z.toJSONSchema(submitAnswerInput, { io: 'input' });
  delete schema.$schema;
  return {
    name: SUBMIT_ANSWER,
    description: 'Deliver the final answer. Call it on its own, once you have the evidence you need.',
    inputSchema: schema as Record<string, unknown>,
  };
}
