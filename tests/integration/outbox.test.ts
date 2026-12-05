import { prisma } from '../../src/lib/prisma';
import { randomUUID } from 'node:crypto';
import { ingestCall } from '../../src/services/calls.service';
import { ensureDefaultPolicy } from '../../src/services/policies.service';
import {
  dispatchOutboxBatch,
  reconcileOutboxAndRuns,
  type OutboxJobPublisher,
} from '../../src/services/outbox.service';
import { compliantTurns } from '../helpers/fixtures';
import { closeTestResources, resetDatabase, uniqueKey } from '../helpers/testDb';

class RecordingPublisher implements OutboxJobPublisher {
  readonly published: Array<{ jobId: string; eventType: string; payload: Record<string, unknown> }> = [];

  async publish(input: { jobId: string; eventType: string; payload: Record<string, unknown> }): Promise<void> {
    this.published.push(input);
  }
}

class FailingPublisher implements OutboxJobPublisher {
  async publish(): Promise<void> {
    throw new Error('redis unavailable');
  }
}

async function ingestOnce(): Promise<{ callId: string; auditRunId: string; outboxId: string }> {
  const result = await ingestCall(
    {
      source: 'outbox-test',
      metadata: {},
      transcript: { turns: compliantTurns.map(({ speaker, text }) => ({ speaker, text })) },
    },
    uniqueKey('outbox'),
  );
  const auditRunId = result.auditRuns[0]!.id;
  const outbox = await prisma.outboxEvent.findFirstOrThrow({ where: { aggregateId: auditRunId } });
  return { callId: result.call.id, auditRunId, outboxId: outbox.id };
}

beforeEach(async () => {
  await resetDatabase();
  await ensureDefaultPolicy();
});

afterAll(async () => {
  await closeTestResources();
});

