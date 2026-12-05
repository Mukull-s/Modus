import { AlertTriangle, Layers, PhoneCall, ShieldCheck } from 'lucide-react';
import { fetchAuditMetrics, fetchAudits } from '../api/endpoints';
import { useAsyncResource } from '../hooks/useAsyncResource';
import type { HealthResponse, MetricsWindow } from '../types/api';
import { windowBoundsIso } from '../utils/format';
import { AuditQueueCard } from '../components/AuditQueueCard';
import { ErrorBanner } from '../components/ErrorBanner';
import { KpiCard } from '../components/KpiCard';
import { PageHeader } from '../components/PageHeader';
import { RecentAuditsTable } from '../components/RecentAuditsTable';
import { SystemHealthCard } from '../components/SystemHealthCard';
import { ThroughputChartCard } from '../components/ThroughputChartCard';
import { VerdictDonutCard } from '../components/VerdictDonutCard';

interface OverviewPageProps {
  windowValue: MetricsWindow;
  onWindowChange: (value: MetricsWindow) => void;
  onIngestClick: () => void;
  onOpenAudit: (id: string) => void;
  onViewAllAudits: () => void;
  health: HealthResponse | null;
  healthLoading: boolean;
  healthError: string | null;
  refreshSignal: number;
}

function pctDelta(current: number, previous: number | null): number | null {
  if (previous === null || previous === 0) return null;
  return ((current - previous) / previous) * 100;
}

export function OverviewPage({
  windowValue,
  onWindowChange,
  onIngestClick,
  onOpenAudit,
  onViewAllAudits,
  health,
  healthLoading,
  healthError,
  refreshSignal,
}: OverviewPageProps) {
  const metricsState = useAsyncResource(
    (signal) => fetchAuditMetrics(windowValue, signal),
    [windowValue, refreshSignal],
  );

  const auditsState = useAsyncResource(
    (signal) => {
      const bounds = windowBoundsIso(windowValue);
      return fetchAudits(
        {
          page: 1,
          pageSize: 6,
          ...(bounds.after ? { executedAfter: bounds.after } : {}),
          ...(bounds.before ? { executedBefore: bounds.before } : {}),
        },
        signal,
      );
    },
    [windowValue, refreshSignal],
  );

  const metrics = metricsState.data;
  const metricsLoading = metricsState.loading && !metrics;
  const callsDelta = metrics ? pctDelta(metrics.calls.total, metrics.calls.previousTotal) : null;
  const completedDelta = metrics
    ? pctDelta(metrics.audits.completed, metrics.audits.previousCompleted)
    : null;

  const complianceDisplay =
    metrics?.compliance.ratePercent !== null && metrics?.compliance.ratePercent !== undefined
      ? `${metrics.compliance.ratePercent.toFixed(1)}%`
      : '—';

  const complianceFootnote = metrics
    ? `${metrics.verdicts.PASSED}/${metrics.verdicts.finalizedTotal} finalized PASSED`
    : 'PASSED / finalized';

  const flaggedCount = metrics?.verdicts.FLAGGED ?? 0;
  const finalizedTotal = metrics?.verdicts.finalizedTotal ?? 0;
  const flaggedRate =
    finalizedTotal > 0 ? `${((flaggedCount / finalizedTotal) * 100).toFixed(1)}% of finalized` : 'No finalized runs';

  return (
    <div>
      <PageHeader
        title="Good morning"
        subtitle="Here's what's happening with your voice audits"
        windowValue={windowValue}
        onWindowChange={onWindowChange}
        onIngestClick={onIngestClick}
      />

      {metricsState.error && (
        <div style={{ marginBottom: 16 }}>
          <ErrorBanner
            title="Failed to load overview metrics"
            error={metricsState.error}
            details={metricsState.errorDetails}
            recoveryHint={metricsState.recoveryHint}
            onRetry={metricsState.reload}
          />
        </div>
      )}

      <div className="kpi-grid">
        <KpiCard
          label="Total Calls"
          value={metrics ? metrics.calls.total.toLocaleString() : '—'}
          loading={metricsLoading}
          icon={<PhoneCall size={18} strokeWidth={1.9} />}
          iconTone="violet"
          deltaPercent={callsDelta}
          footnote={callsDelta === null ? (windowValue === 'all' ? 'All-time window' : 'No prior period data') : 'vs prior period'}
        />
        <KpiCard
          label="Audits Completed"
          value={metrics ? metrics.audits.completed.toLocaleString() : '—'}
          loading={metricsLoading}
          icon={<Layers size={18} strokeWidth={1.9} />}
          iconTone="violet"
          deltaPercent={completedDelta}
          footnote={
            metrics
              ? `${metrics.audits.partial} partial · ${metrics.audits.failed} failed`
              : 'Execution COMPLETED'
          }
        />
        <KpiCard
          label="Compliance Rate"
          value={complianceDisplay}
          loading={metricsLoading}
          icon={<ShieldCheck size={18} strokeWidth={1.9} />}
          iconTone="green"
          footnote={complianceFootnote}
          tooltip={metrics?.compliance.denominatorLabel ?? 'PASSED / finalized audits (PASSED + FLAGGED + NEEDS_REVIEW + INCONCLUSIVE)'}
        />
        <KpiCard
          label="Flagged Calls"
          value={metrics ? flaggedCount.toLocaleString() : '—'}
          loading={metricsLoading}
          icon={<AlertTriangle size={18} strokeWidth={1.9} />}
          iconTone="red"
          footnote={flaggedRate}
        />
      </div>

      <div className="charts-grid">
        <VerdictDonutCard metrics={metrics} loading={metricsLoading} error={metricsState.error} />
        <ThroughputChartCard metrics={metrics} loading={metricsLoading} error={metricsState.error} />
      </div>

      <div className="bottom-grid">
        <RecentAuditsTable
          items={auditsState.data?.items ?? []}
          loading={auditsState.loading}
          refreshing={auditsState.refreshing}
          error={auditsState.error}
          errorDetails={auditsState.errorDetails}
          recoveryHint={auditsState.recoveryHint}
          onRetry={auditsState.reload}
          onOpenAudit={onOpenAudit}
          onViewAll={onViewAllAudits}
          onIngestClick={onIngestClick}
        />
        <div className="side-stack">
          <SystemHealthCard health={health} loading={healthLoading} error={healthError} />
          <AuditQueueCard health={health} />
        </div>
      </div>
    </div>
  );
}
