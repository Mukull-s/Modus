import { randomUUID } from 'node:crypto';
import {
  AuditExecutionStatus,
  ComplianceVerdict,
  EvaluationStatus,
  Prisma,
  ProviderStatus,
  type Severity,
} from '@prisma/client';
import type { Logger } from 'pino';
import { getEnv } from '../config/env';
import { aggregateVerdict, type AggregationOutput, type VerdictReasonCode } from '../domain/verdict';
import { evaluateDeterministicCheck, type DeterministicFinding } from '../domain/deterministic';
import {
  parsePersistedChecks,
  type PolicyCheckDefinition,
} from '../domain/policy';
import {
  parseStoredTranscript,
  redactForProvider,
  resolveSemanticEvidence,
  transcriptHashForTurns,
  validateEvidence,
  type EvidenceCandidate,
  type NormalizedTurn,
  type ValidatedEvidence,
} from '../domain/transcript';
import { assertPolicyIntegrity, definitionsForAudit, type PolicyVersionWithChecks } from './policies.service';
import { evaluatorMetadata } from './evaluatorMetadata';
import { createAuditEvent, isTerminalExecutionStatus, transitionAuditRun } from '../domain/stateMachine';
import { logger as rootLogger } from '../lib/logger';
import { AppError, conflict, isAppError, notFound, sanitizeFailureMessage } from '../lib/errors';
import { prisma, type TxClient } from '../lib/prisma';
import { createEvaluator, ProviderError, semanticOutputSchema, type SemanticEvaluator, type SemanticOutput } from '../providers';

const PROVIDER_STATUS_BY_ERROR: Record<ProviderError['kind'], ProviderStatus> = {
  TIMEOUT: 'TIMEOUT',
  RATE_LIMIT: 'RATE_LIMIT',
  PROVIDER_ERROR: 'PROVIDER_ERROR',
  MALFORMED_OUTPUT: 'MALFORMED_OUTPUT',
};

export class RetryableAuditError extends Error {
  readonly auditRunId: string;
  constructor(auditRunId: string, message: string) {
    super(message);
    this.name = 'RetryableAuditError';
    this.auditRunId = auditRunId;
  }
}

interface ResultDraft {
  checkKey: string;
  mode: 'DETERMINISTIC' | 'SEMANTIC' | 'COMBINED';
  severity: Severity;
  mandatory: boolean;
  status: EvaluationStatus;
  covered: boolean;
  reasoning: string;
  confidence?: number;
  rawOutput?: unknown;
  evidenceValid?: boolean;
}

interface FindingDraft {
  checkKey: string;
  source: 'DETERMINISTIC' | 'SEMANTIC';
  severity: Severity;
  title: string;
  description: string;
  evidence: EvidenceCandidate[];
  evidenceUnavailableReason?: string;
  deduplicationSuffix: string;
}

interface ProviderRunDraft {
  provider: string;
  model: string;
  promptVersion: string;
  configHash: string;
  status: ProviderStatus;
  latencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
  errorClass?: string;
  errorMessage?: string;
}

interface FinalizationInput {
  executionStatus: 'COMPLETED' | 'PARTIAL' | 'FAILED';
  results: ResultDraft[];
  findings: FindingDraft[];
  providerRuns: ProviderRunDraft[];
  providerFailures: number;
  invalidEvidenceCount: number;
  failureCode?: string;
  failureMessage?: string;
}

interface ProcessAuditRunOptions {
  evaluator?: SemanticEvaluator;
  maxAttempts?: number;
  logger?: Logger;
}

export interface ProcessAuditRunResult {
  auditRunId: string;
  status: 'completed' | 'skipped' | 'failed';
  verdict?: ComplianceVerdict;
  coveragePercent?: number;
  reason?: string;
}

interface ClaimedRun {
  claimed: boolean;
  attempt: number;
  lockToken?: string;
  reason?: string;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, onTimeout: () => Error): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(onTimeout()), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function claimAuditRun(auditRunId: string, staleRunningMs: number): Promise<ClaimedRun> {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<
      Array<{
        execution_status: AuditExecutionStatus;
        call_id: string;
        locked_at: Date | null;
        attempt: number;
        started_at: Date | null;
      }>
    >`
      SELECT execution_status, call_id, locked_at, attempt, started_at
      FROM "audit_runs" WHERE id = ${auditRunId}::uuid FOR UPDATE
    `;
    const row = rows[0];
    if (!row) throw notFound(`Audit run ${auditRunId} not found`);
    if (isTerminalExecutionStatus(row.execution_status)) {
      return { claimed: false, attempt: row.attempt, reason: 'terminal' };
    }

    const now = new Date();
    const lockToken = randomUUID();
    if (row.execution_status === 'RUNNING') {
      const lockAge = row.locked_at ? now.getTime() - row.locked_at.getTime() : Number.POSITIVE_INFINITY;
      if (lockAge < staleRunningMs) {
        return { claimed: false, attempt: row.attempt, reason: 'already_running' };
      }
      // Reclaim a stale running attempt. This is not a state transition; it is a
      // new attempt against the same RUNNING state, protected by the row lock.
      const updated = await tx.auditRun.update({
        where: { id: auditRunId },
        data: {
          attempt: { increment: 1 },
          lockedAt: now,
          lockToken,
          startedAt: row.started_at ?? now,
          failureCode: null,
          failureMessage: null,
        },
      });
      await createAuditEvent(tx, {
        auditRunId,
        callId: row.call_id,
        aggregateType: 'AUDIT_RUN',
        aggregateId: auditRunId,
        eventType: 'audit.run.reclaimed',
        fromState: 'RUNNING',
        toState: 'RUNNING',
        actor: 'worker',
        payload: { previousAttempt: row.attempt, attempt: updated.attempt },
      });
      return { claimed: true, attempt: updated.attempt, lockToken };
    }

    const transitioned = await transitionAuditRun(tx, auditRunId, 'RUNNING', {
      eventType: 'audit.run.started',
      actor: 'worker',
      update: {
        attempt: { increment: 1 },
        lockedAt: now,
        lockToken,
        startedAt: row.started_at ?? now,
        failureCode: null,
        failureMessage: null,
      },
      payload: { previousStatus: row.execution_status },
    });
    if (transitioned.from !== row.execution_status) {
      return { claimed: false, attempt: row.attempt, reason: 'state_changed' };
    }
    const updated = await tx.auditRun.findUniqueOrThrow({ where: { id: auditRunId }, select: { attempt: true } });
    return { claimed: true, attempt: updated.attempt, lockToken };
  });
}

