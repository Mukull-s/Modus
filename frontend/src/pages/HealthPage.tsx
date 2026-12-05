import { RefreshCw } from 'lucide-react';
import type { HealthResponse } from '../types/api';
import { formatDateTime } from '../utils/format';
import { AuditQueueCard } from '../components/AuditQueueCard';
import { ErrorBanner } from '../components/ErrorBanner';
import { PageHeader } from '../components/PageHeader';
import { SystemHealthCard } from '../components/SystemHealthCard';

interface HealthPageProps {
  health: HealthResponse | null;
  loading: boolean;
  refreshing?: boolean;
  error: string | null;
  onRefresh: () => void;
}

export function HealthPage({ health, loading, refreshing = false, error, onRefresh }: HealthPageProps) {
  return (
    <div>
      <PageHeader
        title="System Health & Queue"
        subtitle="Live dependency checks, worker heartbeat liveness, outbox, and audit run counts"
        extraActions={
          <button type="button" className="btn btn-primary" onClick={onRefresh} disabled={refreshing}>
            <RefreshCw size={14} /> {refreshing ? 'Refreshing...' : 'Refresh'}
          </button>
        }
      />

      {error && (
        <div style={{ marginBottom: 16 }}>
          <ErrorBanner
            title="Health check failed"
            error={error}
            recoveryHint="Verify the API service is running and click Retry."
            onRetry={onRefresh}
          />
        </div>
      )}

      <div className="charts-grid" style={{ alignItems: 'start' }}>
        <SystemHealthCard health={health} loading={loading} error={error} />
        <AuditQueueCard health={health} />
      </div>

      {health && (
        <div className="charts-grid" style={{ alignItems: 'start' }}>
          <section className="card">
            <div className="panel-header">
              <h2 className="panel-title">Dependency Diagnostics</h2>
              <span className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                API v{health.version} · Uptime {health.uptimeSeconds}s
              </span>
            </div>
            <div className="panel-body">
              <div className="health-row">
                <span>PostgreSQL Latency</span>
                <span className="mono">{health.checks.database.latencyMs} ms</span>
              </div>
              <div className="health-row">
                <span>Redis Latency</span>
                <span className="mono">{health.checks.redis.latencyMs} ms</span>
              </div>
              <div className="health-row">
                <span>Worker Last Heartbeat</span>
                <span className="mono">{formatDateTime(health.checks.worker.lastSeenAt)}</span>
              </div>
            </div>
          </section>

          <section className="card">
            <div className="panel-header">
              <h2 className="panel-title">Transactional Outbox & Audit Runs</h2>
            </div>
            <div className="panel-body">
              {health.outbox ? (
                <>
                  <div className="health-row">
                    <span>Outbox PENDING / DISPATCHING</span>
                    <span className="mono tabular">{health.outbox.PENDING} / {health.outbox.DISPATCHING}</span>
                  </div>
                  <div className="health-row">
                    <span>Outbox DISPATCHED / FAILED</span>
                    <span className="mono tabular">{health.outbox.DISPATCHED} / {health.outbox.FAILED}</span>
                  </div>
                </>
              ) : (
                <div className="health-row"><span>Outbox Counts</span><span>Unavailable</span></div>
              )}
              {health.auditQueue && (
                <div className="health-row">
                  <span>Audit Runs (COMPLETED / PARTIAL / FAILED)</span>
                  <span className="mono tabular">
                    {health.auditQueue.completed} / {health.auditQueue.partial} / {health.auditQueue.failed}
                  </span>
                </div>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
