import { Router } from 'express';
import { asyncHandler } from '../../lib/asyncHandler';
import { prisma } from '../../lib/prisma';
import { pingRedis, readWorkerHeartbeat } from '../../lib/redis';
import { getEnv } from '../../config/env';
import { countOutboxByStatus } from '../../services/outbox.service';
import { countAuditRunsByStatus } from '../../services/audits.service';

export const healthRouter = Router();

async function databaseStatus(): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  const started = Date.now();
  try {
    await Promise.race([
      prisma.$queryRaw`SELECT 1`,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('database timeout')), 2_000)),
    ]);
    return { ok: true, latencyMs: Date.now() - started };
  } catch (error) {
    return { ok: false, latencyMs: Date.now() - started, error: error instanceof Error ? error.name : 'DatabaseError' };
  }
}

healthRouter.get('/live', (_req, res) => {
  res.json({ status: 'ok', uptimeSeconds: Math.round(process.uptime()), version: getEnv().APP_VERSION });
});

healthRouter.get(
  '/ready',
  asyncHandler(async (_req, res) => {
    const [database, redis] = await Promise.all([databaseStatus(), pingRedis()]);
    const ready = database.ok && redis.ok;
    res.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'not_ready',
      checks: { database, redis },
    });
  }),
);

healthRouter.get(
  '/',
  asyncHandler(async (_req, res) => {
    const [database, redis, worker, outbox, auditQueue] = await Promise.all([
      databaseStatus(),
      pingRedis(),
      readWorkerHeartbeat(),
      countOutboxByStatus().catch(() => undefined),
      countAuditRunsByStatus().catch(() => undefined),
    ]);
    const ready = database.ok && redis.ok;
    res.status(ready ? 200 : 503).json({
      status: ready ? 'ok' : 'degraded',
      version: getEnv().APP_VERSION,
      uptimeSeconds: Math.round(process.uptime()),
      checks: { database, redis, worker },
      outbox: outbox ?? null,
      auditQueue: auditQueue ?? null,
    });
  }),
);
