// The agent loop: ask the model, run the tools it asks for, and accept an answer only once it
// passes verification. Every bound here is enforced by code, not requested in the prompt.
import { costUsd, type PriceTable } from '../providers/pricing.ts';
import {
  NO_USAGE,
  ProviderError,
  type Message,
  type ModelRequest,
  type ModelResponse,
  type Provider,
  type ToolCall,
  type Usage,
} from '../providers/types.ts';
import { describeItem } from './describe.ts';
import {
  SUBMIT_ANSWER,
  submitAnswerInput,
  submitAnswerSpec,
  type Citation,
  type Submission,
} from './submit-answer.ts';
import type { ToolHost, ToolOutcome } from './tool-host.ts';
import { describeFailure, itemsIn, verify, type Verdict } from './verifier.ts';

export type AgentLimits = {
  maxSteps: number;
  tokenBudget: number;
  wallClockMs: number;
  toolTimeoutMs: number;
  maxOutputTokens: number;
  modelRetries: number;
  retryBaseMs: number;
};

export const DEFAULT_LIMITS: AgentLimits = {
  maxSteps: 8,
  tokenBudget: 120_000,
  wallClockMs: 120_000,
  toolTimeoutMs: 10_000,
  maxOutputTokens: 8_000,
  modelRetries: 2,
  retryBaseMs: 500,
};

export type Span = {
  type: 'model' | 'tool' | 'verify';
  name: string;
  args?: unknown;
  result?: unknown;
  startedAt: Date;
  latencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number | null;
  errorCode?: string;
  isRetry?: boolean;
};

export type AgentDeps = {
  provider: Provider;
  tools: ToolHost;
  systemPrompt: string;
  prices: PriceTable;
  limits?: Partial<AgentLimits>;
  onSpan?: (span: Span) => void | Promise<void>;
  onStatus?: (toolName: string, args: unknown) => void;
  sleep?: (ms: number) => Promise<void>;
};

export type AgentInput = {
  question: string;
  history?: { question: string; answer: string }[];
  requester: string;
  traceId: string;
  /** The world's clock, as an ISO time. */
  now: string;
};

export type CallRecord = {
  callId: string;
  name: string;
  input: unknown;
  ok: boolean;
  result: unknown;
  errorCode?: string;
  write: boolean;
};

export type AgentStatus =
  'answered' | 'insufficient' | 'unverified' | 'budget_exceeded' | 'refused' | 'error';

export type AgentResult = {
  status: AgentStatus;
  /** What the user is shown. */
  answer: string;
  /** The model's own last answer, kept for traces and evaluation even when it is not shown. */
  draft: string | null;
  citations: (Citation & { description: string })[];
  verdict: Verdict | null;
  firstVerdict: Verdict | null;
  repaired: boolean;
  calls: CallRecord[];
  proposals: { actionId: string; type: string }[];
  steps: number;
  usage: Usage;
  costUsd: number | null;
  model: string;
};

// JSON stays valid with "<" escaped, and record text can no longer close the tag around it.
const asData = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c');

function wrap(record: CallRecord): string {
  const error = record.ok ? '' : ' error="true"';
  return `<tool_result call_id="${record.callId}" tool="${record.name.replace(/[^\w-]/g, '')}"${error}>\n${asData(record.result)}\n</tool_result>`;
}

const addUsage = (a: Usage, b: Usage): Usage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
  cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
});

const totalTokens = (usage: Usage) =>
  usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;

