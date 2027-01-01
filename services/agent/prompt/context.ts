// Volatile per-request prompt context: today's date, the user's goals/totals,
// recent meals, and per-turn flags. Every value here can differ between two
// requests from the SAME account, which is exactly why it is assembled
// separately and placed last by ./index.ts rather than inlined earlier.
import type { recentEntries } from '../../nutrition/store';

/**
 * One confirmed propose_mutation resolution worth surfacing back to the
 * model -- a trimmed view of services/conversations/store.ts's
 * ProposalResolutionRow (just the fields the prompt renders), so this module
 * doesn't need to depend on the conversations store's full row shape.
 */
export interface ConfirmedResult {
  kind: string;
  display_name: string | null;
  result: unknown;
}

export interface VolatileContextInput {
  /** YYYY-MM-DD, the user's real local date. Relative days resolve against it, never `selectedDate`. */
  today: string;
  /** HH:mm (24h), the user's real local time; used to infer the meal. Omitted by callers without a client clock. */
  localTime?: string;
  /** ISO-8601 date string: YYYY-MM-DD — the day the user is currently viewing */
  selectedDate: string;
  /** Name of the client tab the user is currently on (e.g. "workouts", "nutrition"). */
  tab?: string;
  /** The specific resource the user is currently focused on within their tab, if any. */
  focusedResource?: { type: string; id: string | number };
  goalsLine: string;
  todayTotals: { calories: number; protein_g: number; carbs_g: number; fat_g: number };
  recentEntries: Awaited<ReturnType<typeof recentEntries>>;
  /** When true, instructs the agent to log the entry immediately without asking follow-up questions. */
  autoConfirm?: boolean;
  /**
   * How many proposals the user denied since their previous message. Transient
   * per-turn signal (the client passes it in the request body) folded into the
   * system prompt so the agent reconsiders — kept out of the visible user message.
   */
  deniedProposalCount?: number;
  /**
   * Confirmed propose_mutation resolutions carrying a structured result
   * (e.g. `{ id }`, or one such entry per batch item), most recent last.
   * Fetched server-side from proposal_resolutions for this conversation
   * (see routes/chat.ts) rather than tracked by the client, since it must
   * survive a reload the way deniedProposalCount need not.
   */
  confirmedResults?: ConfirmedResult[];
  /** Units, bio, target weight and the running workout, one line each; 'plans' toolset only. */
  profileLines?: string[];
}

/** Build a compact text summary of recent entries for the system prompt context block. */
function summariseEntries(entries: VolatileContextInput['recentEntries']): string {
  if (entries.length === 0) return '(none)';
  return entries
    .map((e) => {
      const macros = `${Math.round(e.calories)} kcal, ${Math.round(e.protein_g)}g P, ${Math.round(e.carbs_g)}g C, ${Math.round(e.fat_g)}g F`;
      return `  • ${e.date} ${e.meal}: ${e.name} — ${macros}`;
    })
    .join('\n');
}

/** Assemble the volatile tail of the system prompt from this request's context. */
export function buildVolatileContext({
  today,
  localTime,
  selectedDate,
  tab,
  focusedResource,
  goalsLine,
  todayTotals,
  recentEntries,
  autoConfirm,
  deniedProposalCount,
  confirmedResults,
  profileLines,
}: VolatileContextInput): string {
  // A viewed day other than today is surfaced on its own line, and the totals
  // are labeled with it, so the model never treats the viewed day as now.
  const viewingOtherDay = selectedDate !== today;
  const totalsLabel = viewingOtherDay ? `${selectedDate} so far` : `Today (${today}) so far`;

  let block = `\
TODAY'S DATE: ${today}${localTime ? `\nUSER LOCAL TIME: ${localTime}` : ''}${viewingOtherDay ? `\nVIEWING DAY: ${selectedDate}` : ''}

## User context
**Goals:** ${goalsLine || 'not set'}
**${totalsLabel}:** ${Math.round(todayTotals.calories)} kcal, ${Math.round(todayTotals.protein_g)}g P, ${Math.round(todayTotals.carbs_g)}g C, ${Math.round(todayTotals.fat_g)}g F

**Recent meals (last 3 days):**
${summariseEntries(recentEntries)}`;

  if (profileLines?.length) block += `\n\n**About the user:**\n${profileLines.map((l) => `  • ${l}`).join('\n')}`;

  // Where the user is looking right now, for resolving vague references like
  // "this exercise" or "today" -- not a restriction on what you may query.
  // You can still look up any resource on any tab.
  const location = [
    tab ? `tab: ${tab}` : null,
    focusedResource ? `focused on ${focusedResource.type} #${focusedResource.id}` : null,
  ].filter(Boolean).join(', ');
  if (location) {
    block += `\n\n**Viewing:** ${location} -- resolves vague refs like "this"/"today"; not restrictive, query any resource.`;
  }

  if (autoConfirm) {
    block += '\n\nIMPORTANT: This is an automated API call. Do NOT ask any follow-up questions. Do NOT ask for confirmation. Log the food immediately based on the prompt provided. Use your best judgment on quantities and macros. Cover every food the prompt names, using as many propose_entry calls as you need (one per meal or dish), and call propose_entry as soon as you have identified each food and estimated its portion.';
  }

  const denied = deniedProposalCount ?? 0;
  if (denied > 0) {
    block += `\n\nIMPORTANT: The user just DENIED your ${denied > 1 ? 'previous proposals' : 'previous proposal'} (the propose_entry/propose_custom_food card${denied > 1 ? 's' : ''} above). Do not simply re-send the same proposal — reconsider your approach based on their latest message, and adjust the food, portion, or macros accordingly before proposing again.`;
  }

  if (confirmedResults && confirmedResults.length > 0) {
    const lines = confirmedResults
      .map((r) => `  • ${r.kind}${r.display_name ? ` "${r.display_name}"` : ''}: ${JSON.stringify(r.result)}`)
      .join('\n');
    block += `\n\n**Recently confirmed changes:**\n${lines}`;
  }

  return block;
}
