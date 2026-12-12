import { ChevronDown } from 'lucide-react';
import type { Plan } from './plan';
import { findSection } from './markup';
import type { SetupSection } from './markup';
import { Inline, Markdown } from './Inline';
import { StatusBadge } from './StatusBadge';
import { KIND_CLASS } from './statusMeta';
import styles from '../../styles/Status.module.scss';

export function ManualSetup({ plan, sections }: { plan: Plan; sections: SetupSection[] }) {
  if (plan.manual.length === 0) return null;
  return (
    <section>
      <h2 className={styles.sectionTitle}>Manual setup</h2>
      <ul className={styles.manualList}>
        {plan.manual.map((item) => {
          const section = findSection(sections, item.name);
          return (
            <li key={item.name}>
              <details
                open={item.status.kind === 'needs-owner'}
                className={`${styles.node} ${styles[KIND_CLASS[item.status.kind]]} ${
                  item.status.kind === 'needs-owner' ? styles.nodeUrgent : ''
                }`}
              >
                <summary className={styles.summaryRow}>
                  <div className={styles.grow}>
                    <p className={styles.nodeTitle}>
                      {item.name}
                      {item.blocking && <span className={styles.blocking}>Blocking</span>}
                    </p>
                    <div className={styles.badgeRow}>
                      <StatusBadge kind={item.status.kind} />
                    </div>
                  </div>
                  <ChevronDown size={16} className={styles.chevron} aria-hidden />
                </summary>
                <div className={styles.detail}>
                  {item.description && (
                    <p className={styles.para}><Inline text={item.description} /></p>
                  )}
                  <p className={styles.para}>
                    <strong className={styles.bold}>Status: </strong>
                    <Inline text={item.status.text} />
                  </p>
                  {section && (
                    <div className={styles.steps}>
                      <h3 className={styles.subTitle}>Steps</h3>
                      <Markdown body={section.body} />
                    </div>
                  )}
                </div>
              </details>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
