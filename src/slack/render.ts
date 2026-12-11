// Block Kit for answers and status lines. Everything that came from a model, a record or a
// user is escaped, so it cannot form mentions such as <!channel> or disguised links.
import type { AgentResult, AgentStatus } from '../agent/loop.ts';

export type Block = Record<string, unknown>;
export type Message = { text: string; blocks?: Block[] };

const MAX_ANSWER = 2_800;
const MAX_FOOTNOTES = 10;

export const escape = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** Cuts escaped text to a block limit without leaving half of an entity such as "&amp;". */
export const clipEscaped = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1).replace(/&[a-z]*$/, '')}…` : text;

export const traceLink = (webBaseUrl: string, traceId: string) =>
  `<${webBaseUrl}/#/trace/${traceId}|${traceId}>`;

export const context = (text: string): Block => ({ type: 'context', elements: [{ type: 'mrkdwn', text }] });

const LABELS: Partial<Record<AgentStatus, string>> = {
  insufficient: 'Not enough evidence',
  unverified: 'Could not be verified',
  budget_exceeded: 'Stopped at a limit',
  refused: 'Declined by the model',
  error: 'Failed',
};

export function renderAnswer(result: AgentResult, traceId: string, webBaseUrl: string): Message {
  // Measured after escaping, which can make text several times longer.
  const escaped = escape(result.answer);
  const body =
    clipEscaped(escaped, MAX_ANSWER) +
    (escaped.length > MAX_ANSWER ? '\n_Truncated. The full answer is in the trace._' : '');
  const footnotes = result.citations
    .slice(0, MAX_FOOTNOTES)
    .map(
      (citation, index) =>
        `[${index + 1}] \`${escape(citation.item_id)}\` ${escape(clip(citation.description, 160))}`,
    );
  const label = LABELS[result.status];

  return {
    text: clip(body, 3_000),
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text: body } },
      ...(footnotes.length ? [context(clip(footnotes.join('\n'), 2_900))] : []),
      context([label, `Trace ${traceLink(webBaseUrl, traceId)}`].filter(Boolean).join(' · ')),
    ],
  };
}

export function renderFailure(traceId: string): Message {
  return { text: `Something went wrong on my side, so I have no answer. Trace \`${traceId}\`.` };
}

/** The status line shown while a tool runs. */
export function statusLine(tool: string, args: unknown): string {
  const input = (args ?? {}) as { service?: unknown; incident_id?: unknown };
  const service = typeof input.service === 'string' ? ` for ${escape(clip(input.service, 40))}` : '';
  const lines: Record<string, string> = {
    get_metric: `checking metrics${service}`,
    list_deploys: `checking recent deploys${service}`,
    search_runbooks: 'searching runbooks',
    get_incident: `reading ${typeof input.incident_id === 'string' ? escape(clip(input.incident_id, 20)) : 'the incident'}`,
    create_ticket: 'preparing a ticket for approval',
    request_rollback: 'preparing a rollback for approval',
  };
  return `⏳ Working… ${lines[tool] ?? 'looking things up'}`;
}
