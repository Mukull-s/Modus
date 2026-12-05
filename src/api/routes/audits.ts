import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler';
import { paginationMeta, paginationSchema, skipTake } from '../../lib/pagination';
import {
  getAuditById,
  getAuditFindings,
  replayAuditRun,
  type FindingFilters,
} from '../../services/audits.service';

export const auditsRouter = Router();

const idSchema = z.string().uuid();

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
