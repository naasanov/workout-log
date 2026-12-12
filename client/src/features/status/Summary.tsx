import { Hand, MapPin, OctagonAlert } from 'lucide-react';
import { allItems, currentItem } from './plan';
import type { Plan, PlanTask, StatusKind } from './plan';
import { Inline } from './Inline';
import { StatusBadge } from './StatusBadge';
import { KIND_CLASS, STATUS_META } from './statusMeta';
import styles from '../../styles/Status.module.scss';

const LEGEND: StatusKind[] = ['done', 'in-progress', 'review', 'needs-owner', 'blocked', 'not-started'];

export function Summary({ plan }: { plan: Plan }) {
  const items = allItems(plan);
  const tasks = items.filter((i): i is PlanTask => i.type === 'task');
  const counts = Object.fromEntries(LEGEND.map((k) => [k, 0])) as Record<StatusKind, number>;
  for (const t of tasks) counts[t.status.kind]++;
  const pct = tasks.length ? Math.round((counts.done / tasks.length) * 100) : 0;

  const gates = items.filter((i) => i.type === 'gate');
  const gatesDone = gates.filter((g) => g.status.kind === 'done').length;
  const reviewGates = gates.filter((g) => g.status.kind === 'review');
  const ownerItems = plan.manual.filter((m) => m.status.kind === 'needs-owner');
  const owedItems = plan.manual.filter((m) => m.status.kind !== 'done' && m.status.kind !== 'needs-owner');
  const urgent = reviewGates.length + ownerItems.length > 0;
  const current = currentItem(plan);

  return (
    <div className={styles.summary}>
      <section className={styles.card}>
        <div className={styles.progressHead}>
          <h2 className={styles.cardTitle}>Overall progress</h2>
          <p className={styles.progressCount}>
            <span className={styles.big}>{counts.done}</span> / {tasks.length} tasks
          </p>
        </div>
        <div className={styles.bar} role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <div className={styles.barFill} style={{ width: `${pct}%` }} />
        </div>
        <ul className={styles.legend}>
          {LEGEND.filter((k) => counts[k] > 0 || k === 'done' || k === 'in-progress' || k === 'not-started').map((k) => (
            <li key={k} className={`${styles.legendItem} ${styles[KIND_CLASS[k]]}`}>
              <span className={styles.dot} />
              <span className={styles.legendCount}>{counts[k]}</span>
              <span className={styles.muted}>{STATUS_META[k].label}</span>
            </li>
          ))}
        </ul>
        <p className={styles.small}>
          {gatesDone} of {gates.length} review gates passed
        </p>
      </section>

      {current && (
        <section className={styles.card}>
          <h2 className={styles.cardTitle}>
            <MapPin size={15} aria-hidden /> {current.status.kind === 'in-progress' ? 'Working on' : 'Up next'}
          </h2>
          <p className={styles.currentTitle}>
            {current.type === 'task' ? (
              <>
                <span className={styles.itemId}>{current.id}</span>
                {current.title}
              </>
            ) : (
              <>Gate {current.number}: {current.title}</>
            )}
          </p>
          <StatusBadge kind={current.status.kind} />
        </section>
      )}

      <section className={`${styles.card} ${urgent ? styles.needsYou : ''}`}>
        <h2 className={styles.cardTitle}>
          <Hand size={15} aria-hidden /> Needs you
        </h2>
        {!urgent && owedItems.length === 0 && (
          <p className={styles.cardNote}>Nothing is waiting on you right now.</p>
        )}
        {!urgent && owedItems.length > 0 && (
          <p className={styles.cardNote}>No reviews or blocked hand-offs right now.</p>
        )}
        {urgent && (
          <ul className={styles.needsList}>
            {reviewGates.map((g) => (
              <li key={`g${g.type === 'gate' ? g.number : ''}`}>
                <p className={styles.needsName}>
                  Review gate {g.type === 'gate' ? g.number : ''}: {g.type === 'gate' ? g.title : ''}
                </p>
                <p className={styles.muted}><Inline text={g.status.text} /></p>
              </li>
            ))}
            {ownerItems.map((m) => (
              <li key={m.name}>
                <p className={styles.needsName}>
                  <OctagonAlert size={14} aria-hidden /> {m.name}
                  {m.blocking && <span className={styles.blocking}>Blocking</span>}
                </p>
                <p className={styles.muted}><Inline text={m.status.text} /></p>
              </li>
            ))}
          </ul>
        )}
        {owedItems.length > 0 && (
          <>
            <h3 className={styles.subTitle}>Manual setup still owed</h3>
            <ul className={styles.owedList}>
              {owedItems.map((m) => (
                <li key={m.name}>
                  <span>
                    {m.name}
                    {m.blocking && <span className={styles.blocking}>Blocking</span>}
                  </span>
                  <StatusBadge kind={m.status.kind} />
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </div>
  );
}