/**
 * Releases only the lease owned by the exact claim passed in. If another
 * worker has already reclaimed the run, lockToken no longer matches and this
 * method clears nothing. The execution status is part of the predicate so a
 * terminal run is never touched.
 */
export async function releaseAuditRunLock(auditRunId: string, lockToken: string): Promise<number> {
  const result = await prisma.auditRun.updateMany({
    where: { id: auditRunId, executionStatus: 'RUNNING', lockToken },
    data: { lockedAt: null, lockToken: null },
  });
  return result.count;
}

function mapDeterministicStatus(status: 'PASS' | 'FAIL' | 'SKIP' | 'ERROR'): EvaluationStatus {
  switch (status) {
    case 'PASS':
      return 'PASS';
    case 'FAIL':
      return 'FAIL';
    case 'SKIP':
      return 'SKIPPED';
    case 'ERROR':
      return 'ERROR';
  }
}

function executionStatusFor(
  results: ResultDraft[],
  invalidEvidenceCount: number,
): 'COMPLETED' | 'PARTIAL' | 'FAILED' {
  const covered = results.filter((result) => result.covered).length;
  const incomplete =
    invalidEvidenceCount > 0 || results.some((result) => result.status === 'ERROR' || result.status === 'SKIPPED');
  if (covered === 0) return 'FAILED';
  if (incomplete) return 'PARTIAL';
  return 'COMPLETED';
}

function validateDeterministicFindings(
  check: PolicyCheckDefinition,
  findings: DeterministicFinding[],
  turns: NormalizedTurn[],
): { findings: FindingDraft[]; invalidEvidenceCount: number } {
  let invalidEvidenceCount = 0;
  const validated: FindingDraft[] = [];

  for (const finding of findings) {
    const valid: EvidenceCandidate[] = [];
    const errors: string[] = [];
    for (const candidate of finding.evidence) {
      const result = validateEvidence(turns, candidate);
      if (result.valid) {
        valid.push(result);
      } else {
        errors.push(result.error);
      }
    }
    invalidEvidenceCount += errors.length;

    let reason = finding.evidenceUnavailableReason;
    if (valid.length === 0 && errors.length > 0) {
      reason = `Evidence validation failed: ${errors[0]}`;
    } else if (errors.length > 0) {
      reason = `Some evidence spans failed validation: ${errors[0]}`;
    } else if (valid.length === 0 && !reason) {
      reason = 'No evidence was supplied for this finding.';
    }

    validated.push({
      checkKey: check.checkKey,
      source: 'DETERMINISTIC',
      severity: check.severity,
      title: check.description.slice(0, 200),
      description: finding.description,
      evidence: valid,
      ...(reason ? { evidenceUnavailableReason: reason } : {}),
      deduplicationSuffix: finding.deduplicationSuffix,
    });
  }

  return { findings: validated, invalidEvidenceCount };
}

interface ValidatedSemanticCheck {
  checkKey: string;
  status: 'PASS' | 'FAIL' | 'AMBIGUOUS';
  confidence: number;
  reasoning: string;
  evidence: ValidatedEvidence[];
}

function validateSemanticOutput(
  output: SemanticOutput,
  expectedChecks: PolicyCheckDefinition[],
  rawTurns: NormalizedTurn[],
  redactedTurns: NormalizedTurn[],
): { valid: true; checks: ValidatedSemanticCheck[] } | { valid: false; status: 'MALFORMED_OUTPUT' | 'INVALID_EVIDENCE'; error: string } {
  const expectedKeys = new Set(expectedChecks.map((check) => check.checkKey));
  const seenKeys = new Set<string>();

  for (const check of output.checks) {
    if (!expectedKeys.has(check.checkKey)) {
      return { valid: false, status: 'MALFORMED_OUTPUT', error: `unknown check key ${check.checkKey}` };
    }
    if (seenKeys.has(check.checkKey)) {
      return { valid: false, status: 'MALFORMED_OUTPUT', error: `duplicate check key ${check.checkKey}` };
    }
    seenKeys.add(check.checkKey);
  }
  if (seenKeys.size !== expectedKeys.size) {
    return { valid: false, status: 'MALFORMED_OUTPUT', error: 'semantic output did not return every requested check exactly once' };
  }

  const validated: ValidatedSemanticCheck[] = [];
  for (const check of output.checks) {
    if (check.status === 'FAIL' && check.evidence.length === 0) {
      return { valid: false, status: 'INVALID_EVIDENCE', error: `check ${check.checkKey} returned FAIL without evidence` };
    }

    const evidence: ValidatedEvidence[] = [];
    for (const candidate of check.evidence) {
      const resolved = resolveSemanticEvidence(rawTurns, redactedTurns, candidate.turnIndex, candidate.quote);
      if (!resolved.valid) {
        return {
          valid: false,
          status: 'INVALID_EVIDENCE',
          error: `check ${check.checkKey}: ${resolved.error}`,
        };
      }
      evidence.push(resolved);
    }

    validated.push({
      checkKey: check.checkKey,
      status: check.status,
      confidence: check.confidence,
      reasoning: check.reasoning,
      evidence,
    });
  }

  return { valid: true, checks: validated };
}

/**
 * Executes one audit attempt. Safe to call concurrently or repeatedly for the
 * same run: database claim/lock plus unique constraints guard business effects.
 */
