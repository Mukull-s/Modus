import { useState } from 'react';
import { Lock, RefreshCw } from 'lucide-react';
import { fetchPolicies } from '../api/endpoints';
import { useAsyncResource } from '../hooks/useAsyncResource';
import { formatDateTime } from '../utils/format';
import { ErrorBanner } from '../components/ErrorBanner';
import { PageHeader } from '../components/PageHeader';
import { SeverityBadge } from '../components/VerdictBadge';

export function PoliciesPage({ refreshSignal }: { refreshSignal: number }) {
  const [page, setPage] = useState(1);
  const policiesState = useAsyncResource((signal) => fetchPolicies({ page, pageSize: 20 }, signal), [page, refreshSignal]);
  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null);

  const policies = policiesState.data?.items ?? [];
  const pagination = policiesState.data?.pagination;
  const allVersions = policies.flatMap((p) =>
    p.versions.map((v) => ({ policy: p, version: v })),
  );
  const activeSelection =
    allVersions.find((item) => item.version.id === selectedVersionId) ?? allVersions[0] ?? null;

  return (
    <div>
      <PageHeader
        title="Policies"
        subtitle="Immutable versioned compliance policies and data-driven check rules"
        extraActions={
          <button type="button" className="btn" onClick={policiesState.reload} disabled={policiesState.refreshing}>
            <RefreshCw size={14} /> {policiesState.refreshing ? 'Refreshing...' : 'Refresh'}
          </button>
        }
      />

      {policiesState.error && (
        <div style={{ marginBottom: 16 }}>
          <ErrorBanner
            title="Failed to load policies"
            error={policiesState.error}
            details={policiesState.errorDetails}
            recoveryHint={policiesState.recoveryHint}
            onRetry={policiesState.reload}
          />
        </div>
      )}

      {policiesState.loading && policies.length === 0 ? (
        <div className="charts-grid">
          <div className="card panel-body" style={{ paddingTop: 18 }}>
            <div className="skeleton-block" style={{ width: '100%', height: 140 }} />
          </div>
          <div className="card panel-body" style={{ paddingTop: 18 }}>
            <div className="skeleton-block" style={{ width: '100%', height: 220 }} />
          </div>
        </div>
      ) : !policiesState.error && allVersions.length === 0 ? (
        <div className="card empty-state">No policy versions found in the database.</div>
      ) : allVersions.length > 0 ? (
        <div className="charts-grid" style={{ alignItems: 'start' }}>
          <section className="card" style={{ overflow: 'hidden' }}>
            <div className="panel-header">
              <h2 className="panel-title">Policy Versions ({allVersions.length})</h2>
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Policy Key</th>
                    <th>Version</th>
                    <th>Status</th>
                    <th>Checks</th>
                  </tr>
                </thead>
                <tbody>
                  {allVersions.map(({ policy, version }) => {
                    const isSelected = activeSelection?.version.id === version.id;
                    return (
                      <tr
                        key={version.id}
                        className="clickable-row"
                        tabIndex={0}
                        style={{ background: isSelected ? 'var(--accent-tint)' : undefined }}
                        onClick={() => setSelectedVersionId(version.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedVersionId(version.id);
                          }
                        }}
                      >
                        <td>
                          <div className="mono" style={{ fontWeight: 600, fontSize: 12.5 }}>{policy.key}</div>
                          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{policy.name}</div>
                        </td>
                        <td className="tabular">v{version.version}</td>
                        <td>
                          <span
                            className={`badge ${
                              version.status === 'PUBLISHED'
                                ? 'badge-passed'
                                : version.status === 'DRAFT'
                                  ? 'badge-review'
                                  : 'badge-neutral'
                            }`}
                          >
                            {version.status === 'PUBLISHED' && <Lock size={11} />}
                            {version.status}
                          </span>
                        </td>
                        <td className="tabular">{version.checks.length}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {pagination && pagination.totalPages > 1 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 16px', borderTop: '1px solid var(--border-subtle)', fontSize: 12.5, color: 'var(--text-secondary)' }}>
                <span>Page {pagination.page} of {pagination.totalPages}</span>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="btn btn-sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                    Previous
                  </button>
                  <button type="button" className="btn btn-sm" disabled={page >= pagination.totalPages} onClick={() => setPage((p) => p + 1)}>
                    Next
                  </button>
                </div>
              </div>
            )}
          </section>

          {activeSelection && (
            <section className="card" style={{ minWidth: 0 }}>
              <div className="panel-header" style={{ flexWrap: 'wrap' }}>
                <div style={{ minWidth: 0, maxWidth: '100%' }}>
                  <h2 className="panel-title">
                    {activeSelection.policy.key} · v{activeSelection.version.version}
                  </h2>
                  <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 3, wordBreak: 'break-all' }}>
                    Hash: {activeSelection.version.contentHash} · Published: {formatDateTime(activeSelection.version.publishedAt)}
                  </div>
                </div>
                {activeSelection.version.status === 'PUBLISHED' && (
                  <span className="badge badge-passed">
                    <Lock size={11} /> Immutable
                  </span>
                )}
              </div>
              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {activeSelection.version.checks.map((check) => (
                  <div
                    key={check.id}
                    style={{ border: '1px solid var(--border)', borderRadius: 10, padding: '12px 14px', background: 'var(--bg-surface-secondary)' }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span className="mono" style={{ fontWeight: 600, fontSize: 12.5 }}>{check.checkKey}</span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <span className="badge badge-neutral mono">{check.mode}</span>
                        <span className="badge badge-neutral">{check.mandatory ? 'Mandatory' : 'Optional'}</span>
                        <SeverityBadge severity={check.severity} />
                      </div>
                    </div>
                    <div style={{ fontSize: 13, marginTop: 5 }}>{check.description}</div>
                    {check.rule && (
                      <pre
                        className="mono"
                        style={{
                          margin: '8px 0 0',
                          padding: 10,
                          borderRadius: 8,
                          background: '#FFFFFF',
                          border: '1px solid var(--border)',
                          fontSize: 11.5,
                          overflowX: 'auto',
                        }}
                      >
                        {JSON.stringify(check.rule, null, 2)}
                      </pre>
                    )}
                    {check.semanticInstruction && (
                      <div style={{ marginTop: 8, fontSize: 12, color: 'var(--text-secondary)', fontStyle: 'italic' }}>
                        Semantic instruction: {check.semanticInstruction}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      ) : null}
    </div>
  );
}
