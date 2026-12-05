import { Prisma, type AuditRun, type Call, type ComplianceVerdict } from '@prisma/client';
import { getEnv } from '../config/env';
import { getActivePolicyVersion } from './policies.service';
import type { PolicyVersionWithChecks } from './policies.service';
import { evaluatorMetadata } from './evaluatorMetadata';
import { createAuditEvent, transitionCall } from '../domain/stateMachine';
import {
  normalizeCallPayload,
  requestPayloadHash,
  storedTranscriptJson,
  type NormalizedCallPayload,
  type RawCallPayload,
} from '../domain/transcript';
import { conflict } from '../lib/errors';
import { prisma } from '../lib/prisma';

export interface IngestionResult {
  call: Call;
  auditRuns: AuditRun[];
  policyVersion?: PolicyVersionWithChecks;
  idempotentReplay: boolean;
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

async function findCallWithRuns(idempotencyKey: string) {
  return prisma.call.findUnique({
    where: { idempotencyKey },
    include: {
      auditRuns: {
        orderBy: { createdAt: 'desc' },
        include: { policyVersion: { include: { checks: { orderBy: { sortOrder: 'asc' } }, policy: true } } },
      },
    },
  });
}

/**
 * Ingests a call, creates a pinned audit run and an outbox event in one
 * PostgreSQL transaction. It never enqueues to Redis directly: that is the
 * outbox dispatcher's job, after the transaction commits.
 */
export async function ingestCall(
  payload: RawCallPayload,
  idempotencyKey: string,
): Promise<IngestionResult> {
  const env = getEnv();
  const normalized: NormalizedCallPayload = normalizeCallPayload(payload);
  const requestHash = requestPayloadHash(normalized);
  const policyKey = normalized.policyKey ?? env.DEFAULT_POLICY_KEY;

  const existing = await findCallWithRuns(idempotencyKey);
  if (existing) {
    return replayOrConflict(existing, requestHash);
  }

  try {
    return await prisma.$transaction(async (tx) => {
      // Re-check inside the transaction. The unique constraint remains the final
      // arbiter for two concurrent requests with the same key.
      const concurrentExisting = await tx.call.findUnique({
        where: { idempotencyKey },
        include: {
          auditRuns: {
            orderBy: { createdAt: 'desc' },
            include: { policyVersion: { include: { checks: { orderBy: { sortOrder: 'asc' } }, policy: true } } },
          },
        },
      });
      if (concurrentExisting) {
        if (concurrentExisting.requestHash !== requestHash) {
          throw conflict('IDEMPOTENCY_CONFLICT', 'Idempotency key was reused with a different payload', {
            callId: concurrentExisting.id,
          });
        }
        return {
          call: concurrentExisting,
          auditRuns: concurrentExisting.auditRuns,
          ...(concurrentExisting.auditRuns[0]?.policyVersion
            ? { policyVersion: concurrentExisting.auditRuns[0].policyVersion }
            : {}),
          idempotentReplay: true,
        };
      }

      const policyVersion = await getActivePolicyVersion(tx, policyKey);
      const mandatoryChecksTotal = policyVersion.checks.filter((check) => check.mandatory).length;
      const metadata = evaluatorMetadata(policyVersion.contentHash);

      const call = await tx.call.create({
        data: {
          idempotencyKey,
          requestHash,
          sourceReference: normalized.sourceReference ?? null,
          source: normalized.source ?? null,
          status: 'RECEIVED',
          transcript: storedTranscriptJson(normalized) as Prisma.InputJsonValue,
          canonicalTranscript: normalized.transcript.canonical,
          transcriptHash: normalized.transcript.hash,
          metadata: normalized.metadata as Prisma.InputJsonValue,
          callStartedAt: normalized.callStartedAt ? new Date(normalized.callStartedAt) : null,
          callEndedAt: normalized.callEndedAt ? new Date(normalized.callEndedAt) : null,
        },
      });

      await createAuditEvent(tx, {
        callId: call.id,
        aggregateType: 'CALL',
        aggregateId: call.id,
        eventType: 'call.received',
        toState: 'RECEIVED',
        actor: 'api',
        payload: {
          transcriptHash: normalized.transcript.hash,
          transcriptTurns: normalized.transcript.turns.length,
        },
      });

      await transitionCall(tx, call.id, 'VALIDATED', {
        eventType: 'call.validated',
        actor: 'api',
        payload: { charCount: normalized.transcript.charCount },
      });

      const auditRun = await tx.auditRun.create({
        data: {
          callId: call.id,
          policyVersionId: policyVersion.id,
          executionStatus: 'QUEUED',
          mandatoryChecksTotal,
          mandatoryChecksCovered: 0,
          deduplicationKey: `initial:${call.id}:${policyVersion.id}`,
          evaluatorName: metadata.evaluatorName,
          evaluatorVersion: metadata.evaluatorVersion,
          promptVersion: metadata.promptVersion,
          configHash: metadata.configHash,
        },
      });

      await createAuditEvent(tx, {
        callId: call.id,
        auditRunId: auditRun.id,
        aggregateType: 'AUDIT_RUN',
        aggregateId: auditRun.id,
        eventType: 'audit.run.created',
        toState: 'QUEUED',
        actor: 'api',
        payload: {
          policyKey,
          policyVersion: policyVersion.version,
          policyContentHash: policyVersion.contentHash,
        },
      });

      await tx.outboxEvent.create({
        data: {
          aggregateType: 'AUDIT_RUN',
          aggregateId: auditRun.id,
          eventType: 'audit.run.requested',
          payload: {
            auditRunId: auditRun.id,
            callId: call.id,
            policyVersionId: policyVersion.id,
            attempt: 0,
          },
          jobId: `audit-run-${auditRun.id}-a0`,
          status: 'PENDING',
          deduplicationKey: `audit_run:${auditRun.id}:a0`,
        },
      });

      await transitionCall(tx, call.id, 'PERSISTED', {
        eventType: 'call.persisted',
        actor: 'api',
        payload: { auditRunId: auditRun.id },
      });

      // Return the committed row so the API response reflects PERSISTED, not
      // the RECEIVED snapshot captured before the state transitions.
      const persistedCall = await tx.call.findUniqueOrThrow({ where: { id: call.id } });
      return { call: persistedCall, auditRuns: [auditRun], policyVersion, idempotentReplay: false };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      const raced = await findCallWithRuns(idempotencyKey);
      if (raced) return replayOrConflict(raced, requestHash);
    }
    throw error;
  }
}

type CallWithRuns = Call & {
  auditRuns: Array<AuditRun & { policyVersion?: PolicyVersionWithChecks }>;
};

function replayOrConflict(existing: CallWithRuns, requestHash: string): IngestionResult {
  if (existing.requestHash !== requestHash) {
    throw conflict('IDEMPOTENCY_CONFLICT', 'Idempotency key was reused with a different payload', {
      callId: existing.id,
    });
  }
  return {
    call: existing,
    auditRuns: existing.auditRuns,
    ...(existing.auditRuns[0]?.policyVersion ? { policyVersion: existing.auditRuns[0].policyVersion } : {}),
    idempotentReplay: true,
  };
}

export interface CallListFilters {
  status?: string;
  verdict?: string;
  sourceReference?: string;
  receivedAfter?: Date;
  receivedBefore?: Date;
}

export async function listCalls(filters: CallListFilters, skip: number, take: number) {
  const where: Prisma.CallWhereInput = {
    ...(filters.status ? { status: filters.status as Prisma.EnumCallStatusFilter['equals'] } : {}),
    ...(filters.sourceReference ? { sourceReference: filters.sourceReference } : {}),
    ...(filters.receivedAfter || filters.receivedBefore
      ? {
          receivedAt: {
            ...(filters.receivedAfter ? { gte: filters.receivedAfter } : {}),
            ...(filters.receivedBefore ? { lte: filters.receivedBefore } : {}),
          },
        }
      : {}),
    ...(filters.verdict
      ? { auditRuns: { some: { verdict: filters.verdict as ComplianceVerdict } } }
      : {}),
  };

  const [items, total] = await Promise.all([
    prisma.call.findMany({
      where,
      orderBy: { receivedAt: 'desc' },
      skip,
      take,
      select: {
        id: true,
        source: true,
        sourceReference: true,
        status: true,
        transcriptHash: true,
        receivedAt: true,
        callStartedAt: true,
        callEndedAt: true,
        metadata: true,
        auditRuns: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            id: true,
            executionStatus: true,
            verdict: true,
            coveragePercent: true,
            createdAt: true,
            completedAt: true,
          },
        },
      },
    }),
    prisma.call.count({ where }),
  ]);
  return { items, total };
}

export async function getCallById(id: string) {
  const call = await prisma.call.findUnique({
    where: { id },
    include: {
      auditRuns: {
        orderBy: { createdAt: 'desc' },
        include: {
          policyVersion: { include: { policy: true } },
          _count: { select: { findings: true } },
        },
      },
    },
  });
  if (!call) return undefined;
  return call;
}
