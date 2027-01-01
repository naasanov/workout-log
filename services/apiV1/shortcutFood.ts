// Background food logging, shared by the Log food Shortcut and in-app Quick add: the assistant runs
// detached in its own Chat History conversation and the server writes every entry it proposes.
import crypto from 'crypto';
import type { UIMessageChunk } from 'ai';
import { ResultSetHeader, RowDataPacket } from 'mysql2';
import pool from '../../database';
import * as conversations from '../conversations/store';
import * as nutritionStore from '../nutrition/store';
import { resolveAgentModel } from '../agent';
import { runInBackground, type RunStatus, type RunStreamResult } from '../agent/runs';
import { streamNutritionChat } from '../nutrition/agent';
import { featureForRun } from '../nutrition/usage';
import withTransaction from '../../utils/withTransaction';
import type { EntryInput } from '../../shared/nutrition';

export const MAX_ENTRY_IMAGES = 6;
export const IMAGE_DATA_URL = /^data:image\/[^;]+;base64,.+$/;

export interface ShortcutFoodInput {
    userUuid: string;
    prompt: string;
    /** Image data URLs; the model sees each one. */
    images: string[];
    selectedDate: string;
}

export interface BackgroundFoodInput extends ShortcutFoodInput {
    kind: 'shortcut' | 'quick_add';
    /** HH:mm on the user's clock, used to infer the meal. */
    localTime?: string;
    /** Title until entries are logged; the message text when omitted. */
    title?: string;
}

type ProposedEntry = {
    date?: string;
    meal: EntryInput['meal'];
    name: string;
    source?: EntryInput['source'];
    barcode?: string | null;
    ingredients: any[];
};

type Proposal = { toolCallId: string; entry: ProposedEntry };
type LoggedEntry = { toolCallId: string; id: number; meal: EntryInput['meal']; name: string; calories: number };

function toEntryInput(selectedDate: string, p: ProposedEntry): EntryInput {
    return {
        localDate: p.date ?? selectedDate,
        meal: p.meal,
        name: p.name,
        source: p.source ?? 'text',
        barcode: p.barcode ?? null,
        // An ingredient carries a gram weight or a serving basis, never both; null grams is legitimate.
        ingredients: p.ingredients.map((ing) => ({
            name: ing.name,
            grams: ing.grams ?? null,
            source: ing.source,
            source_ref: ing.source_ref ?? null,
            calories: ing.calories,
            protein_g: ing.protein_g,
            carbs_g: ing.carbs_g,
            fat_g: ing.fat_g,
            fiber_g: ing.fiber_g ?? null,
            sugar_g: ing.sugar_g ?? null,
            sodium_mg: ing.sodium_mg ?? null,
            serving_qty: ing.serving_qty ?? null,
            serving_label: ing.serving_label ?? null,
        })),
    };
}

/** Writes every proposed entry and records it against the run, all or none. */
async function writeEntries(userUuid: string, selectedDate: string, runId: number, proposals: Proposal[]): Promise<LoggedEntry[]> {
    return withTransaction(async (conn) => {
        const logged: LoggedEntry[] = [];
        for (const { toolCallId, entry } of proposals) {
            const input = toEntryInput(selectedDate, entry);
            const { id } = await nutritionStore.createEntry(userUuid, input);
            await conn.query<ResultSetHeader>(
                'INSERT INTO assistant_run_entries (run_id, entry_id, tool_call_id) VALUES (?, ?, ?)',
                [runId, id, toolCallId],
            );
            const calories = input.ingredients.reduce((sum, i) => sum + (i.calories ?? 0), 0);
            logged.push({ toolCallId, id, meal: entry.meal, name: entry.name, calories });
        }
        return logged;
    });
}

/** Passes the UI stream through untouched, then writes the propose_entry outputs when it ends. */
function logProposedEntries(
    result: RunStreamResult,
    signal: AbortSignal,
    write: (proposals: Proposal[]) => Promise<void>,
): RunStreamResult {
    return {
        toUIMessageStream: ((opts: any) => {
            const names = new Map<string, string>();
            const proposals: Proposal[] = [];
            return (result.toUIMessageStream(opts) as ReadableStream<UIMessageChunk>).pipeThrough(
                new TransformStream<UIMessageChunk, UIMessageChunk>({
                    transform(chunk, controller) {
                        const c = chunk as any;
                        if (c.type === 'tool-input-available') names.set(c.toolCallId, c.toolName);
                        if (c.type === 'tool-output-available' && names.get(c.toolCallId) === 'propose_entry') {
                            proposals.push({ toolCallId: c.toolCallId, entry: c.output as ProposedEntry });
                        }
                        controller.enqueue(chunk);
                    },
                    async flush() {
                        if (signal.aborted) return;
                        if (proposals.length === 0) throw new Error('The assistant did not produce a food entry');
                        await write(proposals);
                    },
                }),
            );
        }) as RunStreamResult['toUIMessageStream'],
    };
}

