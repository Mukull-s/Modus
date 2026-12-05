import { OutboxStatus, Prisma, type OutboxEvent } from '@prisma/client';
import type { Logger } from 'pino';
import { getEnv } from '../config/env';
import { createAuditEvent, transitionAuditRun } from '../domain/stateMachine';
import { logger as rootLogger } from '../lib/logger';
import { prisma } from '../lib/prisma';
import type { OutboxJobPublisher } from './queue';

export interface DispatchResult {
  claimed: number;
  published: number;
  failed: number;
}

export interface RecoveryResult {
  staleOutboxRecovered: number;
  stuckRunsRecovered: number;
  redispatchEventsCreated: number;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

interface ClaimedOutboxEvent {
  id: string;
  eventType: string;
  jobId: string;
  payload: unknown;
  attempts: number;
}

/**
 * A deterministic payload/schema failure. Only errors of this type are
 * dead-lettered; every other error is treated as transient infrastructure
 * trouble so Redis/PostgreSQL outages can never exhaust into a permanent state.
 */
export class PermanentOutboxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentOutboxError';
  }
}

/**
 * Claims a batch of pending outbox events using SKIP LOCKED, commits the claim,
 * and only then publishes to BullMQ. A crash after claim leaves a DISPATCHING
 * row that the reconciler can safely reset; a Redis failure leaves the event
 * durable in PostgreSQL.
 */
