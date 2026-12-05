import type {
  AuditExecutionStatus,
  ComplianceVerdict,
  EvaluationStatus,
  FindingSource,
  Severity,
} from '@prisma/client';

export interface AggregationCheck {
  checkKey: string;
  mandatory: boolean;
  severity: Severity;
  mode: 'DETERMINISTIC' | 'SEMANTIC' | 'COMBINED';
}

export interface AggregationResult {
  checkKey: string;
  status: EvaluationStatus;
  covered: boolean;
}

export interface AggregationFinding {
  source: FindingSource;
  severity: Severity;
  status: 'CONFIRMED';
  hasValidEvidence: boolean;
  evidenceUnavailableReason?: string | null;
}

export interface AggregationInput {
  executionStatus: AuditExecutionStatus;
  checks: AggregationCheck[];
  results: AggregationResult[];
  findings: AggregationFinding[];
  providerFailures: number;
  invalidEvidenceCount: number;
}

export type VerdictReasonCode =
  | 'CRITICAL_DETERMINISTIC_FINDING'
  | 'EXECUTION_FAILED'
  | 'PROVIDER_FAILURE'
  | 'INVALID_EVIDENCE'
  | 'MANDATORY_COVERAGE_INCOMPLETE'
  | 'NO_MANDATORY_CHECKS'
  | 'EXECUTION_PARTIAL'
  | 'EXECUTION_NOT_COMPLETED'
  | 'CONFIRMED_FINDING'
  | 'AMBIGUOUS_RESULT'
  | 'MANDATORY_CHECK_NOT_PASSED'
  | 'ALL_MANDATORY_CHECKS_PASSED';

export interface AggregationOutput {
  verdict: ComplianceVerdict;
  coveragePercent: number;
  mandatoryChecksTotal: number;
  mandatoryChecksCovered: number;
  reasonCodes: VerdictReasonCode[];
  summary: string;
}

/**
 * The single place in the backend that is allowed to produce a compliance
 * verdict. Execution status and compliance verdict remain separate.
 *
 * Precedence is deliberate: a confirmed critical deterministic finding is
 * preserved even when another layer failed. Everything else that is incomplete
 * or unsafe becomes INCONCLUSIVE rather than PASSED.
 */
export function aggregateVerdict(input: AggregationInput): AggregationOutput {
  const mandatoryChecks = input.checks.filter((check) => check.mandatory);
  const mandatoryChecksTotal = mandatoryChecks.length;
  const resultByKey = new Map(input.results.map((result) => [result.checkKey, result]));

  const mandatoryResults = mandatoryChecks.map((check) => ({
    check,
    result: resultByKey.get(check.checkKey),
  }));

  const mandatoryChecksCovered = mandatoryResults.filter(({ result }) => result?.covered === true).length;
  const coveragePercent =
    mandatoryChecksTotal === 0
      ? 0
      : Math.round((mandatoryChecksCovered / mandatoryChecksTotal) * 10_000) / 100;

  const allMandatoryPassed =
    mandatoryChecksTotal > 0 &&
    mandatoryResults.every(({ result }) => result?.covered === true && result.status === 'PASS');

  const confirmedFindings = input.findings.filter((finding) => finding.status === 'CONFIRMED');
  const criticalDeterministic = confirmedFindings.some(
    (finding) => finding.source === 'DETERMINISTIC' && finding.severity === 'CRITICAL',
  );
  const anyConfirmedFinding = confirmedFindings.length > 0;
  const anyAmbiguous = input.results.some((result) => result.status === 'AMBIGUOUS');
  const anyMandatoryError = mandatoryResults.some(({ result }) => result?.status === 'ERROR');
  const reasons: VerdictReasonCode[] = [];

  if (criticalDeterministic) reasons.push('CRITICAL_DETERMINISTIC_FINDING');
  if (input.executionStatus === 'FAILED') reasons.push('EXECUTION_FAILED');
  if (input.providerFailures > 0) reasons.push('PROVIDER_FAILURE');
  if (input.invalidEvidenceCount > 0) reasons.push('INVALID_EVIDENCE');
  if (mandatoryChecksTotal > 0 && mandatoryChecksCovered < mandatoryChecksTotal) {
    reasons.push('MANDATORY_COVERAGE_INCOMPLETE');
  }
  if (mandatoryChecksTotal === 0) reasons.push('NO_MANDATORY_CHECKS');
  if (input.executionStatus === 'PARTIAL') reasons.push('EXECUTION_PARTIAL');
  if (input.executionStatus !== 'COMPLETED') reasons.push('EXECUTION_NOT_COMPLETED');
  if (anyConfirmedFinding) reasons.push('CONFIRMED_FINDING');
  if (anyAmbiguous) reasons.push('AMBIGUOUS_RESULT');
  if (mandatoryChecksTotal > 0 && !allMandatoryPassed) reasons.push('MANDATORY_CHECK_NOT_PASSED');
  if (allMandatoryPassed && !anyConfirmedFinding && !anyAmbiguous && input.providerFailures === 0 && input.invalidEvidenceCount === 0) {
    reasons.push('ALL_MANDATORY_CHECKS_PASSED');
  }

  let verdict: ComplianceVerdict;

  // I7: critical deterministic findings cannot be downgraded by semantic output
  // or by an execution failure elsewhere.
  if (criticalDeterministic) {
    verdict = 'FLAGGED';
  } else if (input.executionStatus === 'FAILED') {
    verdict = 'INCONCLUSIVE';
  } else if (input.providerFailures > 0) {
    // I2: provider errors/timeouts/malformed output never produce PASSED.
    verdict = 'INCONCLUSIVE';
  } else if (input.invalidEvidenceCount > 0) {
    // I6: invalid evidence is ineligible for a confirmed pass.
    verdict = 'INCONCLUSIVE';
  } else if (anyMandatoryError || mandatoryChecksCovered < mandatoryChecksTotal || mandatoryChecksTotal === 0) {
    // I1: PASSED requires 100% mandatory coverage.
    verdict = 'INCONCLUSIVE';
  } else if (input.executionStatus !== 'COMPLETED') {
    verdict = 'INCONCLUSIVE';
  } else if (anyConfirmedFinding) {
    verdict = 'FLAGGED';
  } else if (anyAmbiguous) {
    verdict = 'NEEDS_REVIEW';
  } else if (allMandatoryPassed) {
    verdict = 'PASSED';
  } else {
    verdict = 'INCONCLUSIVE';
  }

  const summary = buildSummary(verdict, coveragePercent, confirmedFindings.length, reasons);

  return {
    verdict,
    coveragePercent,
    mandatoryChecksTotal,
    mandatoryChecksCovered,
    reasonCodes: reasons,
    summary,
  };
}

function buildSummary(
  verdict: ComplianceVerdict,
  coveragePercent: number,
  findingCount: number,
  reasons: VerdictReasonCode[],
): string {
  const coverage = `${coveragePercent.toFixed(2)}% mandatory coverage`;
  switch (verdict) {
    case 'PASSED':
      return `All mandatory checks passed with ${coverage} and no confirmed findings.`;
    case 'FLAGGED':
      return `Confirmed policy finding(s): ${findingCount}. ${coverage}.`;
    case 'NEEDS_REVIEW':
      return `Evaluation is ambiguous or requires human judgment. ${coverage}.`;
    case 'INCONCLUSIVE':
      return `Mandatory evaluation could not be completed confidently (${reasons.join(', ')}). ${coverage}.`;
  }
}
