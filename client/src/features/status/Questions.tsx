import { ChevronDown } from 'lucide-react';
import type { Plan } from './plan';
import { Inline, Markdown } from './Inline';
import styles from '../../styles/Status.module.scss';

export function Questions({ plan }: { plan: Plan }) {
  if (plan.questions.length === 0 && !plan.audit) return null;
  return (
    <section>
      <h2 className={styles.sectionTitle}>Open questions</h2>
      {plan.questions.length > 0 && (
        <ul className={`${styles.card} ${styles.questions}`}>
          {plan.questions.map((q, i) => (
            <li key={i}><Inline text={q} /></li>
          ))}
        </ul>
      )}
      {plan.audit && (
        <details className={`${styles.node} ${styles.kIdle} ${styles.auditNode}`}>
          <summary className={styles.summaryRow}>
            <div className={styles.grow}>
              <p className={styles.nodeTitle}>Audit notes</p>
              <p className={styles.small}>{plan.audit.title}</p>
            </div>
            <ChevronDown size={16} className={styles.chevron} aria-hidden />
          </summary>
          <div className={styles.detail}>
            <Markdown body={plan.audit.body} />
          </div>
        </details>
      )}
    </section>
  );
}
