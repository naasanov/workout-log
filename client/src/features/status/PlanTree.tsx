import { ChevronDown, Flag, MapPin } from 'lucide-react';
import { currentItem } from './plan';
import type { Plan, PlanGate, PlanItem, PlanPhase, PlanTask } from './plan';
import { Inline } from './Inline';
import { StatusBadge } from './StatusBadge';
import { KIND_CLASS, OPEN_KINDS, STATUS_META } from './statusMeta';
import styles from '../../styles/Status.module.scss';

export function PlanTree({ plan }: { plan: Plan }) {
  const current = currentItem(plan);
  return (
    <section>
      <h2 className={styles.sectionTitle}>Plan</h2>
      <ol className={styles.tree}>
        {plan.phases.map((phase) => (
          <PhaseNode key={phase.number} phase={phase} current={current} />
        ))}
      </ol>
    </section>
  );
}

function phaseKind(phase: PlanPhase) {
  const kinds = phase.items.map((i) => i.status.kind);
  if (kinds.length && kinds.every((k) => k === 'done')) return 'done' as const;
  if (kinds.some((k) => k !== 'not-started')) return 'in-progress' as const;
  return 'not-started' as const;
}

type Chunk = { group?: string; items: PlanItem[] };

/** Splits a phase's items into runs that share a parallel group. */
function chunkItems(items: PlanItem[]): Chunk[] {
  const chunks: Chunk[] = [];
  for (const item of items) {
    const group = item.type === 'task' ? item.group : undefined;
    const last = chunks[chunks.length - 1];
    if (last && group && last.group === group) last.items.push(item);
    else chunks.push({ group, items: [item] });
  }
  return chunks;
}

function PhaseNode({ phase, current }: { phase: PlanPhase; current: PlanItem | null }) {
  const kind = phaseKind(phase);
  const tasks = phase.items.filter((i) => i.type === 'task');
  const done = tasks.filter((t) => t.status.kind === 'done').length;
  const Icon = STATUS_META[kind].icon;
  return (
    <li className={`${styles.phase} ${styles[KIND_CLASS[kind]]}`}>
      <span className={styles.phaseNode}>
        {kind === 'done' ? <Icon size={16} aria-hidden /> : phase.number}
      </span>
      <div className={styles.phaseHead}>
        <h3 className={styles.phaseTitle}>
          <span className={styles.muted}>Phase {phase.number}</span> {phase.title}
        </h3>
        {tasks.length > 0 && (
          <span className={styles.phaseCount}>
            {done}/{tasks.length}
          </span>
        )}
      </div>
      <div className={styles.items}>
        {chunkItems(phase.items).map((chunk, i) => {
          const nodes = chunk.items.map((item) =>
            item.type === 'gate' ? (
              <GateNode key={`g${item.number}`} gate={item} here={item === current} />
            ) : (
              <TaskNode key={item.id} task={item} here={item === current} />
            ),
          );
          if (chunk.group && chunk.items.length > 1) {
            return (
              <div key={i} className={styles.group}>
                <p className={styles.groupLabel}>Parallel group {chunk.group} (can run together)</p>
                <div className={styles.items}>{nodes}</div>
              </div>
            );
          }
          return <div key={i}>{nodes}</div>;
        })}
      </div>
    </li>
  );
}

function HereMarker() {
  return (
    <span className={styles.here}>
      <MapPin size={11} aria-hidden /> You are here
    </span>
  );
}

function Detail({ description, statusText }: { description: string; statusText: string }) {
  return (
    <div className={styles.detail}>
      {description && <p className={styles.para}><Inline text={description} /></p>}
      <p className={styles.para}>
        <strong className={styles.bold}>Status: </strong>
        <Inline text={statusText} />
      </p>
    </div>
  );
}

function TaskNode({ task, here }: { task: PlanTask; here: boolean }) {
  return (
    <details
      open={OPEN_KINDS.includes(task.status.kind)}
      className={`${styles.node} ${styles[KIND_CLASS[task.status.kind]]} ${here ? styles.nodeHere : ''}`}
    >
      <summary className={styles.summaryRow}>
        <div className={styles.grow}>
          {here && <HereMarker />}
          <p className={styles.nodeTitle}>
            <span className={styles.itemId}>{task.id}</span>
            {task.title}
          </p>
          <div className={styles.badgeRow}>
            <StatusBadge kind={task.status.kind} />
            {task.group && <span className={styles.small}>Group {task.group}</span>}
          </div>
        </div>
        <ChevronDown size={16} className={styles.chevron} aria-hidden />
      </summary>
      <Detail description={task.description} statusText={task.status.text} />
    </details>
  );
}

function GateNode({ gate, here }: { gate: PlanGate; here: boolean }) {
  return (
    <details
      open={OPEN_KINDS.includes(gate.status.kind)}
      className={`${styles.node} ${styles.gate} ${styles[KIND_CLASS[gate.status.kind]]} ${here ? styles.nodeHere : ''}`}
    >
      <summary className={styles.summaryRow}>
        <div className={styles.grow}>
          {here && <HereMarker />}
          <p className={styles.gateLabel}>
            <Flag size={12} aria-hidden /> Review gate {gate.number}
          </p>
          <p className={styles.nodeTitle}>{gate.title}</p>
          <div className={styles.badgeRow}>
            <StatusBadge kind={gate.status.kind} />
          </div>
        </div>
        <ChevronDown size={16} className={styles.chevron} aria-hidden />
      </summary>
      <Detail description={gate.description} statusText={gate.status.text} />
    </details>
  );
}
