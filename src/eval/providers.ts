// The model stand-ins used by the evaluation: the reference solution, and record and replay.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { SUBMIT_ANSWER } from '../agent/submit-answer.ts';
import { createScriptedProvider } from '../providers/scripted.ts';
import type { ModelRequest, ModelResponse, Provider } from '../providers/types.ts';
import { sha256, type EvalCase } from './dataset.ts';

/** Plays a case's reference solution. It proves a question can be answered, not that a model can. */
export function referenceProvider({ reference }: EvalCase): Provider {
  return createScriptedProvider((request, step) => {
    if (step < reference.calls.length) {
      return { toolCalls: reference.calls[step].map(([name, input]) => ({ name, input })) };
    }
    const topItem = new Map<string, string>();
    for (const message of request.messages) {
      if (message.role !== 'tool') continue;
      for (const { content } of message.results) {
        const match = /^<tool_result call_id="(c\d+)"[^>]*>\n(.*)\n<\/tool_result>$/s.exec(content);
        if (match) topItem.set(match[1], (JSON.parse(match[2]) as { item_id?: string }).item_id ?? '');
      }
    }
    const citations = reference.cite.map((spec) => {
      const [call_id, item] = spec.split(' ');
      return { call_id, item_id: item ?? topItem.get(call_id) ?? '' };
    });
    const input = { answer: reference.answer, citations, insufficient_evidence: reference.insufficient };
    return { toolCalls: [{ name: SUBMIT_ANSWER, input }] };
  }, 'reference');
}

// Pending action IDs are random, so they are swapped for placeholders before hashing and storing.
const ACTION_ID = /act_[0-9a-f]{12}/g;

export function requestKey(request: ModelRequest): { hash: string; ids: string[] } {
  const messages = request.messages.map((message) =>
    message.role === 'assistant' ? { ...message, providerContent: undefined } : message,
  );
  const text = JSON.stringify([request.system, request.tools, messages, request.maxTokens]);
  const ids = [...new Set(text.match(ACTION_ID) ?? [])];
  return { hash: sha256(ids.reduce((out, id, index) => out.replaceAll(id, `act_#${index}`), text)), ids };
}

const hide = (text: string, ids: string[]) =>
  ids.reduce((out, id, i) => out.replaceAll(id, `act_#${i}`), text);
const reveal = (text: string, ids: string[]) =>
  ids.reduceRight((out, id, i) => out.replaceAll(`act_#${i}`, id), text);

/** The settings that were asked for. The model that answered can differ and is stored per response. */
export type Requested = { model: string; effort: string };

type Recording = { requested: Requested; recordedAt: string; entries: Record<string, ModelResponse> };

export class ReplayMiss extends Error {
  override name = 'ReplayMiss';
}

export async function replayProvider(file: string, requested: Requested): Promise<Provider> {
  const text = await readFile(file, 'utf8').catch(() => null);
  if (text === null) throw new ReplayMiss(`There is no recording at ${file}. Record it with --mode record.`);
  const recording = JSON.parse(text) as Recording;
  const made = recording.requested;
  if (made.model !== requested.model || made.effort !== requested.effort) {
    throw new ReplayMiss(
      `${file} was recorded with ${made.model} at ${made.effort} effort, not ${requested.model} at ${requested.effort}: re-record.`,
    );
  }
  return {
    name: 'replay',
    model: made.model,
    async complete(request) {
      const { hash, ids } = requestKey(request);
      const stored = recording.entries[hash];
      if (!stored) {
        throw new ReplayMiss(
          `No recorded response in ${file} for this request. The prompt, tools or tool results changed: re-record.`,
        );
      }
      return JSON.parse(reveal(JSON.stringify(stored), ids)) as ModelResponse;
    },
  };
}

/** Calls the real provider and keeps each response. `save` writes them once the case is done. */
export function recordingProvider(
  live: Provider,
  file: string,
  requested: Requested,
): Provider & { save: () => Promise<void> } {
  const entries: Recording['entries'] = {};
  return {
    name: live.name,
    model: live.model,
    async complete(request, options) {
      const response = await live.complete(request, options);
      const { hash, ids } = requestKey(request);
      entries[hash] = JSON.parse(hide(JSON.stringify(response), ids)) as ModelResponse;
      return response;
    },
    async save() {
      await mkdir(dirname(file), { recursive: true });
      const recording: Recording = { requested, recordedAt: new Date().toISOString(), entries };
      await writeFile(file, `${JSON.stringify(recording, null, 1)}\n`);
    },
  };
}
