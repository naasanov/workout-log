// Trims replayed chat history before it is converted to model messages (#325).
// Older turns keep text, propose_* calls (provider item-id metadata stripped
// so they replay as inline content, not a server-side reference) and barcode
// grounding; reasoning, other tool payloads and inline images are dropped or
// become compact placeholders.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ChatMessage = any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type MessagePart = any;

export const KEEP_FULL_TURNS = 2;

// Replayed history is part of the cached prompt prefix, so the trimmed region
// grows in whole blocks of turns. It changes once every TRIM_BLOCK_TURNS turns
// rather than every turn, which would rewrite the prefix on every request.
export const TRIM_BLOCK_TURNS = 4;

const IMAGE_PLACEHOLDER_TEXT = '[image attached earlier, not replayed]';

const REPLAYED_ASSISTANT_DATA = new Set(['data-stopped', 'data-proposalSummary']);
const FINISHED_TOOL_STATES = new Set(['output-available', 'output-error', 'output-denied']);

/** Follows a stopped reply in the model's history. */
export const STOP_NOTE = '[Note: the user stopped this reply before it finished.]';

export function isStopped(message: ChatMessage): boolean {
  return Array.isArray(message?.parts) && message.parts.some((p: MessagePart) => p?.type === 'data-stopped');
}

/** The model-facing text of the stored data parts; other data parts are UI-only. */
export function dataPartToText(part: MessagePart): { type: 'text'; text: string } | undefined {
  const data = part?.data;
  switch (part?.type) {
    case 'data-proposalNotes': {
      const lines = (data?.notes ?? []).map((n: { text: string }) => `- ${n.text}`).join('\n');
      return lines ? { type: 'text', text: `[Proposal updates since your last reply]\n${lines}` } : undefined;
    }
    case 'data-proposalSummary': {
      const ids = data?.ids?.length ? `, id ${data.ids.join(', ')}` : '';
      return { type: 'text', text: `[Confirmed by the user: ${data?.text} (${data?.kind}${ids})]` };
    }
    case 'data-imageExpired':
    case 'data-imageRedacted':
      return { type: 'text', text: '[image no longer available]' };
    default:
      return undefined;
  }
}

/** Gives every tool call without a result a 'cancelled' one, which the provider requires to accept a replay. */
export function settleToolCalls(parts: MessagePart[]): MessagePart[] {
  return parts.map((part: MessagePart) => {
    const isTool = toolName(part) !== null || part?.type === 'dynamic-tool';
    if (!isTool || FINISHED_TOOL_STATES.has(part.state) || part.payloadTrimmed) return part;
    const { providerExecuted, callProviderMetadata, resultProviderMetadata, output, rawInput, ...rest } = part;
    return { ...rest, input: part.input ?? rawInput ?? {}, state: 'output-error', errorText: 'cancelled' };
  });
}

/**
 * The parts to store for a reply that was stopped or failed. Its provider items may not exist
 * server-side, so reasoning and item ids go and the rest replays inline.
 */
export function partsForUnfinishedReply(parts: MessagePart[], stopped: boolean): MessagePart[] {
  const kept = settleToolCalls(parts.filter((p: MessagePart) => p?.type !== 'reasoning')).map(stripReplayProviderMetadata);
  return stopped ? [...kept, { type: 'data-stopped', data: {} }] : kept;
}

interface StoredForOverlay {
  id: number;
  message_id: string;
  role: string;
  parts: MessagePart[];
}

/**
 * Applies what only the server knows to the client's copy of the history: proposal notes sent with a
 * user message, and the stored form of a stopped or cut-off reply. Replays stay identical per turn.
 */