export async function dispatchOutboxBatch(deps: {
  publisher: OutboxJobPublisher;
  batchSize?: number;
  now?: Date;
  logger?: Logger;
}): Promise<DispatchResult> {
  const env = getEnv();
  const logger = (deps.logger ?? rootLogger).child({ component: 'outbox-dispatcher' });
  const batchSize = deps.batchSize ?? env.OUTBOX_BATCH_SIZE;
  const now = deps.now ?? new Date();

  const claimed = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "outbox_events"
      WHERE status = 'PENDING' AND available_at <= ${now}
      ORDER BY created_at ASC
      LIMIT ${batchSize}
      FOR UPDATE SKIP LOCKED
    `;
    if (rows.length === 0) return [] as ClaimedOutboxEvent[];

    const ids = rows.map((row) => row.id);
    await tx.outboxEvent.updateMany({
      where: { id: { in: ids }, status: 'PENDING' },
      data: { status: 'DISPATCHING', lockedAt: now, attempts: { increment: 1 } },
    });

    const fresh = await tx.outboxEvent.findMany({ where: { id: { in: ids } } });
    return fresh.map((event) => ({
      id: event.id,
      eventType: event.eventType,
      jobId: event.jobId,
      payload: event.payload,
      attempts: event.attempts,
    }));
  });

  let published = 0;
  let failed = 0;

  for (const event of claimed) {
    try {
      const payload = event.payload as { auditRunId?: unknown } & Record<string, unknown>;
      if (typeof payload.auditRunId !== 'string') {
        throw new PermanentOutboxError('outbox payload is missing auditRunId');
      }
      await withTimeout(
        deps.publisher.publish({
          jobId: event.jobId,
          eventType: event.eventType,
          payload: payload as { auditRunId: string; callId: string; policyVersionId: string },
        }),
        env.OUTBOX_PUBLISH_TIMEOUT_MS,
        'outbox publish timed out',
      );
      await prisma.outboxEvent.update({
        where: { id: event.id },
        data: { status: 'DISPATCHED', dispatchedAt: new Date(), lockedAt: null, lastError: null },
      });
      published += 1;
    } catch (error) {
      failed += 1;
      const permanent = error instanceof PermanentOutboxError;
      const message = error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 500) : 'unknown publish error';
      const exhausted = event.attempts >= env.OUTBOX_MAX_ATTEMPTS;
      const backoffMs = Math.min(2 ** Math.min(event.attempts, 10) * 1_000, 60_000);
      const jitter = Math.floor(Math.random() * Math.max(1, backoffMs * 0.2));
      await prisma.outboxEvent.update({
        where: { id: event.id },
        data: {
          // Permanent payload/schema errors are the only dead-letter path.
          // Transient Redis/PostgreSQL failures remain PENDING and retryable,
          // even after OUTBOX_MAX_ATTEMPTS (which only controls error logging).
          status: permanent ? 'FAILED' : 'PENDING',
          permanentFailure: permanent,
          lockedAt: null,
          lastError: message,
          availableAt: new Date(Date.now() + (permanent ? 0 : backoffMs + jitter)),
        },
      });
      if (permanent) {
        logger.error(
          { eventId: event.id, attempts: event.attempts, error: message },
          'outbox event permanently failed; retained for inspection',
        );
      } else if (exhausted) {
        logger.error(
          { eventId: event.id, attempts: event.attempts, error: message },
          'outbox publish exceeded the retry threshold; event remains PENDING and retryable',
        );
      } else {
        logger.warn(
          { eventId: event.id, attempts: event.attempts, error: message },
          'outbox publish failed; event retained in PostgreSQL',
        );
      }
    }
  }

  return { claimed: claimed.length, published, failed };
}

/**
 * Recovers work that would otherwise be stranded by a Redis outage, a crashed
 * dispatcher, or a crashed worker. It never invents business state: it only
 * moves durable outbox rows and audit runs back into a retryable state.
 */
export async function reconcileOutboxAndRuns(deps: {
  now?: Date;
  logger?: Logger;
} = {}): Promise<RecoveryResult> {
  const env = getEnv();
  const logger = (deps.logger ?? rootLogger).child({ component: 'reconciler' });
  const now = deps.now ?? new Date();
  let staleOutboxRecovered = 0;
  let stuckRunsRecovered = 0;
  let redispatchEventsCreated = 0;

  const staleDispatching = await prisma.outboxEvent.updateMany({
    where: {
      status: 'DISPATCHING',
      lockedAt: { lt: new Date(now.getTime() - 60_000) },
    },
    data: { status: 'PENDING', lockedAt: null, availableAt: now },
  });
  staleOutboxRecovered += staleDispatching.count;

  // Legacy or recoverable FAILED rows may be revived. Rows explicitly marked
  // permanentFailure are dead-lettered and must never be reset automatically.
  const strandedFailed = await prisma.outboxEvent.updateMany({
    where: {
      status: 'FAILED',
      permanentFailure: false,
      updatedAt: { lt: new Date(now.getTime() - 10 * 60_000) },
    },
    data: { status: 'PENDING', attempts: 0, lockedAt: null, availableAt: now },
  });
  staleOutboxRecovered += strandedFailed.count;

  const stuckRunning = await prisma.auditRun.findMany({
    where: {
      executionStatus: 'RUNNING',
      updatedAt: { lt: new Date(now.getTime() - env.AUDIT_STALE_RUNNING_MS) },
    },
    select: { id: true, callId: true, policyVersionId: true, attempt: true },
    take: 50,
  });

  for (const run of stuckRunning) {
    try {
      await prisma.$transaction(async (tx) => {
        await transitionAuditRun(tx, run.id, 'RETRY_WAIT', {
          eventType: 'audit.run.reclaimed_stale',
          actor: 'reconciler',
          update: { lockedAt: null, failureCode: 'STALE_RUNNING', failureMessage: 'Recovered by reconciler' },
          payload: { attempt: run.attempt },
        });
        await createRecoveryOutbox(tx, run.id, run.callId, run.policyVersionId, run.attempt, now);
      });
      stuckRunsRecovered += 1;
      redispatchEventsCreated += 1;
    } catch (error) {
      logger.warn({ auditRunId: run.id, err: error }, 'failed to recover stale running audit');
    }
  }

  const orphanedRuns = await prisma.auditRun.findMany({
    where: {
      executionStatus: { in: ['QUEUED', 'RETRY_WAIT'] },
      updatedAt: { lt: new Date(now.getTime() - Math.max(30_000, env.AUDIT_STALE_RUNNING_MS)) },
    },
    select: { id: true, callId: true, policyVersionId: true, attempt: true },
    take: 50,
  });

  for (const run of orphanedRuns) {
    const latest = await prisma.outboxEvent.findFirst({
      where: { aggregateId: run.id, eventType: 'audit.run.requested' },
      orderBy: { createdAt: 'desc' },
    });
    if (latest && (latest.status === 'PENDING' || latest.status === 'DISPATCHING')) continue;
    if (latest && latest.status === 'DISPATCHED' && now.getTime() - latest.createdAt.getTime() < 60_000) continue;

    try {
      await prisma.$transaction(async (tx) => {
        await createRedispatchEvent(tx, run.id, run.callId, run.policyVersionId, run.attempt, latest?.id, now);
      });
      redispatchEventsCreated += 1;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') continue;
      logger.warn({ auditRunId: run.id, err: error }, 'failed to create redispatch outbox event');
    }
  }

  if (staleOutboxRecovered > 0 || stuckRunsRecovered > 0 || redispatchEventsCreated > 0) {
    logger.info({ staleOutboxRecovered, stuckRunsRecovered, redispatchEventsCreated }, 'outbox reconciliation completed');
  }

  return { staleOutboxRecovered, stuckRunsRecovered, redispatchEventsCreated };
}

async function createRecoveryOutbox(
  tx: Prisma.TransactionClient,
  auditRunId: string,
  callId: string,
  policyVersionId: string,
  attempt: number,
  now: Date,
): Promise<void> {
  const previous = await tx.outboxEvent.findFirst({
    where: { aggregateId: auditRunId, eventType: 'audit.run.requested' },
    orderBy: { createdAt: 'desc' },
  });
  await createRedispatchEvent(tx, auditRunId, callId, policyVersionId, attempt, previous?.id, now);
}

async function createRedispatchEvent(
  tx: Prisma.TransactionClient,
  auditRunId: string,
  callId: string,
  policyVersionId: string,
  attempt: number,
  previousEventId: string | undefined,
  now: Date,
): Promise<void> {
  const suffix = previousEventId ?? `a${attempt}`;
  const deduplicationKey = `audit_run:${auditRunId}:recovery:${suffix}`;
  await tx.outboxEvent.create({
    data: {
      aggregateType: 'AUDIT_RUN',
      aggregateId: auditRunId,
      eventType: 'audit.run.requested',
      payload: { auditRunId, callId, policyVersionId, attempt },
      jobId: `audit-run-${auditRunId}-recovery-${suffix}`,
      status: 'PENDING',
      deduplicationKey,
      availableAt: now,
    },
  });
  await createAuditEvent(tx, {
    callId,
    auditRunId,
    aggregateType: 'AUDIT_RUN',
    aggregateId: auditRunId,
    eventType: 'audit.run.redispatch_requested',
    actor: 'reconciler',
    payload: { previousEventId: previousEventId ?? null, attempt },
  });
}

export async function countOutboxByStatus(): Promise<Record<OutboxStatus, number>> {
  const groups = await prisma.outboxEvent.groupBy({ by: ['status'], _count: { _all: true } });
  const result: Record<OutboxStatus, number> = {
    PENDING: 0,
    DISPATCHING: 0,
    DISPATCHED: 0,
    FAILED: 0,
  };
  for (const group of groups) {
    result[group.status] = group._count._all;
  }
  return result;
}

export type { OutboxEvent };
export type { OutboxJobPublisher } from './queue';
