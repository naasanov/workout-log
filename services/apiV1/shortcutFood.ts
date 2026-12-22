// One-shot food logging for Shortcuts: the assistant runs detached in its own Chat History conversation
// and the server writes the entry it proposes once the run's stream ends.
import crypto from 'crypto';
import type { UIMessageChunk } from 'ai';
import * as conversations from '../conversations/store';
import * as nutritionStore from '../nutrition/store';
import { resolveAgentModel } from '../agent';
import { runInBackground, type RunStreamResult } from '../agent/runs';
import { streamNutritionChat } from '../nutrition/agent';
import type { EntryInput } from '../../shared/nutrition';

export interface ShortcutFoodInput {
    userUuid: string;
    prompt: string;
    /** Image data URLs; the model sees each one. */
    images: string[];
    selectedDate: string;
}

type ProposedEntry = {
    meal: EntryInput['meal'];
    name: string;
    source?: EntryInput['source'];
    barcode?: string | null;
    ingredients: any[];
};

function toEntryInput(selectedDate: string, p: ProposedEntry): EntryInput {
    return {
        localDate: selectedDate,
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

/** Passes the UI stream through untouched, then writes the first propose_entry output when it ends. */
function logProposedEntry(result: RunStreamResult, userUuid: string, selectedDate: string): RunStreamResult {
    return {
        toUIMessageStream: ((opts: any) => {
            const names = new Map<string, string>();
            let proposed: ProposedEntry | null = null;
            return (result.toUIMessageStream(opts) as ReadableStream<UIMessageChunk>).pipeThrough(
                new TransformStream<UIMessageChunk, UIMessageChunk>({
                    transform(chunk, controller) {
                        const c = chunk as any;
                        if (c.type === 'tool-input-available') names.set(c.toolCallId, c.toolName);
                        if (c.type === 'tool-output-available' && !proposed && names.get(c.toolCallId) === 'propose_entry') {
                            proposed = c.output as ProposedEntry;
                        }
                        controller.enqueue(chunk);
                    },
                    async flush() {
                        if (!proposed) throw new Error('The assistant did not produce a food entry');
                        await nutritionStore.createEntry(userUuid, toEntryInput(selectedDate, proposed));
                    },
                }),
            );
        }) as RunStreamResult['toUIMessageStream'],
    };
}

/** Starts the background run and returns once it is running; the caller answers "sent". */
export async function startShortcutFood(input: ShortcutFoodInput): Promise<{ runId: number; conversationId: number }> {
    const { userUuid, prompt, images, selectedDate } = input;
    const conversationId = await conversations.createShortcutConversation(userUuid);

    const parts: any[] = [{ type: 'text', text: prompt }];
    for (const image of images) {
        const match = image.match(/^data:([^;]+);base64,/);
        if (match) parts.push({ type: 'file', url: image, mediaType: match[1] });
    }
    const messageId = `shortcut-${crypto.randomBytes(6).toString('hex')}`;
    const message = { id: messageId, role: 'user' as const, parts };
    await conversations.appendMessage(userUuid, conversationId, messageId, 'user', parts);

    const runId = await runInBackground({
        userUuid,
        conversationId,
        kind: 'shortcut',
        model: resolveAgentModel(),
        effort: 'low',
        start: async (abortSignal, timing) => logProposedEntry(
            await streamNutritionChat({
                userUuid,
                selectedDate,
                messages: [message],
                effort: 'low',
                autoConfirm: true,
                usageFeature: 'shortcut_food',
                abortSignal,
                timing,
            }),
            userUuid,
            selectedDate,
        ),
    });
    return { runId, conversationId };
}