export async function processAuditRun(
  auditRunId: string,
  options: ProcessAuditRunOptions = {},
): Promise<ProcessAuditRunResult> {
  const env = getEnv();
  const logger = (options.logger ?? rootLogger).child({ auditRunId });
  const maxAttempts = options.maxAttempts ?? env.AUDIT_JOB_ATTEMPTS;

  const initial = await prisma.auditRun.findUnique({
    where: { id: auditRunId },
    select: { executionStatus: true },
  });
  if (!initial) throw notFound(`Audit run ${auditRunId} not found`);
  if (isTerminalExecutionStatus(initial.executionStatus)) {
    return { auditRunId, status: 'skipped', reason: 'terminal' };
  }

  const claim = await claimAuditRun(auditRunId, env.AUDIT_STALE_RUNNING_MS);
  if (!claim.claimed) {
    return { auditRunId, status: 'skipped', reason: claim.reason ?? 'not_claimed' };
  }

  const run = await prisma.auditRun.findUnique({
    where: { id: auditRunId },
    include: {
      call: true,
      policyVersion: {
        include: { policy: true, checks: { orderBy: { sortOrder: 'asc' } } },
      },
    },
  });
  if (!run) throw notFound(`Audit run ${auditRunId} not found`);

  const evaluator = options.evaluator ?? createEvaluator(env);

  try {
    const turns = parseStoredTranscript(run.call.transcript);
    if (transcriptHashForTurns(turns) !== run.call.transcriptHash) {
      return await finalize(
        auditRunId,
        {
          executionStatus: 'FAILED',
          results: [],
          findings: [],
          providerRuns: [],
          providerFailures: 0,
          invalidEvidenceCount: 0,
          failureCode: 'TRANSCRIPT_INTEGRITY_ERROR',
          failureMessage: 'Stored transcript hash does not match the canonical transcript',
        },
        [],
        logger,
      );
    }

    let definitions: PolicyCheckDefinition[];
    try {
      definitions = definitionsForAudit(run.policyVersion);
      assertPolicyIntegrity(run.policyVersion, definitions);
    } catch (error) {
      return await finalize(
        auditRunId,
        {
          executionStatus: 'FAILED',
          results: [],
          findings: [],
          providerRuns: [],
          providerFailures: 0,
          invalidEvidenceCount: 0,
          failureCode: 'POLICY_INTEGRITY_ERROR',
          failureMessage: sanitizeFailureMessage(error),
        },
        [],
        logger,
      );
    }

    const metadata = run.call.metadata as Record<string, unknown>;
    const results: ResultDraft[] = [];
    const findings: FindingDraft[] = [];
    const pendingSemantic: Array<{ check: PolicyCheckDefinition; deterministicPassed: boolean }> = [];
    let invalidEvidenceCount = 0;

    for (const check of definitions) {
      if (check.mode === 'SEMANTIC') {
        pendingSemantic.push({ check, deterministicPassed: false });
        continue;
      }

      const deterministic = evaluateDeterministicCheck(check, { turns, metadata });

      if (check.mode === 'COMBINED' && (deterministic.status === 'PASS' || deterministic.status === 'SKIP')) {
        pendingSemantic.push({ check, deterministicPassed: deterministic.status === 'PASS' });
        continue;
      }

      results.push({
        checkKey: check.checkKey,
        mode: check.mode,
        severity: check.severity,
        mandatory: check.mandatory,
        status: mapDeterministicStatus(deterministic.status),
        covered: deterministic.covered,
        reasoning: deterministic.reason,
      });

      if (deterministic.findings.length > 0) {
        const validated = validateDeterministicFindings(check, deterministic.findings, turns);
        findings.push(...validated.findings);
        invalidEvidenceCount += validated.invalidEvidenceCount;
      }
    }

    let providerFailures = 0;
    let failureCode: string | undefined;
    let failureMessage: string | undefined;
    let executionStatus: 'COMPLETED' | 'PARTIAL' | 'FAILED' = 'COMPLETED';

    if (pendingSemantic.length > 0) {
      const redacted = redactForProvider(turns, metadata, env.PII_REDACTION_ENABLED);
      const startedAt = Date.now();
      let output: SemanticOutput;
      try {
        const raw = await withTimeout(
          evaluator.evaluate({
            auditRunId,
            callId: run.callId,
            policyKey: run.policyVersion.policy.key,
            policyVersion: run.policyVersion.version,
            promptVersion: run.promptVersion,
            checks: pendingSemantic.map(({ check, deterministicPassed }) => ({
              checkKey: check.checkKey,
              description: check.description,
              severity: check.severity,
              instruction: check.semanticInstruction ?? check.description,
              deterministicPassed,
            })),
            turns: redacted.turns,
            metadata: redacted.metadata,
          }),
          env.PROVIDER_TIMEOUT_MS,
          () => new ProviderError('TIMEOUT', 'Semantic evaluator exceeded configured timeout', true),
        );
        output = raw;
      } catch (error) {
        const providerError =
          error instanceof ProviderError
            ? error
            : new ProviderError('PROVIDER_ERROR', 'Semantic evaluator failed', true);
        const latencyMs = Date.now() - startedAt;
        const providerRun: ProviderRunDraft = {
          provider: evaluator.name,
          model: evaluator.model,
          promptVersion: run.promptVersion,
          configHash: run.configHash,
          status: PROVIDER_STATUS_BY_ERROR[providerError.kind],
          latencyMs,
          errorClass: providerError.kind,
          errorMessage: sanitizeFailureMessage(providerError),
        };

        if (providerError.transient && claim.attempt < maxAttempts) {
          await scheduleRetry(auditRunId, providerRun, `SEMANTIC_PROVIDER_${providerError.kind}`, sanitizeFailureMessage(providerError));
          throw new RetryableAuditError(auditRunId, `Transient semantic provider failure: ${providerError.kind}`);
        }

        providerFailures = 1;
        failureCode = `SEMANTIC_PROVIDER_${providerError.kind}`;
        failureMessage = sanitizeFailureMessage(providerError);
        for (const { check } of pendingSemantic) {
          results.push({
            checkKey: check.checkKey,
            mode: check.mode,
            severity: check.severity,
            mandatory: check.mandatory,
            status: 'ERROR',
            covered: false,
            reasoning: `Semantic evaluation unavailable: ${providerError.kind}`,
          });
        }
        logger.warn({ providerStatus: providerRun.status, providerFailures }, 'semantic provider failure finalized');
        if (providerRun.status === 'MALFORMED_OUTPUT') {
          failureCode = 'SEMANTIC_OUTPUT_MALFORMED';
        }
        // finalize below
        executionStatus = executionStatusFor(results, invalidEvidenceCount);
        return await finalize(
          auditRunId,
          {
            executionStatus,
            results,
            findings,
            providerRuns: [providerRun],
            providerFailures,
            invalidEvidenceCount,
            ...(failureCode ? { failureCode } : {}),
            ...(failureMessage ? { failureMessage } : {}),
          },
          definitions,
          logger,
        );
      }

      const latencyMs = Date.now() - startedAt;
      const parsed = semanticOutputSchema.safeParse(output);
      if (!parsed.success) {
        providerFailures = 1;
        failureCode = 'SEMANTIC_OUTPUT_MALFORMED';
        failureMessage = 'Semantic provider output did not match the strict response schema';
        for (const { check } of pendingSemantic) {
          results.push({
            checkKey: check.checkKey,
            mode: check.mode,
            severity: check.severity,
            mandatory: check.mandatory,
            status: 'ERROR',
            covered: false,
            reasoning: 'Semantic output failed strict schema validation',
          });
        }
        const providerRun: ProviderRunDraft = {
          provider: evaluator.name,
          model: evaluator.model,
          promptVersion: run.promptVersion,
          configHash: run.configHash,
          status: 'MALFORMED_OUTPUT',
          latencyMs,
          errorClass: 'SCHEMA_VALIDATION',
          errorMessage: failureMessage,
        };
        executionStatus = executionStatusFor(results, invalidEvidenceCount);
        return await finalize(
          auditRunId,
          {
            executionStatus,
            results,
            findings,
            providerRuns: [providerRun],
            providerFailures,
            invalidEvidenceCount,
            failureCode,
            failureMessage,
          },
          definitions,
          logger,
        );
      }

      const validated = validateSemanticOutput(parsed.data, pendingSemantic.map(({ check }) => check), turns, redacted.turns);
      const providerRunBase = {
        provider: parsed.data.provider || evaluator.name,
        model: parsed.data.model || evaluator.model,
        promptVersion: run.promptVersion,
        configHash: run.configHash,
        latencyMs,
      };

      if (!validated.valid) {
        providerFailures = 1;
        invalidEvidenceCount += 1;
        failureCode = validated.status === 'INVALID_EVIDENCE' ? 'INVALID_EVIDENCE' : 'SEMANTIC_OUTPUT_MALFORMED';
        failureMessage = validated.error;
        for (const { check } of pendingSemantic) {
          results.push({
            checkKey: check.checkKey,
            mode: check.mode,
            severity: check.severity,
            mandatory: check.mandatory,
            status: 'ERROR',
            covered: false,
            reasoning: `Semantic output rejected: ${validated.error}`,
          });
        }
        const providerRun: ProviderRunDraft = {
          ...providerRunBase,
          status: validated.status,
          errorClass: validated.status,
          errorMessage: validated.error.slice(0, 500),
        };
        executionStatus = executionStatusFor(results, invalidEvidenceCount);
        return await finalize(
          auditRunId,
          {
            executionStatus,
            results,
            findings,
            providerRuns: [providerRun],
            providerFailures,
            invalidEvidenceCount,
            failureCode,
            failureMessage,
          },
          definitions,
          logger,
        );
      }

      const validByKey = new Map(validated.checks.map((check) => [check.checkKey, check]));
      for (const { check } of pendingSemantic) {
        const outputCheck = validByKey.get(check.checkKey);
        if (!outputCheck) throw new Error(`Validated semantic output missing check ${check.checkKey}`);

        results.push({
          checkKey: check.checkKey,
          mode: check.mode,
          severity: check.severity,
          mandatory: check.mandatory,
          status: outputCheck.status,
          covered: true,
          reasoning: outputCheck.reasoning,
          confidence: outputCheck.confidence,
          rawOutput: outputCheck as unknown as Prisma.InputJsonValue,
          evidenceValid: true,
        });

        if (outputCheck.status === 'FAIL') {
          findings.push({
            checkKey: check.checkKey,
            source: 'SEMANTIC',
            severity: check.severity,
            title: check.description.slice(0, 200),
            description: outputCheck.reasoning,
            evidence: outputCheck.evidence,
            deduplicationSuffix: 'semantic',
          });
        }
      }

      const providerRun: ProviderRunDraft = {
        ...providerRunBase,
        status: 'SUCCESS',
      };
      return await finalize(
        auditRunId,
        {
          executionStatus: executionStatusFor(results, invalidEvidenceCount),
          results,
          findings,
          providerRuns: [providerRun],
          providerFailures: 0,
          invalidEvidenceCount,
        },
        definitions,
        logger,
      );
    }

    executionStatus = executionStatusFor(results, invalidEvidenceCount);

    return await finalize(
      auditRunId,
      {
        executionStatus,
        results,
        findings,
        providerRuns: [],
        providerFailures,
        invalidEvidenceCount,
        ...(failureCode ? { failureCode } : {}),
        ...(failureMessage ? { failureMessage } : {}),
      },
      definitions,
      logger,
    );
  } catch (error) {
    if (error instanceof RetryableAuditError) throw error;

    logger.error({ err: error }, 'audit attempt failed unexpectedly');
    if (claim.attempt < maxAttempts) {
      try {
        await prisma.$transaction(async (tx) => {
          await transitionAuditRun(tx, auditRunId, 'RETRY_WAIT', {
            eventType: 'audit.run.retry_scheduled',
            actor: 'worker',
            update: {
              lockedAt: null,
              lockToken: null,
              failureCode: 'INTERNAL_ERROR',
              failureMessage: sanitizeFailureMessage(error),
            },
            payload: { attempt: claim.attempt },
          });
        });
      } catch (retryError) {
        logger.error({ err: retryError, auditRunId }, 'failed to schedule audit retry; releasing owned lease');
        if (claim.lockToken) {
          try {
            await releaseAuditRunLock(auditRunId, claim.lockToken);
          } catch (unlockError) {
            logger.error({ err: unlockError, auditRunId }, 'failed to release owned audit lease');
          }
        }
      }
      throw error;
    }

    return await finalize(
      auditRunId,
      {
        executionStatus: 'FAILED',
        results: [],
        findings: [],
        providerRuns: [],
        providerFailures: 0,
        invalidEvidenceCount: 0,
        failureCode: 'INTERNAL_ERROR',
        failureMessage: sanitizeFailureMessage(error),
      },
      [],
      logger,
    );
  }
}

