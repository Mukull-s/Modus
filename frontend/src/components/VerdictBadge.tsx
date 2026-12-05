import type { AuditExecutionStatus, CallStatus, ComplianceVerdict, Severity } from '../types/api';

export function VerdictBadge({ verdict }: { verdict: ComplianceVerdict | null }) {
  if (!verdict) {
    return <span className="badge badge-neutral">PENDING</span>;
  }
  switch (verdict) {
    case 'PASSED':
      return <span className="badge badge-passed">PASSED</span>;
    case 'FLAGGED':
      return <span className="badge badge-flagged">FLAGGED</span>;
    case 'NEEDS_REVIEW':
      return <span className="badge badge-review">NEEDS_REVIEW</span>;
    case 'INCONCLUSIVE':
      return <span className="badge badge-inconclusive">INCONCLUSIVE</span>;
  }
}

export function ExecutionBadge({ status }: { status: AuditExecutionStatus }) {
  switch (status) {
    case 'COMPLETED':
      return <span className="badge badge-passed">COMPLETED</span>;
    case 'FAILED':
      return <span className="badge badge-flagged">FAILED</span>;
    case 'PARTIAL':
    case 'RETRY_WAIT':
      return <span className="badge badge-review">{status}</span>;
    case 'RUNNING':
      return <span className="badge badge-inconclusive">RUNNING</span>;
    case 'QUEUED':
    case 'CANCELLED':
      return <span className="badge badge-neutral">{status}</span>;
  }
}

export function CallStatusBadge({ status }: { status: CallStatus }) {
  switch (status) {
    case 'PERSISTED':
      return <span className="badge badge-passed">PERSISTED</span>;
    case 'REJECTED':
      return <span className="badge badge-flagged">REJECTED</span>;
    case 'VALIDATED':
    case 'RECEIVED':
      return <span className="badge badge-neutral">{status}</span>;
  }
}

export function SeverityBadge({ severity }: { severity: Severity }) {
  switch (severity) {
    case 'CRITICAL':
    case 'HIGH':
      return <span className="badge badge-flagged">{severity}</span>;
    case 'MEDIUM':
      return <span className="badge badge-review">{severity}</span>;
    case 'LOW':
      return <span className="badge badge-neutral">{severity}</span>;
  }
}
