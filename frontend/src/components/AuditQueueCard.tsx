import { Layers } from 'lucide-react';
import type { HealthResponse } from '../types/api';

export function AuditQueueCard({ health }: { health: HealthResponse | null }) {
  const outboxPending = health?.outbox ? health.outbox.PENDING + health.outbox.DISPATCHING : null;
  const queuedRuns = health?.auditQueue?.queued ?? null;
  const pendingDisplay =
    queuedRuns !== null || outboxPending !== null
      ? String(Math.max(queuedRuns ?? 0, outboxPending ?? 0))
      : '—';

  const failedDisplay =
    health?.auditQueue !== null && health?.auditQueue !== undefined
      ? String(health.auditQueue.failed + (health.outbox?.FAILED ?? 0))
      : health?.outbox
        ? String(health.outbox.FAILED)
        : '—';

  const runningCount = health?.auditQueue?.running ?? null;
  const retryCount = health?.auditQueue?.retryWait ?? null;

  return (
    <section className="card">
      <div className="panel-header" style={{ paddingBottom: 10 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <Layers size={15} strokeWidth={1.9} color="var(--accent)" />
          <h2 className="panel-title">Audit Queue</h2>
        </span>
      </div>
      <div className="panel-body">
        <div className="queue-pair">
          <div>
            <div className="queue-metric-label">Pending</div>
            <div className="queue-metric-value tabular">{pendingDisplay}</div>
          </div>
          <div>
            <div className="queue-metric-label">Failed</div>
            <div
              className="queue-metric-value tabular"
              style={{
                color:
                  failedDisplay !== '—' && Number(failedDisplay) > 0
                    ? 'var(--critical)'
                    : 'var(--text-primary)',
              }}
            >
              {failedDisplay}
            </div>
          </div>
        </div>
        {(runningCount !== null || retryCount !== null) && (
          <div
            style={{
              marginTop: 12,
              paddingTop: 10,
              borderTop: '1px solid var(--border-subtle)',
              display: 'flex',
              justifyContent: 'space-between',
              fontSize: 12,
              color: 'var(--text-secondary)',
            }}
          >
            <span className="tabular">Running: {runningCount ?? '—'}</span>
            <span className="tabular">Retry Wait: {retryCount ?? '—'}</span>
          </div>
        )}
      </div>
    </section>
  );
}