async function scheduleRetry(
  auditRunId: string,
  providerRun: ProviderRunDraft,
  failureCode: string,
  failureMessage: string,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.providerRun.create({
      data: {
        auditRunId,
        provider: providerRun.provider,
        model: providerRun.model,
        promptVersion: providerRun.promptVersion,
        configHash: providerRun.configHash,
        status: providerRun.status,
        latencyMs: providerRun.latencyMs,
        errorClass: providerRun.errorClass ?? null,
        errorMessage: providerRun.errorMessage ?? null,
      },
    });
    await transitionAuditRun(tx, auditRunId, 'RETRY_WAIT', {
      eventType: 'audit.run.retry_scheduled',
      actor: 'worker',
      update: { lockedAt: null, lockToken: null, failureCode, failureMessage },
      payload: { providerStatus: providerRun.status, failureCode },
    });
  });
}

async function finalize(
  auditRunId: string,
  input: FinalizationInput,
  checks: PolicyCheckDefinition[],
  logger: Logger,
): Promise<ProcessAuditRunResult> {
  const aggregation = aggregateVerdict({
    executionStatus: input.executionStatus,
    checks: checks.map((check) => ({
      checkKey: check.checkKey,
      mandatory: check.mandatory,
      severity: check.severity,
      mode: check.mode,
    })),
    results: input.results.map((result) => ({
      checkKey: result.checkKey,
      status: result.status,
      covered: result.covered,
    })),
    findings: input.findings.map((finding) => ({
      source: finding.source,
      severity: finding.severity,
      status: 'CONFIRMED',
      hasValidEvidence: finding.evidence.length > 0,
      evidenceUnavailableReason: finding.evidenceUnavailableReason ?? null,
    })),
    providerFailures: input.providerFailures,
    invalidEvidenceCount: input.invalidEvidenceCount,
  });

  try {
    await persistFinalization(auditRunId, input, aggregation);
  } catch (error) {
    if (isAppError(error) && error.code === 'ILLEGAL_STATE_TRANSITION') {
      logger.warn({ auditRunId }, 'audit run was finalized by another worker; skipping');
      return { auditRunId, status: 'skipped', reason: 'already_finalized' };
    }
    throw error;
  }

  logger.info(
    {
      verdict: aggregation.verdict,
      coveragePercent: aggregation.coveragePercent,
      executionStatus: input.executionStatus,
      findings: input.findings.length,
      providerFailures: input.providerFailures,
    },
    'audit run finalized',
  );

  return {
    auditRunId,
    status: input.executionStatus === 'FAILED' ? 'failed' : 'completed',
    verdict: aggregation.verdict,
    coveragePercent: aggregation.coveragePercent,
  };
}

