import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler';
import { paginationMeta, paginationSchema, skipTake } from '../../lib/pagination';
import { appendReviewDecision, listReviews } from '../../services/reviews.service';

export const reviewsRouter = Router();

const idSchema = z.string().uuid();

const listReviewsQuerySchema = paginationSchema.extend({
  includeReviewed: z.enum(['true', 'false']).default('false'),
  verdict: z.enum(['PASSED', 'FLAGGED', 'NEEDS_REVIEW', 'INCONCLUSIVE']).optional(),
});

reviewsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const query = listReviewsQuerySchema.parse(req.query);
    const pagination = { page: query.page, pageSize: query.pageSize };
    const { skip, take } = skipTake(pagination);
    const { items, total } = await listReviews(
      {
        includeReviewed: query.includeReviewed === 'true',
        ...(query.verdict ? { verdict: query.verdict } : {}),
      },
      skip,
      take,
    );
    res.json({ items, pagination: paginationMeta(pagination, total) });
  }),
);

const decisionSchema = z
  .object({
    reviewerId: z.string().trim().min(1).max(200),
    decision: z.enum(['CONFIRM', 'OVERRIDE_PASS', 'OVERRIDE_FLAG', 'ESCALATE']),
    rationale: z.string().trim().min(3).max(5_000),
    supersedesDecisionId: z.string().uuid().optional(),
  })
  .strict();

reviewsRouter.post(
  '/:id/decisions',
  asyncHandler(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const input = decisionSchema.parse(req.body);
    const decision = await appendReviewDecision(id, input);
    res.status(201).location(`/api/v1/audits/${id}`).json({ decision });
  }),
);