export async function runAgent(deps: AgentDeps, input: AgentInput): Promise<AgentResult> {
  const limits = { ...DEFAULT_LIMITS, ...deps.limits };
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const emit = async (span: Span) => void (await deps.onSpan?.(span));
  const deadline = Date.now() + limits.wallClockMs;

  const calls: CallRecord[] = [];
  const submitSpec = submitAnswerSpec();
  const tools = [...deps.tools.tools.map(({ write: _write, ...spec }) => spec), submitSpec];
  const context = `${input.now}\n${input.question}`;

  const messages: Message[] = (input.history ?? []).flatMap((turn): Message[] => [
    { role: 'user', text: turn.question },
    { role: 'assistant', text: turn.answer, toolCalls: [] },
  ]);
  messages.push({ role: 'user', text: `Current time: ${input.now} (UTC).\n\n${input.question}` });

  let usage = NO_USAGE;
  let cost: number | null = 0;
  let model = deps.provider.model;
  let steps = 0;
  let nudged = false;
  let firstVerdict: Verdict | null = null;
  let verdict: Verdict | null = null;
  let draft: Submission | null = null;
  let repaired = false;
  let timedOut = false;

  const proposals = () =>
    calls.flatMap((call) => {
      const data = call.result as { item_id?: string; status?: string; action_type?: string } | undefined;
      return call.ok && data?.status === 'pending_approval'
        ? [{ actionId: data.item_id!, type: data.action_type! }]
        : [];
    });

  const cited = (citations: Citation[]) =>
    citations.map((citation) => {
      const call = calls.find((candidate) => candidate.callId === citation.call_id);
      const item = itemsIn(call?.result).get(citation.item_id);
      return { ...citation, description: item ? describeItem(item) : citation.item_id };
    });

  const finish = (status: AgentStatus, answer: string, citations: Citation[] = []): AgentResult => ({
    status,
    answer,
    draft: draft?.answer ?? null,
    citations: cited(citations),
    verdict,
    firstVerdict,
    repaired,
    calls,
    proposals: [...new Map(proposals().map((p) => [p.actionId, p])).values()],
    steps,
    usage,
    costUsd: cost,
    model,
  });

  /** What was found so far, stated from the data itself. */
  const findings = () => {
    const lines = calls.filter((call) => call.ok).map((call) => `• ${describeItem(call.result as object)}`);
    return lines.length
      ? `Here is what I looked at:\n${lines.join('\n')}`
      : 'I had not gathered any data yet.';
  };

  const outOfBudget = (limit: string) =>
    finish('budget_exceeded', `I stopped before finishing because I reached the ${limit}.\n${findings()}`);

  async function complete(request: ModelRequest): Promise<ModelResponse> {
    for (let attempt = 0; ; attempt++) {
      const startedAt = new Date();
      const signal = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
      try {
        const response = await deps.provider.complete(request, { signal });
        const spent = costUsd(deps.prices, response.model, response.usage);
        usage = addUsage(usage, response.usage);
        cost = cost === null || spent === null ? null : cost + spent;
        model = response.model;
        await emit({
          type: 'model',
          name: response.model,
          result: {
            text: response.text,
            toolCalls: response.toolCalls.map(({ name, input }) => ({ name, input })),
            stopReason: response.stopReason,
          },
          startedAt,
          latencyMs: Date.now() - startedAt.getTime(),
          inputTokens:
            response.usage.inputTokens + response.usage.cacheReadTokens + response.usage.cacheWriteTokens,
          outputTokens: response.usage.outputTokens,
          costUsd: spent,
          isRetry: attempt > 0,
        });
        return response;
      } catch (error) {
        // The timer and the clock can disagree by a millisecond, so remember which one fired.
        timedOut ||= signal.aborted;
        const retryable = error instanceof ProviderError && error.retryable;
        await emit({
          type: 'model',
          name: deps.provider.model,
          result: error instanceof Error ? error.message : String(error),
          startedAt,
          latencyMs: Date.now() - startedAt.getTime(),
          errorCode: signal.aborted ? 'timeout' : 'model_error',
          isRetry: attempt > 0,
        });
        const backoff = limits.retryBaseMs * 2 ** attempt;
        if (!retryable || attempt >= limits.modelRetries || Date.now() + backoff >= deadline) throw error;
        await sleep(backoff);
      }
    }
  }

  async function runTool(call: ToolCall, callId: string): Promise<CallRecord> {
    const tool = deps.tools.tools.find((candidate) => candidate.name === call.name);
    const attempt = async (isRetry: boolean): Promise<ToolOutcome> => {
      const startedAt = new Date();
      const outcome = tool
        ? await deps.tools.call(
            call.name,
            call.input,
            { requester: input.requester, traceId: input.traceId },
            limits.toolTimeoutMs,
          )
        : ({
            ok: false,
            error: { code: 'invalid_input', message: `There is no tool called "${call.name}".` },
          } as const);
      await emit({
        type: 'tool',
        name: call.name,
        args: call.input,
        result: outcome.ok ? outcome.data : outcome.error,
        startedAt,
        latencyMs: Date.now() - startedAt.getTime(),
        errorCode: outcome.ok ? undefined : outcome.error.code,
        isRetry,
      });
      return outcome;
    };

    deps.onStatus?.(call.name, call.input);
    let outcome = await attempt(false);
    // A slow read is worth one more try. A write is never repeated automatically.
    if (tool && !tool.write && !outcome.ok && outcome.error.code === 'timeout') outcome = await attempt(true);

    return {
      callId,
      name: call.name,
      input: call.input,
      ok: outcome.ok,
      result: outcome.ok ? outcome.data : { error: outcome.error },
      errorCode: outcome.ok ? undefined : outcome.error.code,
      write: tool?.write ?? false,
    };
  }

  try {
    for (;;) {
      if (steps >= limits.maxSteps) return outOfBudget(`limit of ${limits.maxSteps} steps`);
      if (totalTokens(usage) >= limits.tokenBudget) return outOfBudget('token budget for this question');
      if (Date.now() >= deadline) return outOfBudget('time limit');
      steps++;

      const response = await complete({
        system: deps.systemPrompt,
        messages: [...messages],
        tools,
        maxTokens: limits.maxOutputTokens,
      });
      if (response.stopReason === 'refusal') {
        return finish('refused', 'The model declined to answer this request. Try rephrasing it.');
      }
      // A turn with neither words nor tool calls is left out: the API rejects an empty message.
      if (response.toolCalls.length > 0 || response.text.trim()) {
        messages.push({
          role: 'assistant',
          text: response.text,
          toolCalls: response.toolCalls,
          providerContent: response.providerContent,
        });
      }

      if (response.toolCalls.length === 0) {
        if (nudged) return finish('unverified', `I couldn't produce a checkable answer.\n${findings()}`);
        nudged = true;
        messages.push({
          role: 'user',
          text: 'Reply by calling submit_answer. Plain text is not shown to the user.',
        });
        continue;
      }

      const results = new Map<string, { content: string; isError: boolean }>();
      const reject = (call: ToolCall, message: string) =>
        results.set(call.id, { content: message, isError: true });
      const reply = () =>
        messages.push({
          role: 'tool',
          results: response.toolCalls.map((call) => ({ toolCallId: call.id, ...results.get(call.id)! })),
        });

      // A reply cut off by the token limit may carry half-written arguments: run none of it.
      if (response.stopReason === 'max_tokens') {
        response.toolCalls.forEach((call) =>
          reject(call, 'Your reply was cut off. Call the tool again, more briefly.'),
        );
        reply();
        continue;
      }

      const lookups = response.toolCalls.filter((call) => call.name !== SUBMIT_ANSWER);
      const [submission, ...extra] = response.toolCalls.filter((call) => call.name === SUBMIT_ANSWER);
      extra.forEach((call) => reject(call, 'Call submit_answer once.'));

      // IDs are assigned in order before anything runs, so they do not depend on timing.
      const first = calls.length;
      const records = await Promise.all(lookups.map((call, index) => runTool(call, `c${first + index + 1}`)));
      records.forEach((record, index) => {
        calls.push(record);
        results.set(lookups[index].id, { content: wrap(record), isError: !record.ok });
      });

      if (submission && lookups.length > 0) {
        reject(submission, 'Call submit_answer on its own, after you have read the other results.');
      } else if (submission) {
        const parsed = submitAnswerInput.safeParse(submission.input);
        if (!parsed.success) {
          const issue = parsed.error.issues[0];
          reject(submission, `Invalid submit_answer input: ${issue.path.join('.')}: ${issue.message}`);
        } else {
          draft = parsed.data;
          const startedAt = new Date();
          verdict = verify(draft, calls, context);
          firstVerdict ??= verdict;
          await emit({
            type: 'verify',
            name: 'verify_answer',
            args: draft,
            result: verdict,
            startedAt,
            latencyMs: Date.now() - startedAt.getTime(),
            errorCode: verdict.ok ? undefined : 'verification_failed',
          });
          if (verdict.ok) {
            return finish(
              draft.insufficient_evidence ? 'insufficient' : 'answered',
              draft.answer,
              draft.citations,
            );
          }
          if (repaired) break;
          repaired = true;
          reject(
            submission,
            `Your answer was not accepted:\n${verdict.failures.map((f) => `- ${describeFailure(f)}`).join('\n')}\n` +
              'Call submit_answer again. State only values found in the items you cite; cite more items or call more tools if you need to.',
          );
        }
      }
      reply();
    }

    // The repair failed too: say what holds up and what does not, and withhold the draft.
    const good = verdict!.citations.filter((citation) => citation.ok);
    const verified = cited(good).map((citation) => `• ${citation.description}`);
    const problems = verdict!.failures.map((failure) => `• ${describeFailure(failure)}`);
    return finish(
      'unverified',
      [
        "I couldn't verify my answer against the data, so I'm not showing it.",
        verified.length ? `Evidence I can point to:\n${verified.join('\n')}` : findings(),
        `What failed the check:\n${problems.join('\n')}`,
      ].join('\n'),
      good.map(({ call_id, item_id }) => ({ call_id, item_id })),
    );
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    if (timedOut || Date.now() >= deadline) return outOfBudget('time limit');
    return finish('error', `I couldn't reach the model service. Try again in a minute.\n${findings()}`);
  }
}