async function persistFinalization(
  auditRunId: string,
  input: FinalizationInput,
  aggregation: AggregationOutput,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ execution_status: AuditExecutionStatus; call_id: string }>>`
      SELECT execution_status, call_id FROM "audit_runs" WHERE id = ${auditRunId}::uuid FOR UPDATE
    `;
    const row = rows[0];
    if (!row) throw notFound(`Audit run ${auditRunId} not found`);
    if (isTerminalExecutionStatus(row.execution_status)) {
      throw conflict('ILLEGAL_STATE_TRANSITION', `Audit run ${auditRunId} is already ${row.execution_status}`);
    }

    // A retry may have left partial rows only if a previous transaction failed
    // before commit; delete defensively. Provider runs are append-only history.
    await tx.evaluationResult.deleteMany({ where: { auditRunId } });
    await tx.finding.deleteMany({ where: { auditRunId } });

    let providerRunId: string | undefined;
    for (const providerRun of input.providerRuns) {
      const created = await tx.providerRun.create({
        data: {
          auditRunId,
          provider: providerRun.provider,
          model: providerRun.model,
          promptVersion: providerRun.promptVersion,
          configHash: providerRun.configHash,
          status: providerRun.status,
          latencyMs: providerRun.latencyMs,
          inputTokens: providerRun.inputTokens ?? null,
          outputTokens: providerRun.outputTokens ?? null,
          errorClass: providerRun.errorClass ?? null,
          errorMessage: providerRun.errorMessage ?? null,
        },
      });
      providerRunId = created.id;
    }

    for (const result of input.results) {
      await tx.evaluationResult.create({
        data: {
          auditRunId,
          checkKey: result.checkKey,
          mode: result.mode,
          severity: result.severity,
          mandatory: result.mandatory,
          status: result.status,
          covered: result.covered,
          reasoning: result.reasoning,
          confidence: result.confidence ?? null,
          rawOutput:
            result.rawOutput === undefined ? undefined : (result.rawOutput as Prisma.InputJsonValue),
          providerRunId: result.mode === 'DETERMINISTIC' ? null : providerRunId ?? null,
          evidenceValid: result.evidenceValid ?? null,
        },
      });
    }

    for (const finding of input.findings) {
      await tx.finding.create({
        data: {
          auditRunId,
          checkKey: finding.checkKey,
          source: finding.source,
          severity: finding.severity,
          status: 'CONFIRMED',
          title: finding.title.slice(0, 200),
          description: finding.description,
          evidenceUnavailableReason: finding.evidenceUnavailableReason ?? null,
          deduplicationKey: `${finding.checkKey}:${finding.deduplicationSuffix}`.slice(0, 200),
          evidence: {
            create: finding.evidence.map((evidence) => ({
              callId: row.call_id,
              turnIndex: evidence.turnIndex,
              startOffset: evidence.startOffset,
              endOffset: evidence.endOffset,
              excerpt: evidence.excerpt,
              contentHash: evidence.contentHash,
              valid: true,
            })),
          },
        },
      });
    }

    await transitionAuditRun(tx, auditRunId, input.executionStatus, {
      eventType: `audit.run.${input.executionStatus.toLowerCase()}`,
      actor: 'worker',
      update: {
        verdict: aggregation.verdict,
        coveragePercent: aggregation.coveragePercent,
        mandatoryChecksTotal: aggregation.mandatoryChecksTotal,
        mandatoryChecksCovered: aggregation.mandatoryChecksCovered,
        lockedAt: null,
        lockToken: null,
        failureCode: input.failureCode ?? (input.invalidEvidenceCount > 0 ? 'INVALID_EVIDENCE' : null),
        failureMessage: input.failureMessage ?? null,
      },
      payload: {
        verdict: aggregation.verdict,
        coveragePercent: aggregation.coveragePercent,
        reasonCodes: aggregation.reasonCodes,
        findings: input.findings.length,
        providerFailures: input.providerFailures,
      },
    });
  });
}

