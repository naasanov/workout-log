// The one-line preview under a chat in Chat History, and the highlighted snippet for a search match.

export const PREVIEW_MAX = 120;
const LEAD = 40;

export function stripMarkdown(text: string): string {
  return text
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*\|?[\s:|-]*-{3,}[\s:|-]*$/gm, ' ')
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+\.\s+)/gm, '')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/(^|\s)[*_](\S(?:[^*_\n]*\S)?)[*_](?=\s|[.,!?]|$)/g, '$1$2')
    .replace(/\|/g, ' ');
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

export function previewOf(text: string): string {
  const line = oneLine(stripMarkdown(text));
  return line.length > PREVIEW_MAX ? `${line.slice(0, PREVIEW_MAX - 1).trimEnd()}…` : line;
}

export interface Snippet {
  preview: string;
  match: { start: number; length: number };
}

/** Up to 120 characters around the first case-insensitive match, or null when the text has none. */
export function snippetAround(text: string, term: string): Snippet | null {
  const needle = oneLine(term).toLowerCase();
  // A term made of markdown syntax only survives in the unstripped text.
  for (const line of [oneLine(stripMarkdown(text)), oneLine(text)]) {
    const at = line.toLowerCase().indexOf(needle);
    if (at < 0) continue;
    const from = Math.max(0, Math.min(at - LEAD, line.length - PREVIEW_MAX + 2));
    const length = Math.min(needle.length, PREVIEW_MAX - 2);
    const prefix = from > 0 ? '…' : '';
    let body = line.slice(from, from + PREVIEW_MAX - prefix.length);
    if (from + body.length < line.length) body = `${body.slice(0, -1)}…`;
    return { preview: prefix + body, match: { start: at - from + prefix.length, length } };
  }
  return null;
}

export const escapeLike = (term: string) => term.replace(/[\\%_]/g, '\\$&');
