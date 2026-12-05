export type CallStatus = 'RECEIVED' | 'VALIDATED' | 'PERSISTED' | 'REJECTED';
export type AuditExecutionStatus =
  | 'QUEUED'
  | 'RUNNING'
  | 'RETRY_WAIT'
  | 'COMPLETED'
  | 'PARTIAL'
  | 'FAILED'
  | 'CANCELLED';
export type ComplianceVerdict = 'PASSED' | 'FLAGGED' | 'NEEDS_REVIEW' | 'INCONCLUSIVE';
export type Severity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type EvaluationMode = 'DETERMINISTIC' | 'SEMANTIC' | 'COMBINED';
export type EvaluationStatus = 'PASS' | 'FAIL' | 'AMBIGUOUS' | 'ERROR' | 'SKIPPED';
export type ReviewDecisionType = 'CONFIRM' | 'OVERRIDE_PASS' | 'OVERRIDE_FLAG' | 'ESCALATE';
export type PolicyVersionStatus = 'DRAFT' | 'PUBLISHED' | 'RETIRED';
export type MetricsWindow = '24h' | '7d' | '30d' | 'all';

export interface PaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface PaginatedResponse<T> {
  items: T[];
  pagination: PaginationMeta;
}

export interface AuditListItem {
  id: string;
  callId: string;
  policyVersionId: string;
  executionStatus: AuditExecutionStatus;
  verdict: ComplianceVerdict | null;
  coveragePercent: number;
  mandatoryChecksTotal: number;
  mandatoryChecksCovered: number;
  replayOfRunId: string | null;
  evaluatorName: string;
  evaluatorVersion: string;
  attempt: number;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  failureCode: string | null;
  call: {
    id: string;
    source: string | null;
    sourceReference: string | null;
    status: CallStatus;
    receivedAt: string;
  };
  policyVersion: {
    id: string;
    version: number;
    status: PolicyVersionStatus;
    policy: {
      id: string;
      key: string;
      name: string;
    };
  };
  _count: {
    findings: number;
    reviewDecisions: number;
  };
}

export interface AuditMetricsResponse {
  window: {
    key: MetricsWindow;
    from: string | null;
    to: string;
    previousFrom: string | null;
    previousTo: string | null;
  };
  calls: {
    total: number;
    previousTotal: number | null;
  };
  audits: {
    total: number;
    completed: number;
    partial: number;
    failed: number;
    queued: number;
    running: number;
    retryWait: number;
    cancelled: number;
    previousCompleted: number | null;
  };
  verdicts: {
    PASSED: number;
    FLAGGED: number;
    NEEDS_REVIEW: number;
    INCONCLUSIVE: number;
    finalizedTotal: number;
  };
  compliance: {
    ratePercent: number | null;
    decisiveRatePercent: number | null;
    denominatorLabel: string;
  };
  throughput: {
    granularity: 'hour' | 'day';
    measuredAuditsPerSecond: number;
    buckets: Array<{ timestamp: string; count: number }>;
  };
}

export interface EvaluationResultItem {
  id: string;
  checkKey: string;
  mode: EvaluationMode;
  severity: Severity;
  mandatory: boolean;
  status: EvaluationStatus;
  covered: boolean;
  reasoning: string | null;
  confidence: number | null;
  evidenceValid: boolean | null;
}

