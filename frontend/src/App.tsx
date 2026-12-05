import { useCallback, useEffect, useState } from 'react';
import { fetchHealth, fetchReviews } from './api/endpoints';
import { IngestCallModal } from './components/IngestCallModal';
import { LayoutShell, type NavRoute } from './components/LayoutShell';
import { useAsyncResource } from './hooks/useAsyncResource';
import { AuditDetailPage } from './pages/AuditDetailPage';
import { AuditsPage } from './pages/AuditsPage';
import { CallsPage } from './pages/CallsPage';
import { HealthPage } from './pages/HealthPage';
import { OverviewPage } from './pages/OverviewPage';
import { PoliciesPage } from './pages/PoliciesPage';
import { ReviewsPage } from './pages/ReviewsPage';
import type { MetricsWindow } from './types/api';

interface ParsedPath {
  nav: NavRoute;
  auditId?: string;
}

function parsePathname(pathname: string): ParsedPath {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/') return { nav: 'overview' };
  if (clean === '/calls') return { nav: 'calls' };
  if (clean === '/audits') return { nav: 'audits' };
  if (clean.startsWith('/audits/')) {
    const id = decodeURIComponent(clean.slice('/audits/'.length));
    return { nav: 'audits', auditId: id };
  }
  if (clean === '/reviews') return { nav: 'reviews' };
  if (clean === '/policies') return { nav: 'policies' };
  if (clean === '/health') return { nav: 'health' };
  return { nav: 'overview' };
}

function pathForRoute(nav: NavRoute, auditId?: string): string {
  if (nav === 'overview') return '/';
  if (nav === 'audits' && auditId) return `/audits/${encodeURIComponent(auditId)}`;
  return `/${nav}`;
}

export function App() {
  const [route, setRoute] = useState<ParsedPath>(() => parsePathname(window.location.pathname));
  const [windowValue, setWindowValue] = useState<MetricsWindow>('24h');
  const [ingestOpen, setIngestOpen] = useState(false);
  const [refreshSignal, setRefreshSignal] = useState(0);

  useEffect(() => {
    const onPopState = () => setRoute(parsePathname(window.location.pathname));
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback((nav: NavRoute, auditId?: string) => {
    const nextPath = pathForRoute(nav, auditId);
    if (window.location.pathname !== nextPath) {
      window.history.pushState(null, '', nextPath);
    }
    setRoute({ nav, ...(auditId ? { auditId } : {}) });
  }, []);

  const healthState = useAsyncResource((signal) => fetchHealth(signal), [refreshSignal]);
  const reviewsCountState = useAsyncResource(
    (signal) => fetchReviews({ page: 1, pageSize: 1, includeReviewed: false }, signal),
    [refreshSignal],
  );

  // Periodic background poll for live health status every 15s.
  useEffect(() => {
    const timer = window.setInterval(() => {
      healthState.reload();
    }, 15_000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const bumpRefresh = useCallback(() => {
    setRefreshSignal((s) => s + 1);
  }, []);

  return (
    <LayoutShell
      activeNav={route.nav}
      onNavigate={(nav) => navigate(nav)}
      health={healthState.data}
      healthError={healthState.error}
      pendingReviewsCount={reviewsCountState.data?.pagination.total}
    >
      {route.nav === 'overview' && (
        <OverviewPage
          windowValue={windowValue}
          onWindowChange={setWindowValue}
          onIngestClick={() => setIngestOpen(true)}
          onOpenAudit={(id) => navigate('audits', id)}
          onViewAllAudits={() => navigate('audits')}
          health={healthState.data}
          healthLoading={healthState.loading}
          healthError={healthState.error}
          refreshSignal={refreshSignal}
        />
      )}

      {route.nav === 'calls' && (
        <CallsPage
          windowValue={windowValue}
          onWindowChange={setWindowValue}
          onIngestClick={() => setIngestOpen(true)}
          onOpenAudit={(id) => navigate('audits', id)}
          refreshSignal={refreshSignal}
        />
      )}

      {route.nav === 'audits' && !route.auditId && (
        <AuditsPage
          windowValue={windowValue}
          onWindowChange={setWindowValue}
          onIngestClick={() => setIngestOpen(true)}
          onOpenAudit={(id) => navigate('audits', id)}
          refreshSignal={refreshSignal}
        />
      )}

      {route.nav === 'audits' && route.auditId && (
        <AuditDetailPage
          auditId={route.auditId}
          onBack={() => navigate('audits')}
          onOpenAudit={(id) => navigate('audits', id)}
          refreshSignal={refreshSignal}
        />
      )}

      {route.nav === 'reviews' && (
        <ReviewsPage
          onOpenAudit={(id) => navigate('audits', id)}
          onDecisionRecorded={bumpRefresh}
          refreshSignal={refreshSignal}
        />
      )}

      {route.nav === 'policies' && <PoliciesPage refreshSignal={refreshSignal} />}

      {route.nav === 'health' && (
        <HealthPage
          health={healthState.data}
          loading={healthState.loading}
          refreshing={healthState.refreshing}
          error={healthState.error}
          onRefresh={bumpRefresh}
        />
      )}

      <IngestCallModal
        open={ingestOpen}
        onClose={() => setIngestOpen(false)}
        onIngested={bumpRefresh}
        onOpenAudit={(id) => navigate('audits', id)}
      />
    </LayoutShell>
  );
}
