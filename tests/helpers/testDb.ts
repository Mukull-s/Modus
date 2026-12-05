import { prisma } from '../../src/lib/prisma';
import { getRedis } from '../../src/lib/redis';

const TABLES = [
  'outbox_events',
  'audit_events',
  'review_decisions',
  'evidence',
  'findings',
  'evaluation_results',
  'provider_runs',
  'audit_runs',
  'calls',
  'policy_checks',
  'policy_versions',
  'policies',
];

/**
 * TRUNCATE bypasses the row-level append-only/immutability triggers, which is
 * why it is used only by the test harness and never by application code.
 */
export async function resetDatabase(): Promise<void> {
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${TABLES.map((table) => `"${table}"`).join(', ')} CASCADE`);
  await getRedis().flushdb();
}

export async function closeTestResources(): Promise<void> {
  await prisma.$disconnect().catch(() => undefined);
  const redis = getRedis();
  if (redis.status !== 'end') {
    await redis.quit().catch(() => undefined);
  }
}

export function uniqueKey(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