export interface ProviderRunItem {
  id: string;
  provider: string;
  model: string;
  promptVersion: string;
  status: string;
  latencyMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  errorClass: string | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface ReviewDecisionItem {
  id: string;
  auditRunId: string;
  reviewerId: string;
  decision: ReviewDecisionType;
  rationale: string;
  automatedExecutionStatus: AuditExecutionStatus;
  automatedVerdict: ComplianceVerdict | null;
  supersedesDecisionId: string | null;
  createdAt: string;
}

export interface AuditDetailResponse {
  audit: {
    id: string;
    callId: string;
    policyVersionId: string;
    executionStatus: AuditExecutionStatus;
    verdict: ComplianceVerdict | null;
    coveragePercent: number;
    mandatoryChecksTotal: number;
    mandatoryChecksCovered: number;
    replayOfRunId: string | null;
    evaluatorName: string;
    evaluatorVersion: string;
    promptVersion: string;
    configHash: string;
    attempt: number;
    startedAt: string | null;
    completedAt: string | null;
    createdAt: string;
    failureCode: string | null;
    failureMessage: string | null;
    reasonCodes: string[];
    call: {
      id: string;
      source: string | null;
      sourceReference: string | null;
      transcriptHash: string;
      receivedAt: string;
    };
    policyVersion: {
      id: string;
      version: number;
      status: PolicyVersionStatus;
      contentHash: string;
      policy: {
        id: string;
        key: string;
        name: string;
      };
    };
    results: EvaluationResultItem[];
    providerRuns: ProviderRunItem[];
    reviewDecisions: ReviewDecisionItem[];
    replayOf: {
      id: string;
      executionStatus: AuditExecutionStatus;
      verdict: ComplianceVerdict | null;
    } | null;
    _count: {
      findings: number;
      replays: number;
    };
  };
  summary: string;
}

export interface EvidenceSpan {
  id: string;
  turnIndex: number;
  startOffset: number;
  endOffset: number;
  excerpt: string;
  contentHash: string;
  valid: boolean;
  validationError: string | null;
}

export interface FindingItem {
  id: string;
  checkKey: string;
  source: 'DETERMINISTIC' | 'SEMANTIC';
  severity: Severity;
  status: 'CONFIRMED';
  title: string;
  description: string;
  evidenceUnavailableReason: string | null;
  evidence: EvidenceSpan[];
  createdAt: string;
}

export interface CallListItem {
  id: string;
  source: string | null;
  sourceReference: string | null;
  status: CallStatus;
  transcriptHash: string;
  receivedAt: string;
  callStartedAt: string | null;
  callEndedAt: string | null;
  metadata: Record<string, unknown>;
  auditRuns: Array<{
    id: string;
    executionStatus: AuditExecutionStatus;
    verdict: ComplianceVerdict | null;
    coveragePercent: number;
    createdAt: string;
    completedAt: string | null;
  }>;
}

export interface TranscriptTurn {
  index: number;
  speaker: string;
  text: string;
  startedAt?: string;
  endedAt?: string;
}

export interface CallDetailResponse {
  call: {
    id: string;
    idempotencyKey: string;
    requestHash: string;
    source: string | null;
    sourceReference: string | null;
    status: CallStatus;
    transcriptHash: string;
    transcript: {
      turns: TranscriptTurn[];
      canonicalCharCount?: number;
    };
    metadata: Record<string, unknown>;
    callStartedAt: string | null;
    callEndedAt: string | null;
    receivedAt: string;
    auditRuns: Array<{
      id: string;
      executionStatus: AuditExecutionStatus;
      verdict: ComplianceVerdict | null;
      coveragePercent: number;
      createdAt: string;
      completedAt: string | null;
      policyVersion: {
        version: number;
        policy: { key: string; name: string };
      };
      _count: { findings: number };
    }>;
  };
}

export interface IngestCallRequest {
  idempotencyKey?: string;
  source?: string;
  sourceReference?: string;
  policyKey?: string;
  metadata?: Record<string, unknown>;
  transcript: {
    turns: Array<{
      speaker: string;
      text: string;
    }>;
  };
}

export interface IngestCallResponse {
  idempotentReplay: boolean;
  call: {
    id: string;
    idempotencyKey: string;
    status: CallStatus;
    transcriptHash: string;
  };
  auditRuns: Array<{
    id: string;
    executionStatus: AuditExecutionStatus;
    verdict: ComplianceVerdict | null;
  }>;
  policyVersion: {
    id: string;
    version: number;
    status: PolicyVersionStatus;
  } | null;
}

export interface ReviewQueueItem {
  id: string;
  callId: string;
  executionStatus: AuditExecutionStatus;
  verdict: ComplianceVerdict | null;
  coveragePercent: number;
  mandatoryChecksCovered: number;
  mandatoryChecksTotal: number;
  createdAt: string;
  completedAt: string | null;
  call: {
    id: string;
    source: string | null;
    sourceReference: string | null;
    receivedAt: string;
  };
  policyVersion: {
    version: number;
    policy: {
      key: string;
      name: string;
    };
  };
  reviewDecisions: ReviewDecisionItem[];
  _count: {
    findings: number;
    reviewDecisions: number;
  };
}

export interface PolicyCheckItem {
  id: string;
  checkKey: string;
  description: string;
  severity: Severity;
  mandatory: boolean;
  mode: EvaluationMode;
  rule: Record<string, unknown> | null;
  semanticInstruction: string | null;
  sortOrder: number;
}

export interface PolicyVersionItem {
  id: string;
  version: number;
  status: PolicyVersionStatus;
  contentHash: string;
  effectiveAt: string;
  publishedAt: string | null;
  createdAt: string;
  checks: PolicyCheckItem[];
}

export interface PolicyItem {
  id: string;
  key: string;
  name: string;
  description: string | null;
  createdAt: string;
  versions: PolicyVersionItem[];
}

export interface HealthResponse {
  status: 'ok' | 'degraded';
  version: string;
  uptimeSeconds: number;
  checks: {
    database: { ok: boolean; latencyMs: number; error?: string };
    redis: { ok: boolean; latencyMs: number; error?: string };
    worker: { ok: boolean; status: 'operational' | 'unavailable'; lastSeenAt: string | null };
  };
  outbox: {
    PENDING: number;
    DISPATCHING: number;
    DISPATCHED: number;
    FAILED: number;
  } | null;
  auditQueue: {
    queued: number;
    running: number;
    retryWait: number;
    failed: number;
    partial: number;
    completed: number;
    cancelled: number;
  } | null;
}
