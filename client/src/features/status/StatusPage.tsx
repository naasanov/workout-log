// Public build-status page at /status. Standalone: no header, auth gating or
// app layout. Renders docs/execution-plan.md and docs/manual-setup.md fetched
// from GitHub, refreshed every minute.
import { useEffect, useState } from 'react';
import { ExternalLink, TriangleAlert } from 'lucide-react';
import { PLAN_GITHUB_URL, REFETCH_MS, useStatusData } from './useStatusData';
import { Summary } from './Summary';
import { PlanTree } from './PlanTree';
import { ManualSetup } from './ManualSetup';
import { Questions } from './Questions';
import styles from '../../styles/Status.module.scss';

const TITLE = 'Peak overhaul status';

// Adds a noindex robots tag and page title for the lifetime of the page.
function useNoIndex() {
  useEffect(() => {
    const previousTitle = document.title;
    document.title = TITLE;
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex';
    document.head.appendChild(meta);
    return () => {
      document.title = previousTitle;
      meta.remove();
    };
  }, []);
}

function Skeleton() {
  return (
    <div className={styles.skeletons} aria-busy="true" aria-label="Loading plan">
      <div className={`${styles.skeleton} ${styles.skelA}`} />
      <div className={`${styles.skeleton} ${styles.skelB}`} />
      <div className={`${styles.skeleton} ${styles.skelC}`} />
      <div className={`${styles.skeleton} ${styles.skelB}`} />
    </div>
  );
}

function ErrorCard({ onRetry }: { onRetry: () => void }) {
  return (
    <div className={`${styles.card} ${styles.errorCard}`} role="alert">
      <TriangleAlert size={32} aria-hidden />
      <h2 className={styles.cardTitle}>Could not load the plan</h2>
      <p className={styles.muted}>
        GitHub did not return the execution plan. It will retry in a minute, or you can read it directly on GitHub.
      </p>
      <div className={styles.errorActions}>
        <button type="button" className={styles.button} onClick={onRetry}>Try again</button>
        <a className={styles.buttonLink} href={PLAN_GITHUB_URL} target="_blank" rel="noreferrer noopener">
          Open on GitHub <ExternalLink size={13} aria-hidden />
        </a>
      </div>
    </div>
  );
}

function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
}

export default function StatusPage() {
  useNoIndex();
  const { data, isError, isPending, refetch, dataUpdatedAt, isFetching } = useStatusData();
  // Re-renders each second-ish so the "last fetched" label stays honest.
  const [, tick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 15_000);
    return () => clearInterval(id);
  }, []);

  return (
    <main className={styles.page}>
      <div className={styles.container}>
        <header className={styles.header}>
          <h1 className={styles.title}>{TITLE}</h1>
          <p className={styles.meta}>
            {data
              ? `Last fetched ${formatTime(dataUpdatedAt)}${isFetching ? ' (refreshing)' : ''}. Refreshes every ${REFETCH_MS / 1000} s. `
              : 'Reads the plan from GitHub. '}
            <a className={styles.link} href={PLAN_GITHUB_URL} target="_blank" rel="noreferrer noopener">
              View the plan on GitHub <ExternalLink size={12} aria-hidden />
            </a>
          </p>
          {data && isError && (
            <p className={styles.staleNote} role="status">
              Could not refresh just now; showing the last successful fetch.
            </p>
          )}
        </header>

        {isPending && <Skeleton />}
        {!data && isError && <ErrorCard onRetry={() => refetch()} />}
        {data && (
          <div className={styles.stack}>
            <Summary plan={data.plan} />
            <PlanTree plan={data.plan} />
            <ManualSetup plan={data.plan} sections={data.sections} />
            <Questions plan={data.plan} />
          </div>
        )}
      </div>
    </main>
  );
}
