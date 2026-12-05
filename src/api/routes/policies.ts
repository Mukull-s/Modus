import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler';
import { paginationMeta, paginationSchema, skipTake } from '../../lib/pagination';
import { publishPolicyInputSchema } from '../../domain/policy';
import {
  createDraftPolicy,
  getPolicyById,
  listPolicies,
  publishPolicyVersion,
} from '../../services/policies.service';

export const policiesRouter = Router();

const idSchema = z.string().uuid();

policiesRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const pagination = paginationSchema.parse(req.query);
    const { skip, take } = skipTake(pagination);
    const { items, total } = await listPolicies({ skip, take });
    res.json({ items, pagination: paginationMeta(pagination, total) });
  }),
);

policiesRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const policy = await getPolicyById(id);
    res.json({ policy });
  }),
);

policiesRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const input = req.body;
    const policy = await createDraftPolicy(input);
    res.status(201).location(`/api/v1/policies/${policy.id}`).json({ policy });
  }),
);

policiesRouter.post(
  '/:id/publish',
  asyncHandler(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const body = publishPolicyInputSchema.parse(req.body ?? {});
    const versionId = typeof req.query.versionId === 'string' ? idSchema.parse(req.query.versionId) : undefined;
    const version = await publishPolicyVersion(id, versionId, body.effectiveAt);
    res.json({ version });
  }),
);