// ---------------------------------------------------------------------------
// Read and replay APIs
// ---------------------------------------------------------------------------

export async function getAuditById(id: string) {
  const audit = await prisma.auditRun.findUnique({
    where: { id },
    include: {
      call: {
        select: {
          id: true,
          source: true,
          sourceReference: true,
          transcriptHash: true,
          receivedAt: true,
        },
      },
      policyVersion: { include: { policy: true } },
      results: { orderBy: { checkKey: 'asc' } },
      providerRuns: { orderBy: { createdAt: 'asc' } },
      reviewDecisions: { orderBy: { createdAt: 'asc' } },
      replayOf: { select: { id: true, executionStatus: true, verdict: true } },
      _count: { select: { findings: true, replays: true } },
    },
  });
  if (!audit) throw notFound(`Audit run ${id} not found`);

  // DEF-02: reason codes are produced by verdict aggregation and recorded on
  // the finalization event, so read them back instead of duplicating them in a
  // column. Non-final runs legitimately have no reason codes yet.
  const finalEvent = await prisma.auditEvent.findFirst({
    where: {
      auditRunId: id,
      eventType: {
        in: ['audit.run.completed', 'audit.run.partial', 'audit.run.failed', 'audit.run.cancelled'],
      },
    },
    orderBy: { createdAt: 'desc' },
    select: { payload: true },
  });
  const payload = finalEvent?.payload;
  const reasonCodes =
    payload && typeof payload === 'object' && Array.isArray((payload as { reasonCodes?: unknown }).reasonCodes)
      ? ((payload as { reasonCodes: VerdictReasonCode[] }).reasonCodes)
      : [];

  return { ...audit, reasonCodes };
}

export interface FindingFilters {
  severity?: string;
  source?: string;
}

export async function getAuditFindings(id: string, filters: FindingFilters, skip: number, take: number) {
  const audit = await prisma.auditRun.findUnique({ where: { id }, select: { id: true } });
  if (!audit) throw notFound(`Audit run ${id} not found`);

  const where: Prisma.FindingWhereInput = {
    auditRunId: id,
    ...(filters.severity ? { severity: filters.severity as Prisma.EnumSeverityFilter['equals'] } : {}),
    ...(filters.source ? { source: filters.source as Prisma.EnumFindingSourceFilter['equals'] } : {}),
  };

  const [items, total] = await Promise.all([
    prisma.finding.findMany({
      where,
      include: { evidence: { orderBy: { turnIndex: 'asc' } } },
      orderBy: [{ severity: 'desc' }, { createdAt: 'asc' }],
      skip,
      take,
    }),
    prisma.finding.count({ where }),
  ]);
  return { items, total };
}

export async function replayAuditRun(originalId: string) {
  const original = await prisma.auditRun.findUnique({
    where: { id: originalId },
    include: {
      call: { select: { id: true } },
      policyVersion: { include: { policy: true, checks: { orderBy: { sortOrder: 'asc' } } } },
    },
  });
  if (!original) throw notFound(`Audit run ${originalId} not found`);
  if (!isTerminalExecutionStatus(original.executionStatus)) {
    throw conflict('AUDIT_NOT_FINAL', 'Only a finalized audit run can be replayed');
  }

  const mandatoryChecksTotal = original.policyVersion.checks.filter((check) => check.mandatory).length;
  const metadata = evaluatorMetadata(original.policyVersion.contentHash);

  return prisma.$transaction(async (tx) => {
    const replay = await tx.auditRun.create({
      data: {
        callId: original.callId,
        policyVersionId: original.policyVersionId,
        executionStatus: 'QUEUED',
        replayOfRunId: original.id,
        deduplicationKey: null,
        mandatoryChecksTotal,
        mandatoryChecksCovered: 0,
        evaluatorName: metadata.evaluatorName,
        evaluatorVersion: metadata.evaluatorVersion,
        promptVersion: metadata.promptVersion,
        configHash: metadata.configHash,
      },
    });

    await createAuditEvent(tx, {
      callId: original.callId,
      auditRunId: replay.id,
      aggregateType: 'AUDIT_RUN',
      aggregateId: replay.id,
      eventType: 'audit.run.replayed',
      toState: 'QUEUED',
      actor: 'api',
      payload: { replayOfRunId: original.id },
    });

    await tx.outboxEvent.create({
      data: {
        aggregateType: 'AUDIT_RUN',
        aggregateId: replay.id,
        eventType: 'audit.run.requested',
        payload: {
          auditRunId: replay.id,
          callId: original.callId,
          policyVersionId: original.policyVersionId,
          attempt: 0,
        },
        jobId: `audit-run-${replay.id}-a0`,
        status: 'PENDING',
        deduplicationKey: `audit_run:${replay.id}:a0`,
      },
    });

    return replay;
  });
}

