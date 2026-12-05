import { Prisma, type Policy, type PolicyCheck, type PolicyVersion } from '@prisma/client';
import { getEnv } from '../config/env';
import { defaultPolicyChecks } from '../domain/defaultPolicy';
import {
  checksToCreateInput,
  parsePersistedChecks,
  policyDraftInputSchema,
  policyVersionContentHash,
  type PolicyCheckDefinition,
  type PolicyDraftInput,
} from '../domain/policy';
import { conflict, notFound, serviceUnavailable } from '../lib/errors';
import { prisma, type TxClient } from '../lib/prisma';

export type PolicyVersionWithChecks = PolicyVersion & { checks: PolicyCheck[]; policy?: Policy };
export type PolicyWithVersions = Policy & { versions: PolicyVersionWithChecks[] };

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

export async function createDraftPolicy(input: PolicyDraftInput): Promise<PolicyWithVersions> {
  policyDraftInputSchema.parse(input);

  try {
    return await prisma.$transaction(async (tx) => {
      const existing = await tx.policy.findUnique({ where: { key: input.key }, include: { versions: true } });
      const policy =
        existing ??
        (await tx.policy.create({
          data: {
            key: input.key,
            name: input.name,
            description: input.description ?? null,
          },
          include: { versions: true },
        }));

      const nextVersion = (policy.versions.reduce((max, version) => Math.max(max, version.version), 0) || 0) + 1;
      const contentHash = policyVersionContentHash(input.key, nextVersion, input.checks);
      const effectiveAt = input.effectiveAt ? new Date(input.effectiveAt) : new Date();

      await tx.policyVersion.create({
        data: {
          policyId: policy.id,
          version: nextVersion,
          status: 'DRAFT',
          contentHash,
          effectiveAt,
          checks: { create: checksToCreateInput(input.checks) },
        },
      });

      const created = await tx.policy.findUniqueOrThrow({
        where: { id: policy.id },
        include: {
          versions: { include: { checks: { orderBy: { sortOrder: 'asc' } } }, orderBy: { version: 'desc' } },
        },
      });
      return created;
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw conflict('POLICY_VERSION_CONFLICT', 'Another policy version was created concurrently; retry the request');
    }
    throw error;
  }
}

export async function publishPolicyVersion(
  policyId: string,
  versionId: string | undefined,
  effectiveAtInput: string | undefined,
): Promise<PolicyVersionWithChecks> {
  return prisma.$transaction(async (tx) => {
    const target = versionId
      ? await tx.policyVersion.findFirst({ where: { id: versionId, policyId } })
      : await tx.policyVersion.findFirst({
          where: { policyId, status: 'DRAFT' },
          orderBy: { version: 'desc' },
        });

    if (!target) {
      if (!versionId) {
        const alreadyPublished = await tx.policyVersion.findFirst({
          where: { policyId, status: 'PUBLISHED' },
          orderBy: { version: 'desc' },
        });
        if (alreadyPublished) {
          throw conflict(
            'POLICY_ALREADY_PUBLISHED',
            `Policy version ${alreadyPublished.version} is already ${alreadyPublished.status}`,
          );
        }
      }
      throw notFound(versionId ? `Policy version ${versionId} not found` : 'No draft policy version found');
    }

    // Lock the version while publishing so two concurrent publish requests cannot both win.
    const locked = await tx.$queryRaw<Array<{ status: string }>>`
      SELECT status FROM "policy_versions" WHERE id = ${target.id}::uuid FOR UPDATE
    `;
    const status = locked[0]?.status;
    if (!status) throw notFound(`Policy version ${target.id} not found`);
    if (status !== 'DRAFT') {
      throw conflict('POLICY_ALREADY_PUBLISHED', `Policy version ${target.version} is already ${status}`);
    }

    const checks = await tx.policyCheck.findMany({
      where: { policyVersionId: target.id },
      orderBy: { sortOrder: 'asc' },
    });
    if (checks.length === 0) throw conflict('EMPTY_POLICY', 'A policy version must contain checks');
    if (!checks.some((check) => check.mandatory)) {
      throw conflict('NO_MANDATORY_CHECKS', 'A policy version must contain at least one mandatory check');
    }

    const definitions = parsePersistedChecks(checks);
    const policy = await tx.policy.findUniqueOrThrow({ where: { id: policyId } });
    const contentHash = policyVersionContentHash(policy.key, target.version, definitions);
    const effectiveAt = effectiveAtInput ? new Date(effectiveAtInput) : target.effectiveAt;

    const updated = await tx.policyVersion.update({
      where: { id: target.id },
      data: {
        status: 'PUBLISHED',
        publishedAt: new Date(),
        effectiveAt,
        contentHash,
      },
      include: { checks: { orderBy: { sortOrder: 'asc' } }, policy: true },
    });
    return updated;
  });
}

export async function getActivePolicyVersion(
  tx: TxClient,
  policyKey: string,
  at: Date = new Date(),
): Promise<PolicyVersionWithChecks> {
  const version = await tx.policyVersion.findFirst({
    where: {
      policy: { key: policyKey },
      status: 'PUBLISHED',
      effectiveAt: { lte: at },
    },
    include: { checks: { orderBy: { sortOrder: 'asc' } }, policy: true },
    orderBy: [{ effectiveAt: 'desc' }, { version: 'desc' }],
  });
  if (!version) {
    throw serviceUnavailable(
      'NO_ACTIVE_POLICY',
      `No published policy version is active for policy key "${policyKey}"`,
    );
  }
  return version;
}

export async function listPolicies(params: { skip: number; take: number }): Promise<{ items: PolicyWithVersions[]; total: number }> {
  const [items, total] = await Promise.all([
    prisma.policy.findMany({
      include: {
        versions: {
          include: { checks: { orderBy: { sortOrder: 'asc' } } },
          orderBy: { version: 'desc' },
        },
      },
      orderBy: { createdAt: 'desc' },
      skip: params.skip,
      take: params.take,
    }),
    prisma.policy.count(),
  ]);
  return { items, total };
}

export async function getPolicyById(id: string): Promise<PolicyWithVersions> {
  const policy = await prisma.policy.findUnique({
    where: { id },
    include: {
      versions: {
        include: { checks: { orderBy: { sortOrder: 'asc' } } },
        orderBy: { version: 'desc' },
      },
    },
  });
  if (!policy) throw notFound(`Policy ${id} not found`);
  return policy;
}

export function definitionsForAudit(version: PolicyVersionWithChecks): PolicyCheckDefinition[] {
  return parsePersistedChecks(version.checks);
}

export function assertPolicyIntegrity(version: PolicyVersionWithChecks, definitions: PolicyCheckDefinition[]): void {
  const recomputed = policyVersionContentHash(version.policy?.key ?? '', version.version, definitions);
  if (recomputed !== version.contentHash) {
    throw new Error(`Policy version ${version.id} content hash mismatch`);
  }
}

/**
 * Idempotent seed used by the one-command demo. It never mutates an existing
 * published version; it only creates v1 when the policy key is absent.
 */
export async function ensureDefaultPolicy(): Promise<PolicyVersionWithChecks> {
  const env = getEnv();
  const policyKey = env.DEFAULT_POLICY_KEY;

  const existing = await prisma.policy.findUnique({
    where: { key: policyKey },
    include: {
      versions: {
        include: { checks: { orderBy: { sortOrder: 'asc' } } },
        orderBy: { version: 'desc' },
      },
    },
  });

  if (existing) {
    const published = existing.versions.find((version) => version.status === 'PUBLISHED');
    if (published) return published;

    const draft = existing.versions.find((version) => version.status === 'DRAFT');
    if (draft) return publishPolicyVersion(existing.id, draft.id, undefined);
  }

  const policy = await createDraftPolicy({
    key: policyKey,
    name: 'Voice Agent Safety Baseline',
    description: 'Generic mandatory checks for AI voice-agent calls. Publish new versions for site-specific policy.',
    checks: defaultPolicyChecks,
  });
  const draft = policy.versions.find((version) => version.status === 'DRAFT');
  if (!draft) throw conflict('DRAFT_NOT_FOUND', 'Default policy draft was not created');
  return publishPolicyVersion(policy.id, draft.id, undefined);
}