/** "Logged lunch · 640 kcal", counting entries instead when they span meals. */
export function templateTitle(logged: Array<{ meal: string; calories: number }>): string {
    const meals = new Set(logged.map((e) => e.meal));
    const what = meals.size === 1 ? logged[0].meal : `${logged.length} foods`;
    const calories = Math.round(logged.reduce((sum, e) => sum + e.calories, 0));
    return `Logged ${what} · ${calories.toLocaleString('en-US')} kcal`;
}

async function appendReply(userUuid: string, conversationId: number, text: string): Promise<void> {
    const messageId = `note-${crypto.randomBytes(6).toString('hex')}`;
    await conversations.appendMessage(userUuid, conversationId, messageId, 'assistant', [{ type: 'text', text }]);
}

/** Starts the background run and returns once it is running. */
export async function startBackgroundFood(input: BackgroundFoodInput): Promise<{ runId: number; conversationId: number }> {
    const { userUuid, prompt, images, selectedDate, kind, localTime } = input;
    const conversationId = await conversations.createBackgroundConversation(userUuid, kind, input.title ?? null);

    const parts: any[] = [{ type: 'text', text: prompt }];
    for (const image of images) {
        const match = image.match(/^data:([^;]+);base64,/);
        if (match) parts.push({ type: 'file', url: image, mediaType: match[1] });
    }
    const messageId = `${kind}-${crypto.randomBytes(6).toString('hex')}`;
    const message = { id: messageId, role: 'user' as const, parts };
    await conversations.appendMessage(userUuid, conversationId, messageId, 'user', parts);

    let logged: LoggedEntry[] = [];
    const settle = async (_runId: number, status: RunStatus, error: string | null) => {
        for (const e of logged) {
            await conversations.saveResolution(userUuid, conversationId, e.toolCallId, 'entry', 'confirmed',
                `Logged ${e.name}, ${Math.round(e.calories)} kcal`.slice(0, 255), { id: e.id });
        }
        if (logged.length > 0) {
            await pool.query(
                `UPDATE conversations SET title = ?, updated_at = updated_at WHERE id = ? AND title_source = 'template'`,
                [templateTitle(logged), conversationId],
            );
        }
        if (status === 'failed') await appendReply(userUuid, conversationId, `Couldn't log this: ${error}`);
    };

    const runId = await runInBackground({
        userUuid,
        conversationId,
        kind,
        model: resolveAgentModel(),
        effort: 'low',
        onSettled: settle,
        start: async (abortSignal, timing, id) => logProposedEntries(
            await streamNutritionChat({
                userUuid,
                selectedDate,
                localTime,
                messages: [message],
                effort: 'low',
                autoConfirm: true,
                usageFeature: featureForRun(kind),
                abortSignal,
                timing,
            }),
            abortSignal,
            async (proposals) => { logged = await writeEntries(userUuid, selectedDate, id, proposals); },
        ),
    });
    return { runId, conversationId };
}

/** The Shortcut's one-shot log; the caller answers "sent". */
export function startShortcutFood(input: ShortcutFoodInput): Promise<{ runId: number; conversationId: number }> {
    return startBackgroundFood({ ...input, kind: 'shortcut' });
}

export interface OwnedQuickAdd {
    status: RunStatus;
    error: string | null;
    conversationId: number;
    title: string | null;
}

/** The user's quick add run, or null when it is missing, not theirs, or its chat was deleted. */
export async function getQuickAdd(userUuid: string, runId: number): Promise<OwnedQuickAdd | null> {
    const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT r.status, r.error, r.conversation_id AS conversationId, c.title
         FROM assistant_runs r JOIN conversations c ON c.id = r.conversation_id
         WHERE r.id = ? AND r.user_uuid = UUID_TO_BIN(?) AND r.kind = 'quick_add' AND c.deleted_at IS NULL`,
        [runId, userUuid],
    );
    return rows.length > 0 ? (rows[0] as OwnedQuickAdd) : null;
}

async function liveEntryIds(runId: number): Promise<number[]> {
    const [rows] = await pool.query<RowDataPacket[]>(
        'SELECT entry_id FROM assistant_run_entries WHERE run_id = ? AND removed_at IS NULL ORDER BY entry_id',
        [runId],
    );
    return rows.map((r) => r.entry_id as number);
}

/** The entries a run logged that still exist. */
export async function loggedEntries(userUuid: string, runId: number) {
    const entries = await Promise.all((await liveEntryIds(runId)).map((id) => nutritionStore.getEntry(userUuid, id)));
    return entries.filter((e) => e !== null);
}

/** Removes everything a run logged. Repeating it removes nothing more. Returns how many entries went. */
export async function undoQuickAdd(userUuid: string, runId: number, conversationId: number): Promise<number> {
    let removed = 0;
    for (const id of await liveEntryIds(runId)) {
        if (await nutritionStore.deleteEntry(userUuid, id)) removed += 1;
        await pool.query('UPDATE assistant_run_entries SET removed_at = NOW() WHERE run_id = ? AND entry_id = ?', [runId, id]);
    }
    if (removed > 0) {
        await appendReply(userUuid, conversationId, `Undone: removed ${removed === 1 ? 'the logged entry' : `${removed} logged entries`}.`);
    }
    return removed;
}