export interface AuditListFilters {
  verdict?: ComplianceVerdict;
  executionStatus?: AuditExecutionStatus;
  policyVersionId?: string;
  search?: string;
  executedAfter?: Date;
  executedBefore?: Date;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function listAudits(filters: AuditListFilters, skip: number, take: number) {
  const search = filters.search?.trim();
  const isUuidSearch = search ? UUID_REGEX.test(search) : false;

  const where: Prisma.AuditRunWhereInput = {
    ...(filters.verdict ? { verdict: filters.verdict } : {}),
    ...(filters.executionStatus ? { executionStatus: filters.executionStatus } : {}),
    ...(filters.policyVersionId ? { policyVersionId: filters.policyVersionId } : {}),
    ...(filters.executedAfter || filters.executedBefore
      ? {
          createdAt: {
            ...(filters.executedAfter ? { gte: filters.executedAfter } : {}),
            ...(filters.executedBefore ? { lte: filters.executedBefore } : {}),
          },
        }
      : {}),
    ...(search
      ? {
          OR: [
            ...(isUuidSearch ? [{ id: search }, { callId: search }] : []),
            { call: { is: { sourceReference: { contains: search, mode: 'insensitive' } } } },
            { call: { is: { idempotencyKey: { contains: search, mode: 'insensitive' } } } },
          ],
        }
      : {}),
  };

  const [items, total] = await Promise.all([
    prisma.auditRun.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip,
      take,
      select: {
        id: true,
        callId: true,
        policyVersionId: true,
        executionStatus: true,
        verdict: true,
        coveragePercent: true,
        mandatoryChecksTotal: true,
        mandatoryChecksCovered: true,
        replayOfRunId: true,
        evaluatorName: true,
        evaluatorVersion: true,
        attempt: true,
        startedAt: true,
        completedAt: true,
        createdAt: true,
        failureCode: true,
        call: {
          select: {
            id: true,
            source: true,
            sourceReference: true,
            status: true,
            receivedAt: true,
          },
        },
        policyVersion: {
          select: {
            id: true,
            version: true,
            status: true,
            policy: { select: { id: true, key: true, name: true } },
          },
        },
        _count: { select: { findings: true, reviewDecisions: true } },
      },
    }),
    prisma.auditRun.count({ where }),
  ]);

  return { items, total };
}

export type MetricsWindow = '24h' | '7d' | '30d' | 'all';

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

function windowBounds(windowKey: MetricsWindow, now: Date) {
  const to = now;
  if (windowKey === 'all') {
    return { from: null, to, previousFrom: null, previousTo: null, granularity: 'day' as const };
  }
  const durationMs =
    windowKey === '24h'
      ? 24 * 60 * 60 * 1_000
      : windowKey === '7d'
        ? 7 * 24 * 60 * 60 * 1_000
        : 30 * 24 * 60 * 60 * 1_000;
  const from = new Date(to.getTime() - durationMs);
  const previousTo = from;
  const previousFrom = new Date(from.getTime() - durationMs);
  const granularity = windowKey === '24h' ? ('hour' as const) : ('day' as const);
  return { from, to, previousFrom, previousTo, granularity };
}

