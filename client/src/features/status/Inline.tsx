// Renders the plan docs' markdown subset as React elements (no raw HTML), so
// text is escaped by React and links only ever carry http(s) hrefs.
import type { ReactNode } from 'react';
import { parseBlocks, tokenizeInline } from './markup';
import type { Block, InlineToken, ListNode } from './markup';
import styles from '../../styles/Status.module.scss';

function renderTokens(tokens: InlineToken[]): ReactNode[] {
  return tokens.map((t, i) => {
    switch (t.type) {
      case 'text':
        return t.text;
      case 'code':
        return <code key={i} className={styles.code}>{t.text}</code>;
      case 'bold':
        return <strong key={i} className={styles.bold}>{renderTokens(t.children)}</strong>;
      case 'link':
        return (
          <a key={i} href={t.href} target="_blank" rel="noreferrer noopener" className={styles.link}>
            {t.text}
          </a>
        );
    }
  });
}

export function Inline({ text }: { text: string }) {
  return <>{renderTokens(tokenizeInline(text))}</>;
}

function List({ ordered, items }: { ordered: boolean; items: ListNode[] }) {
  const Tag = ordered ? 'ol' : 'ul';
  return (
    <Tag className={ordered ? styles.olist : styles.ulist}>
      {items.map((item, i) => (
        <li key={i}>
          <Inline text={item.text} />
          {item.children.length > 0 && <ChildLists nodes={item.children} />}
        </li>
      ))}
    </Tag>
  );
}

function ChildLists({ nodes }: { nodes: ListNode[] }) {
  const groups: { ordered: boolean; items: ListNode[] }[] = [];
  for (const n of nodes) {
    const last = groups[groups.length - 1];
    if (last && last.ordered === n.ordered) last.items.push(n);
    else groups.push({ ordered: n.ordered, items: [n] });
  }
  return (
    <>
      {groups.map((g, i) => (
        <List key={i} ordered={g.ordered} items={g.items} />
      ))}
    </>
  );
}

function BlockView({ block }: { block: Block }) {
  return block.type === 'p' ? (
    <p className={styles.para}><Inline text={block.text} /></p>
  ) : (
    <List ordered={block.ordered} items={block.items} />
  );
}

export function Markdown({ body }: { body: string }) {
  return (
    <div className={styles.markdown}>
      {parseBlocks(body).map((b, i) => (
        <BlockView key={i} block={b} />
      ))}
    </div>
  );
}
