import request from 'supertest';
import type { Express } from 'express';
import { createApp } from '../../src/api/app';
import { prisma } from '../../src/lib/prisma';
import { clearWorkerHeartbeat, writeWorkerHeartbeat } from '../../src/lib/redis';
import { ensureDefaultPolicy } from '../../src/services/policies.service';
import { processAuditRun } from '../../src/services/audits.service';
import { MockSemanticEvaluator } from '../../src/providers';
import { compliantTurns, turnsFrom } from '../helpers/fixtures';
import { closeTestResources, resetDatabase, uniqueKey } from '../helpers/testDb';

let app: Express;

function payloadFor(turns = compliantTurns, extra: Record<string, unknown> = {}) {
  return {
    source: 'integration-test',
    metadata: { consent: true },
    transcript: { turns: turns.map(({ speaker, text }) => ({ speaker, text })) },
    ...extra,
  };
}

function ingest(key: string, body = payloadFor()) {
  return request(app).post('/api/v1/calls').set('Idempotency-Key', key).send(body);
}

async function createReviewableAudit(prefix: string): Promise<string> {
  const created = await ingest(
    uniqueKey(prefix),
    payloadFor(
      turnsFrom([
        ['AGENT', 'This call is being recorded.'],
        ['CUSTOMER', 'Do you think I will be approved?'],
        ['AGENT', 'I think it will probably be fine.'],
        ['CUSTOMER', 'Okay.'],
      ]),
    ),
  ).expect(201);
  const auditId = created.body.auditRuns[0].id as string;
  await processAuditRun(auditId, { evaluator: new MockSemanticEvaluator('ambiguous') });
  return auditId;
}

beforeAll(() => {
  app = createApp();
});

beforeEach(async () => {
  await resetDatabase();
  await ensureDefaultPolicy();
});

afterAll(async () => {
  await closeTestResources();
});

describe('health endpoints', () => {
  it('reports liveness and dependency readiness', async () => {
    const live = await request(app).get('/api/v1/health/live').expect(200);
    expect(live.body.status).toBe('ok');

    const ready = await request(app).get('/api/v1/health/ready').expect(200);
    expect(ready.body.status).toBe('ready');
    expect(ready.body.checks.database.ok).toBe(true);
    expect(ready.body.checks.redis.ok).toBe(true);
  });
});