export async function getAuditMetrics(
  windowKey: MetricsWindow,
  now: Date = new Date(),
): Promise<AuditMetricsResponse> {
  const bounds = windowBounds(windowKey, now);
  const callWhere: Prisma.CallWhereInput = bounds.from
    ? { receivedAt: { gte: bounds.from, lte: bounds.to } }
    : {};
  const auditWhere: Prisma.AuditRunWhereInput = bounds.from
    ? { createdAt: { gte: bounds.from, lte: bounds.to } }
    : {};

  const [
    callsTotal,
    prevCallsTotal,
    statusGroups,
    verdictGroups,
    prevCompletedCount,
  ] = await Promise.all([
    prisma.call.count({ where: callWhere }),
    bounds.previousFrom && bounds.previousTo
      ? prisma.call.count({
          where: { receivedAt: { gte: bounds.previousFrom, lt: bounds.previousTo } },
        })
      : Promise.resolve(null),
    prisma.auditRun.groupBy({
      by: ['executionStatus'],
      where: auditWhere,
      _count: { _all: true },
    }),
    prisma.auditRun.groupBy({
      by: ['verdict'],
      where: {
        ...auditWhere,
        verdict: { not: null },
      },
      _count: { _all: true },
    }),
    bounds.previousFrom && bounds.previousTo
      ? prisma.auditRun.count({
          where: {
            createdAt: { gte: bounds.previousFrom, lt: bounds.previousTo },
            executionStatus: 'COMPLETED',
          },
        })
      : Promise.resolve(null),
  ]);

  const byStatus: Record<AuditExecutionStatus, number> = {
    QUEUED: 0,
    RUNNING: 0,
    RETRY_WAIT: 0,
    COMPLETED: 0,
    PARTIAL: 0,
    FAILED: 0,
    CANCELLED: 0,
  };
  let totalAudits = 0;
  for (const row of statusGroups) {
    byStatus[row.executionStatus] = row._count._all;
    totalAudits += row._count._all;
  }

  const verdicts: Record<ComplianceVerdict, number> = {
    PASSED: 0,
    FLAGGED: 0,
    NEEDS_REVIEW: 0,
    INCONCLUSIVE: 0,
  };
  for (const row of verdictGroups) {
    if (row.verdict) {
      verdicts[row.verdict] = row._count._all;
    }
  }

  const finalizedTotal =
    verdicts.PASSED + verdicts.FLAGGED + verdicts.NEEDS_REVIEW + verdicts.INCONCLUSIVE;
  const decisiveTotal = verdicts.PASSED + verdicts.FLAGGED;

  const ratePercent =
    finalizedTotal > 0 ? Math.round((verdicts.PASSED / finalizedTotal) * 1000) / 10 : null;
  const decisiveRatePercent =
    decisiveTotal > 0 ? Math.round((verdicts.PASSED / decisiveTotal) * 1000) / 10 : null;

  let buckets: Array<{ timestamp: string; count: number }> = [];
  let granularity: 'hour' | 'day' = bounds.granularity;
  let measuredAuditsPerSecond = 0;

  if (bounds.from) {
    const step = granularity === 'hour' ? '1 hour' : '1 day';
    const rows = await prisma.$queryRaw<Array<{ bucket: Date; count: number }>>`
      SELECT gs.bucket AS bucket, COALESCE(COUNT(a.id), 0)::int AS count
      FROM generate_series(
        date_trunc(${granularity}, ${bounds.from}::timestamptz),
        date_trunc(${granularity}, ${bounds.to}::timestamptz),
        ${step}::interval
      ) AS gs(bucket)
      LEFT JOIN "audit_runs" a
        ON date_trunc(${granularity}, a.completed_at) = gs.bucket
        AND a.completed_at >= ${bounds.from}::timestamptz
        AND a.completed_at <= ${bounds.to}::timestamptz
        AND a.execution_status IN ('COMPLETED', 'PARTIAL', 'FAILED')
      GROUP BY gs.bucket
      ORDER BY gs.bucket ASC
    `;
    buckets = rows.map((row) => ({
      timestamp: row.bucket.toISOString(),
      count: Number(row.count),
    }));
    const completedTotalInWindow = buckets.reduce((sum, item) => sum + item.count, 0);
    const spanSeconds = Math.max(1, (bounds.to.getTime() - bounds.from.getTime()) / 1_000);
    measuredAuditsPerSecond = Math.round((completedTotalInWindow / spanSeconds) * 1000) / 1000;
  } else {
    const spanRows = await prisma.$queryRaw<
      Array<{ min_at: Date | null; max_at: Date | null; total: number }>
    >`
      SELECT
        MIN(completed_at) AS min_at,
        MAX(completed_at) AS max_at,
        COUNT(*)::int AS total
      FROM "audit_runs"
      WHERE completed_at IS NOT NULL
        AND execution_status IN ('COMPLETED', 'PARTIAL', 'FAILED')
    `;
    const span = spanRows[0];
    if (span && span.min_at && span.max_at && span.total > 0) {
      const spanMs = Math.max(1_000, span.max_at.getTime() - span.min_at.getTime());
      granularity = spanMs <= 48 * 60 * 60 * 1_000 ? 'hour' : 'day';
      const step = granularity === 'hour' ? '1 hour' : '1 day';
      const rows = await prisma.$queryRaw<Array<{ bucket: Date; count: number }>>`
        SELECT gs.bucket AS bucket, COALESCE(COUNT(a.id), 0)::int AS count
        FROM generate_series(
          date_trunc(${granularity}, ${span.min_at}::timestamptz),
          date_trunc(${granularity}, ${span.max_at}::timestamptz),
          ${step}::interval
        ) AS gs(bucket)
        LEFT JOIN "audit_runs" a
          ON date_trunc(${granularity}, a.completed_at) = gs.bucket
          AND a.execution_status IN ('COMPLETED', 'PARTIAL', 'FAILED')
        GROUP BY gs.bucket
        ORDER BY gs.bucket ASC
      `;
      buckets = rows.map((row) => ({
        timestamp: row.bucket.toISOString(),
        count: Number(row.count),
      }));
      measuredAuditsPerSecond =
        Math.round((Number(span.total) / Math.max(1, spanMs / 1_000)) * 1000) / 1000;
    }
  }

  return {
    window: {
      key: windowKey,
      from: bounds.from ? bounds.from.toISOString() : null,
      to: bounds.to.toISOString(),
      previousFrom: bounds.previousFrom ? bounds.previousFrom.toISOString() : null,
      previousTo: bounds.previousTo ? bounds.previousTo.toISOString() : null,
    },
    calls: {
      total: callsTotal,
      previousTotal: prevCallsTotal,
    },
    audits: {
      total: totalAudits,
      completed: byStatus.COMPLETED,
      partial: byStatus.PARTIAL,
      failed: byStatus.FAILED,
      queued: byStatus.QUEUED,
      running: byStatus.RUNNING,
      retryWait: byStatus.RETRY_WAIT,
      cancelled: byStatus.CANCELLED,
      previousCompleted: prevCompletedCount,
    },
    verdicts: {
      ...verdicts,
      finalizedTotal,
    },
    compliance: {
      ratePercent,
      decisiveRatePercent,
      denominatorLabel: 'PASSED / finalized audits (PASSED + FLAGGED + NEEDS_REVIEW + INCONCLUSIVE)',
    },
    throughput: {
      granularity,
      measuredAuditsPerSecond,
      buckets,
    },
  };
}

export interface AuditQueueCounts {
  queued: number;
  running: number;
  retryWait: number;
  failed: number;
  partial: number;
  completed: number;
  cancelled: number;
}

export async function countAuditRunsByStatus(): Promise<AuditQueueCounts> {
  const groups = await prisma.auditRun.groupBy({
    by: ['executionStatus'],
    _count: { _all: true },
  });
  const counts: AuditQueueCounts = {
    queued: 0,
    running: 0,
    retryWait: 0,
    failed: 0,
    partial: 0,
    completed: 0,
    cancelled: 0,
  };
  for (const group of groups) {
    switch (group.executionStatus) {
      case 'QUEUED':
        counts.queued = group._count._all;
        break;
      case 'RUNNING':
        counts.running = group._count._all;
        break;
      case 'RETRY_WAIT':
        counts.retryWait = group._count._all;
        break;
      case 'FAILED':
        counts.failed = group._count._all;
        break;
      case 'PARTIAL':
        counts.partial = group._count._all;
        break;
      case 'COMPLETED':
        counts.completed = group._count._all;
        break;
      case 'CANCELLED':
        counts.cancelled = group._count._all;
        break;
    }
  }
  return counts;
}
