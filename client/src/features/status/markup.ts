// Parsers for the small markdown subset used by the plan docs: inline spans
// (bold, code, links, bare URLs) and paragraphs with nested lists. They emit
// plain data, never HTML, so the renderer builds React elements from them.
// Pure and dependency-free so scripts/statusPlan.test.js can load it under Node.

export const DOCS_BASE = 'https://github.com/naasanov/workout-log/blob/overhaul/peak/docs/';

export type InlineToken =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'bold'; children: InlineToken[] }
  | { type: 'link'; href: string; text: string };

const TOKEN = /(`[^`]+`|\*\*.+?\*\*|\[[^\]]+\]\([^)]+\)|https?:\/\/[^\s)`]+)/;

/** Resolves a doc link to an absolute http(s) URL, or null when it is not safe to link. */
export function resolveHref(href: string): string | null {
  const h = href.trim();
  if (/^https?:\/\//i.test(h)) return h;
  if (h.startsWith('#')) return `${DOCS_BASE}manual-setup.md${h}`;
  if (/^[a-z][a-z0-9+.-]*:/i.test(h) || h.startsWith('//')) return null;
  return DOCS_BASE + h.replace(/^\.\//, '');
}

/** Splits text into inline tokens. Never throws. */
export function tokenizeInline(text: string): InlineToken[] {
  const out: InlineToken[] = [];
  text.split(TOKEN).forEach((part, i) => {
    if (i % 2 === 0) {
      if (part) out.push({ type: 'text', text: part });
      return;
    }
    if (part.startsWith('`')) {
      out.push({ type: 'code', text: part.slice(1, -1) });
    } else if (part.startsWith('**')) {
      out.push({ type: 'bold', children: tokenizeInline(part.slice(2, -2)) });
    } else if (part.startsWith('[')) {
      const m = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
      const href = m ? resolveHref(m[2]) : null;
      if (m && href) out.push({ type: 'link', href, text: m[1] });
      else out.push({ type: 'text', text: m ? m[1] : part });
    } else {
      const url = part.replace(/[.,;:!?]+$/, '');
      out.push({ type: 'link', href: url, text: url });
      if (part.length > url.length) out.push({ type: 'text', text: part.slice(url.length) });
    }
  });
  return out;
}

export type SetupSection = { heading: string; body: string };

/** Splits the setup doc into sections keyed by `##` heading. Never throws. */
export function parseSetupDoc(markdown: string): SetupSection[] {
  const raw: { heading: string; lines: string[] }[] = [];
  let current: { heading: string; lines: string[] } | null = null;
  try {
    for (const line of markdown.split(/\r?\n/)) {
      const h = /^##\s+(.+?)\s*$/.exec(line);
      if (h) {
        current = { heading: h[1], lines: [] };
        raw.push(current);
      } else if (/^#\s/.test(line)) {
        current = null;
      } else if (current) {
        current.lines.push(line);
      }
    }
  } catch {
    // Returns whatever was parsed before the failure.
  }
  return raw.map((s) => ({ heading: s.heading, body: s.lines.join('\n').trim() }));
}

/** Finds the section whose heading equals the name, ignoring case. */
export function findSection(sections: SetupSection[], name: string): SetupSection | undefined {
  const n = name.trim().toLowerCase();
  return sections.find((s) => s.heading.trim().toLowerCase() === n);
}

export type ListNode = {
  ordered: boolean;
  text: string;
  indent: number;
  children: ListNode[];
};

export type Block =
  | { type: 'p'; text: string }
  | { type: 'list'; ordered: boolean; items: ListNode[] };

const LIST_LINE = /^(\s*)(?:(\d+)\.|[-*])\s+(.*)$/;

/** Parses paragraphs and nested lists. */
export function parseBlocks(body: string): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  let stack: ListNode[] = [];
  let top: Extract<Block, { type: 'list' }> | null = null;

  const flushPara = () => {
    if (para.length) blocks.push({ type: 'p', text: para.join(' ') });
    para = [];
  };

  for (const line of body.split(/\r?\n/)) {
    if (!line.trim()) {
      flushPara();
      stack = [];
      top = null;
      continue;
    }
    const m = LIST_LINE.exec(line);
    if (m) {
      flushPara();
      const node: ListNode = {
        ordered: m[2] !== undefined,
        text: m[3],
        indent: m[1].length,
        children: [],
      };
      while (stack.length && stack[stack.length - 1].indent >= node.indent) stack.pop();
      const parent = stack[stack.length - 1];
      if (parent) {
        parent.children.push(node);
      } else {
        if (!top || top.ordered !== node.ordered) {
          top = { type: 'list', ordered: node.ordered, items: [] };
          blocks.push(top);
        }
        top.items.push(node);
      }
      stack.push(node);
    } else if (stack.length) {
      stack[stack.length - 1].text += ` ${line.trim()}`;
    } else {
      para.push(line.trim());
    }
  }
  flushPara();
  return blocks;
}