describe('transactional outbox recovery (I12)', () => {
  it('retains an audit request after a publish failure and dispatches it later', async () => {
    const { auditRunId, outboxId } = await ingestOnce();

    const failed = await dispatchOutboxBatch({ publisher: new FailingPublisher() });
    expect(failed).toMatchObject({ claimed: 1, published: 0, failed: 1 });

    const retained = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: outboxId } });
    expect(retained.status).toBe('PENDING');
    expect(retained.attempts).toBe(1);
    expect(retained.lastError).toMatch(/redis unavailable/);

    // The business request is still durable and the audit is still queued.
    const audit = await prisma.auditRun.findUniqueOrThrow({ where: { id: auditRunId } });
    expect(audit.executionStatus).toBe('QUEUED');

    const publisher = new RecordingPublisher();
    const retried = await dispatchOutboxBatch({
      publisher,
      now: new Date(Date.now() + 5 * 60_000),
    });
    expect(retried).toMatchObject({ claimed: 1, published: 1, failed: 0 });
    expect(publisher.published).toHaveLength(1);
    expect(publisher.published[0]?.payload.auditRunId).toBe(auditRunId);

    const dispatched = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: outboxId } });
    expect(dispatched.status).toBe('DISPATCHED');
    expect(dispatched.dispatchedAt).not.toBeNull();
  });

  it('recovers a dispatcher crash by resetting stale DISPATCHING rows', async () => {
    const { outboxId } = await ingestOnce();
    await prisma.outboxEvent.update({
      where: { id: outboxId },
      data: { status: 'DISPATCHING', lockedAt: new Date(Date.now() - 5 * 60_000), attempts: 1 },
    });

    const result = await reconcileOutboxAndRuns({ now: new Date() });
    expect(result.staleOutboxRecovered).toBeGreaterThanOrEqual(1);

    const recovered = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: outboxId } });
    expect(recovered.status).toBe('PENDING');

    const publisher = new RecordingPublisher();
    const dispatched = await dispatchOutboxBatch({ publisher, now: new Date() });
    expect(dispatched.published).toBe(1);
  });

  it('recovers a stuck RUNNING audit into RETRY_WAIT and creates a redispatch event', async () => {
    const { auditRunId } = await ingestOnce();
    await prisma.auditRun.update({
      where: { id: auditRunId },
      data: { executionStatus: 'RUNNING', lockedAt: new Date(Date.now() - 60_000), attempt: 1 },
    });

    const result = await reconcileOutboxAndRuns({ now: new Date(Date.now() + 10 * 60_000) });
    expect(result.stuckRunsRecovered).toBeGreaterThanOrEqual(1);

    const audit = await prisma.auditRun.findUniqueOrThrow({ where: { id: auditRunId } });
    expect(audit.executionStatus).toBe('RETRY_WAIT');
    expect(audit.failureCode).toBe('STALE_RUNNING');

    const redispatch = await prisma.outboxEvent.findFirst({
      where: { aggregateId: auditRunId, eventType: 'audit.run.requested', deduplicationKey: { contains: 'recovery' } },
    });
    expect(redispatch).not.toBeNull();
    expect(redispatch?.status).toBe('PENDING');
  });

  it('dead-letters a permanent payload error and never revives it automatically (DEF-01)', async () => {
    const { auditRunId } = await ingestOnce();
    const outboxId = randomUUID();
    // Outbox identity fields (including payload) are immutable, so the poison
    // event is created directly rather than mutating a valid row.
    await prisma.outboxEvent.create({
      data: {
        id: outboxId,
        aggregateType: 'AUDIT_RUN',
        aggregateId: auditRunId,
        eventType: 'audit.run.requested',
        payload: {},
        jobId: `poison-${outboxId}`,
        deduplicationKey: `poison:${outboxId}`,
      },
    });

    const result = await dispatchOutboxBatch({
      publisher: new RecordingPublisher(),
      now: new Date(Date.now() + 60_000),
    });
    expect(result.failed).toBe(1);

    const dead = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: outboxId } });
    expect(dead.status).toBe('FAILED');
    expect(dead.permanentFailure).toBe(true);
    expect(dead.lastError).toMatch(/missing auditRunId/);

    // Age the row past the reconciler window and prove it is not resurrected.
    await prisma.$executeRaw`
      UPDATE "outbox_events" SET "updated_at" = now() - interval '11 minutes' WHERE "id" = ${outboxId}::uuid
    `;
    await reconcileOutboxAndRuns({ now: new Date() });

    const stillDead = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: outboxId } });
    expect(stillDead.status).toBe('FAILED');
    expect(stillDead.permanentFailure).toBe(true);
    expect(await prisma.auditRun.count({ where: { id: auditRunId } })).toBe(1);
  });

  it('keeps transient infrastructure failures retryable even past the attempt threshold (DEF-01)', async () => {
    const { auditRunId, outboxId } = await ingestOnce();
    // Simulate an event that has already exceeded OUTBOX_MAX_ATTEMPTS.
    await prisma.outboxEvent.update({ where: { id: outboxId }, data: { attempts: 60 } });

    const failed = await dispatchOutboxBatch({ publisher: new FailingPublisher() });
    expect(failed.failed).toBe(1);

    const retained = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: outboxId } });
    expect(retained.status).toBe('PENDING');
    expect(retained.permanentFailure).toBe(false);

    // Once the infrastructure recovers, the same durable row is published.
    const publisher = new RecordingPublisher();
    const retried = await dispatchOutboxBatch({ publisher, now: new Date(Date.now() + 5 * 60_000) });
    expect(retried.published).toBe(1);
    expect(publisher.published[0]?.payload.auditRunId).toBe(auditRunId);

    const dispatched = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: outboxId } });
    expect(dispatched.status).toBe('DISPATCHED');
  });

  it('still revives a legacy FAILED row that was not classified as permanent (DEF-01)', async () => {
    const { outboxId } = await ingestOnce();
    await prisma.$executeRaw`
      UPDATE "outbox_events"
      SET "status" = 'FAILED', "permanent_failure" = false, "attempts" = 50,
          "updated_at" = now() - interval '11 minutes'
      WHERE "id" = ${outboxId}::uuid
    `;

    await reconcileOutboxAndRuns({ now: new Date() });

    const revived = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: outboxId } });
    expect(revived.status).toBe('PENDING');
    expect(revived.attempts).toBe(0);
  });
});
