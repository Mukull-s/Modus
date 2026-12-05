import { Prisma, type ComplianceVerdict, type ReviewDecisionType } from '@prisma/client';
import { conflict, notFound } from '../lib/errors';
import { prisma } from '../lib/prisma';
import { createAuditEvent, isTerminalExecutionStatus } from '../domain/stateMachine';

export interface ReviewDecisionInput {
  reviewerId: string;
  decision: ReviewDecisionType;
  rationale: string;
  supersedesDecisionId?: string;
}

export interface ReviewListFilters {
  includeReviewed: boolean;
  verdict?: string;
}

export async function listReviews(filters: ReviewListFilters, skip: number, take: number) {
  const where: Prisma.AuditRunWhereInput = {
    executionStatus: { in: ['COMPLETED', 'PARTIAL', 'FAILED'] },
    ...(filters.verdict
      ? { verdict: filters.verdict as ComplianceVerdict }
      : { verdict: { in: ['NEEDS_REVIEW', 'INCONCLUSIVE'] } }),
    ...(filters.includeReviewed ? {} : { reviewDecisions: { none: {} } }),
  };

  const [items, total] = await Promise.all([
    prisma.auditRun.findMany({
      where,
      orderBy: { createdAt: 'asc' },
      skip,
      take,
      include: {
        call: { select: { id: true, source: true, sourceReference: true, receivedAt: true } },
        policyVersion: { include: { policy: { select: { key: true, name: true } } } },
        reviewDecisions: { orderBy: { createdAt: 'desc' }, take: 1 },
        _count: { select: { findings: true, reviewDecisions: true } },
      },
    }),
    prisma.auditRun.count({ where }),
  ]);

  return { items, total };
}

export async function appendReviewDecision(auditRunId: string, input: ReviewDecisionInput) {
  const audit = await prisma.auditRun.findUnique({
    where: { id: auditRunId },
    select: {
      id: true,
      callId: true,
      executionStatus: true,
      verdict: true,
    },
  });
  if (!audit) throw notFound(`Audit run ${auditRunId} not found`);
  if (!isTerminalExecutionStatus(audit.executionStatus)) {
    throw conflict('AUDIT_NOT_FINAL', 'A review decision can only be recorded for a finalized audit run');
  }

  if (input.supersedesDecisionId) {
    const previous = await prisma.reviewDecision.findUnique({
      where: { id: input.supersedesDecisionId },
      select: { auditRunId: true },
    });
    if (!previous || previous.auditRunId !== auditRunId) {
      throw conflict('INVALID_SUPERSESSION', 'supersedesDecisionId must reference a decision on the same audit run');
    }
  }

  try {
    return await prisma.$transaction(async (tx) => {
      const decision = await tx.reviewDecision.create({
        data: {
          auditRunId,
          reviewerId: input.reviewerId,
          decision: input.decision,
          rationale: input.rationale,
          automatedExecutionStatus: audit.executionStatus,
          automatedVerdict: audit.verdict,
          supersedesDecisionId: input.supersedesDecisionId ?? null,
        },
      });

      await createAuditEvent(tx, {
        callId: audit.callId,
        auditRunId,
        aggregateType: 'REVIEW',
        aggregateId: decision.id,
        eventType: 'review.decision.recorded',
        actor: input.reviewerId,
        payload: {
          decision: input.decision,
          automatedVerdict: audit.verdict,
          automatedExecutionStatus: audit.executionStatus,
          supersedesDecisionId: input.supersedesDecisionId ?? null,
        },
      });

      return decision;
    });
  } catch (error) {
    // The partial unique index is the concurrency arbiter: two requests can both
    // pass the existence check above, but only one may supersede a decision.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw conflict('REVIEW_SUPERSESSION_CONFLICT', 'That review decision has already been superseded');
    }
    throw error;
  }
}

export async function getReviewHistory(auditRunId: string) {
  const audit = await prisma.auditRun.findUnique({ where: { id: auditRunId }, select: { id: true } });
  if (!audit) throw notFound(`Audit run ${auditRunId} not found`);
  return prisma.reviewDecision.findMany({
    where: { auditRunId },
    orderBy: { createdAt: 'asc' },
  });
}
