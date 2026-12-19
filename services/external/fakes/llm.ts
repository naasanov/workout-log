// Scriptable fake chat model. Each entry in the script answers one model call (one agent
// step): plain text, or tool calls that the real agent loop then executes. The script lives
// in memory (setFakeLlmScript) or, when PEAK_FAKE_LLM_SCRIPT names a JSON file, in that file,
// which lets a separate test process script a running server. Empty script gives a default reply.
import fs from 'fs';
import { MockLanguageModelV4 } from 'ai/test';
import type { LanguageModel } from 'ai';

export interface FakeLlmStep {
  text?: string;
  toolCalls?: Array<{ toolName: string; input: unknown }>;
  /** Pause this long before each streamed chunk, so a test can reconnect or cancel mid-run. */
  delayMs?: number;
  /** Emit a provider error part after the text instead of finishing normally. */
  error?: string;
}

export const DEFAULT_FAKE_REPLY = 'Fake assistant: no scripted response.';

let memoryScript: FakeLlmStep[] = [];
let callCounter = 0;
/** Prompts of every model call since the last reset, for in-process assertions. */
export const fakeLlmCalls: unknown[] = [];

export function setFakeLlmScript(steps: FakeLlmStep[]): void {
  memoryScript = [...steps];
  fakeLlmCalls.length = 0;
}

export function resetFakeLlm(): void {
  setFakeLlmScript([]);
}

function takeNextStep(): FakeLlmStep | undefined {
  const file = process.env.PEAK_FAKE_LLM_SCRIPT;
  if (!file) return memoryScript.shift();
  let queue: FakeLlmStep[] = [];
  try {
    queue = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
  const step = queue.shift();
  fs.writeFileSync(file, JSON.stringify(queue));
  return step;
}

const USAGE = {
  inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 20, text: 20, reasoning: 0 },
};

function buildParts(step: FakeLlmStep) {
  const id = `fake-${++callCounter}`;
  const parts: any[] = [{ type: 'stream-start', warnings: [] }];
  const text = step.text ?? (step.toolCalls?.length ? undefined : DEFAULT_FAKE_REPLY);
  if (text !== undefined) {
    parts.push({ type: 'text-start', id });
    // Split into words so the client sees real streaming deltas.
    for (const word of text.split(/(?<=\s)/)) parts.push({ type: 'text-delta', id, delta: word });
    parts.push({ type: 'text-end', id });
  }
  for (const [i, call] of (step.toolCalls ?? []).entries()) {
    parts.push({
      type: 'tool-call',
      toolCallId: `${id}-call-${i}`,
      toolName: call.toolName,
      input: JSON.stringify(call.input ?? {}),
    });
  }
  if (step.error !== undefined) {
    parts.push({ type: 'error', error: new Error(step.error) });
    return parts;
  }
  parts.push({
    type: 'finish',
    usage: USAGE,
    finishReason: { unified: step.toolCalls?.length ? 'tool-calls' : 'stop', raw: undefined },
  });
  return parts;
}

function buildContent(step: FakeLlmStep) {
  const content: any[] = [];
  const text = step.text ?? (step.toolCalls?.length ? undefined : DEFAULT_FAKE_REPLY);
  if (text !== undefined) content.push({ type: 'text', text });
  for (const [i, call] of (step.toolCalls ?? []).entries()) {
    content.push({
      type: 'tool-call',
      toolCallId: `fake-gen-${++callCounter}-${i}`,
      toolName: call.toolName,
      input: JSON.stringify(call.input ?? {}),
    });
  }
  return content;
}

export function fakeLanguageModel(modelId: string): LanguageModel {
  return new MockLanguageModelV4({
    provider: 'fake',
    modelId,
    doGenerate: async (options: unknown) => {
      fakeLlmCalls.push(options);
      const step = takeNextStep() ?? {};
      return {
        content: buildContent(step),
        finishReason: { unified: step.toolCalls?.length ? 'tool-calls' : 'stop', raw: undefined },
        usage: USAGE,
        warnings: [],
      };
    },
    doStream: async (options: unknown) => {
      fakeLlmCalls.push(options);
      const step = takeNextStep() ?? {};
      const parts = buildParts(step);
      const delayMs = step.delayMs ?? 0;
      const signal = (options as { abortSignal?: AbortSignal }).abortSignal;
      let next = 0;
      return {
        stream: new ReadableStream({
          async pull(controller) {
            if (next >= parts.length) return controller.close();
            if (delayMs > 0 && next > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
            if (signal?.aborted) return controller.error(signal.reason ?? new Error('aborted'));
            controller.enqueue(parts[next++]);
          },
        }),
      };
    },
  }) as unknown as LanguageModel;
}
