import { prisma } from '../../src/lib/prisma';
import { ingestCall } from '../../src/services/calls.service';
import { ensureDefaultPolicy } from '../../src/services/policies.service';
import { dispatchOutboxBatch, type OutboxJobPublisher } from '../../src/services/outbox.service';
import { compliantTurns } from '../helpers/fixtures';
import { closeTestResources, resetDatabase, uniqueKey } from '../helpers/testDb';

class RecordingPublisher implements OutboxJobPublisher {
  count = 0;
  async publish(): Promise<void> {
    this.count += 1;
  }
}

const rawPayload = {
  source: 'concurrency-test',
  metadata: {},
  transcript: { turns: compliantTurns.map(({ speaker, text }) => ({ speaker, text })) },
};

beforeEach(async () => {
  await resetDatabase();
  await ensureDefaultPolicy();
});

afterAll(async () => {
  await closeTestResources();
});

describe('concurrency safety (I3, I5)', () => {
  it('creates exactly one call, one initial audit run, and one outbox event for duplicate concurrent ingestion', async () => {
    const key = uniqueKey('concurrent-ingest');
    const results = await Promise.all([
      ingestCall(rawPayload, key),
      ingestCall(rawPayload, key),
      ingestCall(rawPayload, key),
    ]);

    expect(results.length).toBe(3);
    expect(await prisma.call.count({ where: { idempotencyKey: key } })).toBe(1);
    expect(await prisma.auditRun.count({ where: { call: { idempotencyKey: key } } })).toBe(1);
    expect(await prisma.outboxEvent.count({ where: { aggregateType: 'AUDIT_RUN' } })).toBe(1);
    expect(results.filter((result) => result.idempotentReplay)).toHaveLength(2);
    // DEF-08: every replay branch, including the inside-transaction race
    // branch, must return the pinned policy version like the normal path.
    for (const result of results) {
      expect(result.policyVersion?.status).toBe('PUBLISHED');
    }
  });

  it('rejects a concurrent replay with a different payload instead of returning an inconsistent result (DEF-08)', async () => {
    const key = uniqueKey('concurrent-conflict');
    const differentPayload = {
      ...rawPayload,
      transcript: { turns: [{ speaker: 'AGENT', text: 'A different transcript.' }] },
    };

    const outcomes = await Promise.allSettled([
      ingestCall(rawPayload, key),
      ingestCall(differentPayload, key),
    ]);

    const fulfilled = outcomes.filter((outcome) => outcome.status === 'fulfilled');
    const rejected = outcomes.filter((outcome) => outcome.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const reason = (rejected[0] as PromiseRejectedResult).reason as { code?: string; statusCode?: number };
    expect(reason.statusCode).toBe(409);
    expect(reason.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(await prisma.call.count({ where: { idempotencyKey: key } })).toBe(1);
  });

  it('does not publish the same outbox event twice under concurrent dispatch', async () => {
    await ingestCall(rawPayload, uniqueKey('dispatch-once'));
    const publisher = new RecordingPublisher();

    const outcomes = await Promise.all([
      dispatchOutboxBatch({ publisher }),
      dispatchOutboxBatch({ publisher }),
    ]);

    expect(publisher.count).toBe(1);
    expect(outcomes.reduce((sum, outcome) => sum + outcome.published, 0)).toBe(1);
    expect(await prisma.outboxEvent.count({ where: { status: 'DISPATCHED' } })).toBe(1);
  });
});
