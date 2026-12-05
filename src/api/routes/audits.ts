import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler';
import { paginationMeta, paginationSchema, skipTake } from '../../lib/pagination';
import {
  getAuditById,
  getAuditFindings,
  getAuditMetrics,
  listAudits,
  replayAuditRun,
  type AuditListFilters,
  type FindingFilters,
} from '../../services/audits.service';

export const auditsRouter = Router();

const idSchema = z.string().uuid();

const listAuditsQuerySchema = paginationSchema.extend({
  verdict: z.enum(['PASSED', 'FLAGGED', 'NEEDS_REVIEW', 'INCONCLUSIVE']).optional(),
  executionStatus: z
    .enum(['QUEUED', 'RUNNING', 'RETRY_WAIT', 'COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED'])
    .optional(),
  policyVersionId: z.string().uuid().optional(),
  search: z.string().trim().min(1).max(200).optional(),
  executedAfter: z
    .string()
    .refine((value) => !Number.isNaN(Date.parse(value)), 'executedAfter must be an ISO-8601 timestamp')
    .optional(),
  executedBefore: z
    .string()
    .refine((value) => !Number.isNaN(Date.parse(value)), 'executedBefore must be an ISO-8601 timestamp')
    .optional(),
});

const metricsQuerySchema = z.object({
  window: z.enum(['24h', '7d', '30d', 'all']).default('24h'),
});

auditsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const query = listAuditsQuerySchema.parse(req.query);
    const pagination = { page: query.page, pageSize: query.pageSize };
    const filters: AuditListFilters = {
      ...(query.verdict ? { verdict: query.verdict } : {}),
      ...(query.executionStatus ? { executionStatus: query.executionStatus } : {}),
      ...(query.policyVersionId ? { policyVersionId: query.policyVersionId } : {}),
      ...(query.search ? { search: query.search } : {}),
      ...(query.executedAfter ? { executedAfter: new Date(query.executedAfter) } : {}),
      ...(query.executedBefore ? { executedBefore: new Date(query.executedBefore) } : {}),
    };
    const { skip, take } = skipTake(pagination);
    const { items, total } = await listAudits(filters, skip, take);
    res.json({ items, pagination: paginationMeta(pagination, total) });
  }),
);

// Registered before /:id so "metrics" is never treated as a UUID parameter.
auditsRouter.get(
  '/metrics',
  asyncHandler(async (req, res) => {
    const query = metricsQuerySchema.parse(req.query);
    const metrics = await getAuditMetrics(query.window);
    res.json(metrics);
  }),
);

auditsRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const audit = await getAuditById(id);
    const summary =
      audit.executionStatus === 'COMPLETED' || audit.executionStatus === 'PARTIAL' || audit.executionStatus === 'FAILED'
        ? `${audit.verdict ?? 'NO_VERDICT'}: mandatory coverage ${audit.mandatoryChecksCovered}/${audit.mandatoryChecksTotal}.`
        : `Audit is ${audit.executionStatus}; verdict is not final.`;
    res.json({ audit, summary });
  }),
);

const findingsQuerySchema = paginationSchema.extend({
  severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional(),
  source: z.enum(['DETERMINISTIC', 'SEMANTIC']).optional(),
});

auditsRouter.get(
  '/:id/findings',
  asyncHandler(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const query = findingsQuerySchema.parse(req.query);
    const pagination = { page: query.page, pageSize: query.pageSize };
    const filters: FindingFilters = {
      ...(query.severity ? { severity: query.severity } : {}),
      ...(query.source ? { source: query.source } : {}),
    };
    const { skip, take } = skipTake(pagination);
    const { items, total } = await getAuditFindings(id, filters, skip, take);
    res.json({ items, pagination: paginationMeta(pagination, total) });
  }),
);

auditsRouter.post(
  '/:id/replay',
  asyncHandler(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const replay = await replayAuditRun(id);
    res.status(202).location(`/api/v1/audits/${replay.id}`).json({ replay });
  }),
);