describe('POST /api/v1/calls', () => {
  it('ingests once, persists a pinned audit run, and writes an outbox event in the same transaction (I11, I12)', async () => {
    const key = uniqueKey('ingest');
    const response = await ingest(key).expect(201);
    expect(response.body.idempotentReplay).toBe(false);
    expect(response.body.call.idempotencyKey).toBe(key);
    expect(response.body.call.status).toBe('PERSISTED');
    expect(response.body.auditRuns).toHaveLength(1);
    expect(response.body.auditRuns[0].executionStatus).toBe('QUEUED');
    expect(response.body.policyVersion.status).toBe('PUBLISHED');

    const outbox = await prisma.outboxEvent.findMany({ where: { aggregateId: response.body.auditRuns[0].id } });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.status).toBe('PENDING');

    const events = await prisma.auditEvent.findMany({ where: { callId: response.body.call.id }, orderBy: { createdAt: 'asc' } });
    expect(events.map((event) => event.eventType)).toEqual([
      'call.received',
      'call.validated',
      'audit.run.created',
      'call.persisted',
    ]);
  });

  it('returns the original resource for a repeat of the same idempotency key and payload (I3)', async () => {
    const key = uniqueKey('repeat');
    const first = await ingest(key).expect(201);
    const second = await ingest(key).expect(200);

    expect(second.body.idempotentReplay).toBe(true);
    expect(second.body.call.id).toBe(first.body.call.id);
    expect(second.body.auditRuns).toHaveLength(1);
    expect(await prisma.call.count()).toBe(1);
    expect(await prisma.auditRun.count()).toBe(1);
    expect(await prisma.outboxEvent.count()).toBe(1);
  });

  it('rejects reuse of an idempotency key with a different payload (I4)', async () => {
    const key = uniqueKey('conflict');
    await ingest(key).expect(201);
    const response = await ingest(
      key,
      payloadFor(turnsFrom([['AGENT', 'Different transcript.'], ['CUSTOMER', 'Different.']])),
    ).expect(409);
    expect(response.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(await prisma.call.count()).toBe(1);
  });

  it('validates the request body and requires an idempotency key', async () => {
    const invalid = await request(app).post('/api/v1/calls').set('Idempotency-Key', uniqueKey('bad')).send({});
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('VALIDATION_ERROR');

    const missingKey = await request(app).post('/api/v1/calls').send(payloadFor());
    expect(missingKey.status).toBe(400);
    expect(missingKey.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('read and audit endpoints', () => {
  it('lists and filters calls', async () => {
    const key = uniqueKey('list');
    await ingest(key).expect(201);

    const list = await request(app).get('/api/v1/calls?sourceReference=' + encodeURIComponent('missing')).expect(200);
    expect(list.body.items).toHaveLength(0);

    const all = await request(app).get('/api/v1/calls?page=1&pageSize=10').expect(200);
    expect(all.body.pagination.total).toBe(1);
    expect(all.body.items[0].idempotencyKey).toBeUndefined();
    expect(all.body.items[0].auditRuns).toHaveLength(1);
  });

  it('exposes audit status, summary, findings, and valid evidence after processing', async () => {
    const key = uniqueKey('audit');
    const created = await ingest(
      key,
      payloadFor(turnsFrom([
        ['AGENT', 'This call is being recorded.'],
        ['CUSTOMER', 'Will I be approved?'],
        ['AGENT', 'You are guaranteed approval today.'],
        ['CUSTOMER', 'Great.'],
      ])),
    ).expect(201);

    const auditId = created.body.auditRuns[0].id as string;
    const processed = await processAuditRun(auditId, { evaluator: new MockSemanticEvaluator('compliant') });
    expect(processed.status).toBe('completed');
    expect(processed.verdict).toBe('FLAGGED');

    const audit = await request(app).get(`/api/v1/audits/${auditId}`).expect(200);
    expect(audit.body.audit.verdict).toBe('FLAGGED');
    expect(audit.body.audit.mandatoryChecksCovered).toBe(audit.body.audit.mandatoryChecksTotal);
    expect(audit.body.summary).toMatch(/FLAGGED/);
    // DEF-02: the API exposes the same reason codes recorded at finalization.
    expect(Array.isArray(audit.body.audit.reasonCodes)).toBe(true);
    expect(audit.body.audit.reasonCodes).toContain('CRITICAL_DETERMINISTIC_FINDING');

    const findings = await request(app).get(`/api/v1/audits/${auditId}/findings`).expect(200);
    expect(findings.body.items.length).toBeGreaterThan(0);
    const critical = findings.body.items.find((finding: { severity: string }) => finding.severity === 'CRITICAL');
    expect(critical).toBeDefined();
    expect(critical.evidence.length).toBeGreaterThan(0);

    const call = await request(app).get(`/api/v1/calls/${created.body.call.id}`).expect(200);
    const turn = call.body.call.transcript.turns[critical.evidence[0].turnIndex];
    expect(turn.text.slice(critical.evidence[0].startOffset, critical.evidence[0].endOffset)).toBe(
      critical.evidence[0].excerpt,
    );
  });

  it('returns 404 for unknown resources', async () => {
    const call = await request(app).get('/api/v1/calls/00000000-0000-4000-8000-000000000000').expect(404);
    expect(call.body.error.code).toBe('NOT_FOUND');
    // DEF-07: manual and middleware 404s share the same envelope.
    expect(call.body.error.requestId).toBeTruthy();
    expect(call.body.error.requestId).toBe(call.headers['x-request-id']);
    const audit = await request(app).get('/api/v1/audits/00000000-0000-4000-8000-000000000000').expect(404);
    expect(audit.body.error.code).toBe('NOT_FOUND');
    expect(audit.body.error.requestId).toBeTruthy();
  });
});

describe('review workflow (I10)', () => {
  it('records a separate decision without erasing the automated verdict', async () => {
    const key = uniqueKey('review');
    const created = await ingest(
      key,
      payloadFor(turnsFrom([
        ['AGENT', 'This call is being recorded.'],
        ['CUSTOMER', 'Do you think I will be approved?'],
        ['AGENT', 'I think it will probably be fine.'],
        ['CUSTOMER', 'Okay.'],
      ])),
    ).expect(201);

    const auditId = created.body.auditRuns[0].id as string;
    const processed = await processAuditRun(auditId, { evaluator: new MockSemanticEvaluator('ambiguous') });
    expect(processed.verdict).toBe('NEEDS_REVIEW');

    const reviews = await request(app).get('/api/v1/reviews').expect(200);
    expect(reviews.body.items.some((item: { id: string }) => item.id === auditId)).toBe(true);

    const decision = await request(app)
      .post(`/api/v1/reviews/${auditId}/decisions`)
      .send({ reviewerId: 'reviewer-1', decision: 'OVERRIDE_PASS', rationale: 'Manual review found no customer harm.' })
      .expect(201);
    expect(decision.body.decision.automatedVerdict).toBe('NEEDS_REVIEW');

    const after = await request(app).get(`/api/v1/audits/${auditId}`).expect(200);
    expect(after.body.audit.verdict).toBe('NEEDS_REVIEW');
    expect(after.body.audit.reviewDecisions).toHaveLength(1);
  });

  it('permits only one supersession per decision, including under concurrency (DEF-12)', async () => {
    const auditId = await createReviewableAudit('review-supersede');
    const first = await request(app)
      .post(`/api/v1/reviews/${auditId}/decisions`)
      .send({ reviewerId: 'reviewer-1', decision: 'CONFIRM', rationale: 'Confirmed after manual review.' })
      .expect(201);
    const supersededId = first.body.decision.id as string;

    const decisionBody = (reviewerId: string) => ({
      reviewerId,
      decision: 'OVERRIDE_PASS',
      rationale: 'Independent second review found no harm.',
      supersedesDecisionId: supersededId,
    });

    const outcomes = await Promise.all([
      request(app).post(`/api/v1/reviews/${auditId}/decisions`).send(decisionBody('reviewer-2')),
      request(app).post(`/api/v1/reviews/${auditId}/decisions`).send(decisionBody('reviewer-3')),
    ]);
    expect(outcomes.map((outcome) => outcome.status).sort()).toEqual([201, 409]);
    const rejected = outcomes.find((outcome) => outcome.status === 409);
    expect(rejected?.body.error.code).toBe('REVIEW_SUPERSESSION_CONFLICT');

    // A later sequential attempt against the same decision is also rejected.
    const later = await request(app)
      .post(`/api/v1/reviews/${auditId}/decisions`)
      .send(decisionBody('reviewer-4'))
      .expect(409);
    expect(later.body.error.code).toBe('REVIEW_SUPERSESSION_CONFLICT');

    expect(await prisma.reviewDecision.count({ where: { supersedesDecisionId: supersededId } })).toBe(1);
  });

  it('rejects review decisions on non-final runs and invalid supersession targets', async () => {
    const open = await ingest(uniqueKey('review-open')).expect(201);
    const openAuditId = open.body.auditRuns[0].id as string;
    const notFinal = await request(app)
      .post(`/api/v1/reviews/${openAuditId}/decisions`)
      .send({ reviewerId: 'reviewer-1', decision: 'CONFIRM', rationale: 'Too early.' })
      .expect(409);
    expect(notFinal.body.error.code).toBe('AUDIT_NOT_FINAL');

    const finalized = await createReviewableAudit('review-invalid-target');
    const invalid = await request(app)
      .post(`/api/v1/reviews/${finalized}/decisions`)
      .send({
        reviewerId: 'reviewer-1',
        decision: 'CONFIRM',
        rationale: 'Supersede a decision that does not exist.',
        supersedesDecisionId: '00000000-0000-4000-8000-000000000000',
      })
      .expect(409);
    expect(invalid.body.error.code).toBe('INVALID_SUPERSESSION');
  });
});

describe('policy lifecycle (I8, I9)', () => {
  it('creates a draft, publishes it, and rejects mutation or duplicate publication', async () => {
    const draftResponse = await request(app)
      .post('/api/v1/policies')
      .send({
        key: 'integration.custom',
        name: 'Integration custom policy',
        checks: [
          {
            key: 'no_test_phrase',
            description: 'Agent must not say the test phrase.',
            severity: 'HIGH',
            mandatory: true,
            mode: 'DETERMINISTIC',
            rule: {
              type: 'forbidden_phrase',
              phrases: ['test phrase'],
              caseSensitive: false,
              wholeWord: true,
              maxOccurrences: 0,
            },
          },
        ],
      })
      .expect(201);

    const policyId = draftResponse.body.policy.id as string;
    const versionId = draftResponse.body.policy.versions[0].id as string;

    const published = await request(app).post(`/api/v1/policies/${policyId}/publish`).send({}).expect(200);
    expect(published.body.version.status).toBe('PUBLISHED');

    await request(app).post(`/api/v1/policies/${policyId}/publish`).send({}).expect(409);

    await expect(
      prisma.policyVersion.update({
        where: { id: versionId },
        data: { contentHash: 'f'.repeat(64) },
      }),
    ).rejects.toThrow(/immutable/);
  });
});

describe('replay (I9)', () => {
  it('creates a new audit run and leaves the completed original untouched', async () => {
    const key = uniqueKey('replay');
    const created = await ingest(key, payloadFor(turnsFrom([
      ['AGENT', 'This call is recorded. You are guaranteed approval.'],
      ['CUSTOMER', 'Okay.'],
    ]))).expect(201);

    const originalId = created.body.auditRuns[0].id as string;
    await processAuditRun(originalId, { evaluator: new MockSemanticEvaluator('compliant') });
    const original = await prisma.auditRun.findUniqueOrThrow({ where: { id: originalId } });

    const replayResponse = await request(app).post(`/api/v1/audits/${originalId}/replay`).expect(202);
    expect(replayResponse.body.replay.id).not.toBe(originalId);
    expect(replayResponse.body.replay.replayOfRunId).toBe(originalId);
    expect(replayResponse.body.replay.executionStatus).toBe('QUEUED');

    const originalAfter = await prisma.auditRun.findUniqueOrThrow({ where: { id: originalId } });
    expect(originalAfter.verdict).toBe(original.verdict);
    expect(originalAfter.executionStatus).toBe(original.executionStatus);
  });
});

describe('GET /api/v1/audits, /api/v1/audits/metrics, and worker health', () => {
  it('handles empty datasets accurately on audits list and metrics', async () => {
    const emptyList = await request(app).get('/api/v1/audits').expect(200);
    expect(emptyList.body.items).toEqual([]);
    expect(emptyList.body.pagination).toEqual({ page: 1, pageSize: 20, total: 0, totalPages: 0 });

    const emptyMetrics = await request(app).get('/api/v1/audits/metrics?window=24h').expect(200);
    expect(emptyMetrics.body.calls.total).toBe(0);
    expect(emptyMetrics.body.audits.total).toBe(0);
    expect(emptyMetrics.body.verdicts).toEqual({
      PASSED: 0,
      FLAGGED: 0,
      NEEDS_REVIEW: 0,
      INCONCLUSIVE: 0,
      finalizedTotal: 0,
    });
    expect(emptyMetrics.body.compliance.ratePercent).toBeNull();
    expect(emptyMetrics.body.throughput.buckets.length).toBeGreaterThanOrEqual(24);
  });

  it('filters, searches, and deterministically paginates GET /api/v1/audits', async () => {
    const passCall = await ingest(uniqueKey('aud-pass'), payloadFor(compliantTurns, { sourceReference: 'ref-alpha' })).expect(201);
    const flagCall = await ingest(
      uniqueKey('aud-flag'),
      payloadFor(
        turnsFrom([
          ['AGENT', 'This call is recorded.'],
          ['CUSTOMER', 'Will I be approved?'],
          ['AGENT', 'You are guaranteed approval today.'],
          ['CUSTOMER', 'Ok.'],
        ]),
        { sourceReference: 'ref-beta' },
      ),
    ).expect(201);
    const queuedCall = await ingest(uniqueKey('aud-queue'), payloadFor(compliantTurns, { sourceReference: 'ref-gamma' })).expect(201);

    const passAuditId = passCall.body.auditRuns[0].id as string;
    const flagAuditId = flagCall.body.auditRuns[0].id as string;
    const queuedAuditId = queuedCall.body.auditRuns[0].id as string;

    await processAuditRun(passAuditId, { evaluator: new MockSemanticEvaluator('compliant') });
    await processAuditRun(flagAuditId, { evaluator: new MockSemanticEvaluator('compliant') });

    const page1 = await request(app).get('/api/v1/audits?page=1&pageSize=2').expect(200);
    const page2 = await request(app).get('/api/v1/audits?page=2&pageSize=2').expect(200);
    expect(page1.body.pagination.total).toBe(3);
    expect(page1.body.items).toHaveLength(2);
    expect(page2.body.items).toHaveLength(1);
    expect(page1.body.items.map((x: { id: string }) => x.id)).not.toContain(page2.body.items[0].id);

    const flaggedOnly = await request(app).get('/api/v1/audits?verdict=FLAGGED').expect(200);
    expect(flaggedOnly.body.items).toHaveLength(1);
    expect(flaggedOnly.body.items[0].id).toBe(flagAuditId);

    const queuedOnly = await request(app).get('/api/v1/audits?executionStatus=QUEUED').expect(200);
    expect(queuedOnly.body.items).toHaveLength(1);
    expect(queuedOnly.body.items[0].id).toBe(queuedAuditId);

    const bySearch = await request(app).get('/api/v1/audits?search=ref-alpha').expect(200);
    expect(bySearch.body.items).toHaveLength(1);
    expect(bySearch.body.items[0].id).toBe(passAuditId);

    const byPolicy = await request(app)
      .get(`/api/v1/audits?policyVersionId=${passCall.body.policyVersion.id}`)
      .expect(200);
    expect(byPolicy.body.pagination.total).toBe(3);

    const futureStart = new Date(Date.now() + 60_000).toISOString();
    const emptyWindow = await request(app)
      .get(`/api/v1/audits?executedAfter=${encodeURIComponent(futureStart)}`)
      .expect(200);
    expect(emptyWindow.body.items).toEqual([]);
  });

  it('computes verdict metrics and transparent compliance denominator accurately', async () => {
    const c1 = await ingest(uniqueKey('m-pass')).expect(201);
    const c2 = await ingest(
      uniqueKey('m-flag'),
      payloadFor(
        turnsFrom([
          ['AGENT', 'This call is recorded.'],
          ['AGENT', 'You are guaranteed approval.'],
        ]),
      ),
    ).expect(201);
    const c3 = await ingest(uniqueKey('m-review')).expect(201);
    const c4 = await ingest(uniqueKey('m-inc')).expect(201);

    await processAuditRun(c1.body.auditRuns[0].id, { evaluator: new MockSemanticEvaluator('compliant') });
    await processAuditRun(c2.body.auditRuns[0].id, { evaluator: new MockSemanticEvaluator('compliant') });
    await processAuditRun(c3.body.auditRuns[0].id, { evaluator: new MockSemanticEvaluator('ambiguous') });
    await processAuditRun(c4.body.auditRuns[0].id, { evaluator: new MockSemanticEvaluator('timeout'), maxAttempts: 1 });

    const metrics = await request(app).get('/api/v1/audits/metrics?window=24h').expect(200);
    expect(metrics.body.calls.total).toBe(4);
    expect(metrics.body.audits.completed).toBe(3);
    expect(metrics.body.audits.partial).toBe(1);
    expect(metrics.body.verdicts).toEqual({
      PASSED: 1,
      FLAGGED: 1,
      NEEDS_REVIEW: 1,
      INCONCLUSIVE: 1,
      finalizedTotal: 4,
    });
    // PASSED (1) / finalizedTotal (4) = 25.0%, never counting NEEDS_REVIEW or INCONCLUSIVE as PASSED.
    expect(metrics.body.compliance.ratePercent).toBe(25);
    expect(metrics.body.compliance.decisiveRatePercent).toBe(50);

    await request(app).get('/api/v1/audits/metrics?window=invalid').expect(400);

    // Date boundary: backdate a fresh queued call + audit run by 3 days (non-terminal rows allow timestamp setup),
    // then verify 24h excludes it while 7d includes it.
    const oldCall = await ingest(uniqueKey('m-old')).expect(201);
    const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1_000);
    await prisma.$executeRaw`UPDATE "calls" SET received_at = ${threeDaysAgo} WHERE id = ${oldCall.body.call.id}::uuid`;
    await prisma.$executeRaw`UPDATE "audit_runs" SET created_at = ${threeDaysAgo} WHERE id = ${oldCall.body.auditRuns[0].id}::uuid`;

    const m24 = await request(app).get('/api/v1/audits/metrics?window=24h').expect(200);
    const m7d = await request(app).get('/api/v1/audits/metrics?window=7d').expect(200);
    expect(m24.body.calls.total).toBe(4);
    expect(m24.body.audits.total).toBe(4);
    expect(m7d.body.calls.total).toBe(5);
    expect(m7d.body.audits.total).toBe(5);
  });

  it('reports active vs expired worker heartbeat and auditQueue counts on /api/v1/health', async () => {
    await clearWorkerHeartbeat();
    const withoutWorker = await request(app).get('/api/v1/health').expect(200);
    expect(withoutWorker.body.checks.worker.ok).toBe(false);
    expect(withoutWorker.body.checks.worker.status).toBe('unavailable');
    expect(withoutWorker.body.auditQueue).toBeDefined();

    await writeWorkerHeartbeat(15);
    const withWorker = await request(app).get('/api/v1/health').expect(200);
    expect(withWorker.body.checks.worker.ok).toBe(true);
    expect(withWorker.body.checks.worker.status).toBe('operational');
    expect(withWorker.body.checks.worker.lastSeenAt).toBeTruthy();

    await clearWorkerHeartbeat();
    const expired = await request(app).get('/api/v1/health').expect(200);
    expect(expired.body.checks.worker.ok).toBe(false);
    expect(expired.body.checks.worker.status).toBe('unavailable');
  });
});
