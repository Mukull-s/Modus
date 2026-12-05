import { logger } from '../lib/logger';
import { prisma } from '../lib/prisma';
import { ensureDefaultPolicy } from '../services/policies.service';

async function main(): Promise<void> {
  const version = await ensureDefaultPolicy();
  logger.info(
    {
      policyId: version.policyId,
      policyVersionId: version.id,
      version: version.version,
      status: version.status,
      checks: version.checks.length,
      contentHash: version.contentHash,
    },
    'default policy is published',
  );
  console.log(
    `Seed complete: policy version ${version.version} (${version.id}) with ${version.checks.length} checks is ${version.status}.`,
  );
}

main()
  .catch((error) => {
    logger.error({ err: error }, 'seed failed');
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
