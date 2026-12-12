import type { StatusKind } from './plan';
import { KIND_CLASS, STATUS_META } from './statusMeta';
import styles from '../../styles/Status.module.scss';

export function StatusBadge({ kind }: { kind: StatusKind }) {
  const { label, icon: Icon } = STATUS_META[kind];
  return (
    <span className={`${styles.badge} ${styles[KIND_CLASS[kind]]}`}>
      <Icon size={12} aria-hidden />
      {label}
    </span>
  );
}