export function overlayStoredHistory(messages: ChatMessage[], stored: StoredForOverlay[]): ChatMessage[] {
  const byId = new Map<string, StoredForOverlay>();
  for (const row of stored) {
    byId.set(String(row.id), row);
    if (row.message_id) byId.set(row.message_id, row);
  }
  return messages.map((message) => {
    const row = byId.get(String(message?.id));
    if (!row || row.role !== message.role || !Array.isArray(message.parts)) return message;
    if (message.role === 'user') {
      const notes = row.parts.filter((p: MessagePart) => p?.type === 'data-proposalNotes');
      if (notes.length === 0) return message;
      return { ...message, parts: [...notes, ...message.parts.filter((p: MessagePart) => p?.type !== 'data-proposalNotes')] };
    }
    const unfinished = isStopped(row) || row.parts.some((p: MessagePart) => p?.errorText === 'cancelled');
    return unfinished ? { ...message, parts: row.parts } : message;
  });
}

function toolName(part: MessagePart): string | null {
  if (typeof part?.type !== 'string' || !part.type.startsWith('tool-')) return null;
  return part.type.slice('tool-'.length);
}

function toolPlaceholder(part: MessagePart): MessagePart {
  return { type: 'text', text: `[${toolName(part)} lookup result omitted to save space]` };
}

// With this metadata present, OpenAI replays a part as a reference to a
// stored server-side item instead of as inline content; referencing a text
// item without its reasoning partner (dropped by trimming) is what the
// Responses API rejects.
function stripReplayProviderMetadata(part: MessagePart): MessagePart {
  if (!part || typeof part !== 'object') return part;
  const { providerMetadata, callProviderMetadata, resultProviderMetadata, ...rest } = part;
  return rest;
}

// Returns null when nothing worth replaying remains, so the whole message is dropped.
function trimAssistantMessage(message: ChatMessage): ChatMessage | null {
  const parts: MessagePart[] = Array.isArray(message.parts) ? message.parts : [];
  const kept: MessagePart[] = [];
  for (const part of parts) {
    const name = toolName(part);
    if (part?.type === 'text' || name?.startsWith('propose_') || REPLAYED_ASSISTANT_DATA.has(part?.type)) {
      kept.push(stripReplayProviderMetadata(part));
    } else if (name !== null) {
      kept.push(toolPlaceholder(part));
    }
  }
  return kept.length === 0 ? null : { ...message, parts: kept };
}

// Barcode data parts stay, since streamChat replays every user message's barcode grounding.
function trimUserMessage(message: ChatMessage): ChatMessage {
  const parts: MessagePart[] = Array.isArray(message.parts) ? message.parts : [];
  const kept = parts.map((part: MessagePart) => (part?.type === 'file' ? { type: 'text', text: IMAGE_PLACEHOLDER_TEXT } : part));
  return { ...message, parts: kept };
}

function trimOlderMessage(message: ChatMessage): ChatMessage | null {
  if (message?.role === 'assistant') return trimAssistantMessage(message);
  if (message?.role === 'user') return trimUserMessage(message);
  return message;
}

/**
 * Never mutates its input. Messages outside the trimmed region are passed
 * through by reference, and at least the last KEEP_FULL_TURNS turns always are.
 */
export function trimHistoryForReplay(messages: ChatMessage[]): ChatMessage[] {
  if (!Array.isArray(messages)) return messages;

  const userIndices: number[] = [];
  messages.forEach((message, i) => {
    if (message?.role === 'user') userIndices.push(i);
  });

  const trimmableTurns = Math.max(0, userIndices.length - KEEP_FULL_TURNS);
  const trimmedTurns = Math.floor(trimmableTurns / TRIM_BLOCK_TURNS) * TRIM_BLOCK_TURNS;
  if (trimmedTurns === 0) return messages.slice();

  const cutoff = userIndices[trimmedTurns];
  const older: ChatMessage[] = [];
  for (let i = 0; i < cutoff; i++) {
    const trimmed = trimOlderMessage(messages[i]);
    if (trimmed !== null) older.push(trimmed);
  }
  return [...older, ...messages.slice(cutoff)];
}
