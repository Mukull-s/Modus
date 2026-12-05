import { Worker, type Job } from 'bullmq';
import { getEnv } from './config/env';
import { logger } from './lib/logger';
import { prisma } from './lib/prisma';
import { clearWorkerHeartbeat, closeRedis, createQueueConnection, writeWorkerHeartbeat } from './lib/redis';
import { processAuditRun } from './services/audits.service';
import { reconcileOutboxAndRuns, dispatchOutboxBatch } from './services/outbox.service';
import {
  AUDIT_QUEUE_NAME,
  BullOutboxPublisher,
  createAuditQueue,
  type AuditJobData,
} from './services/queue';

async function main(): Promise<void> {
  const env = getEnv();
  const workerLogger = logger.child({ component: 'audit-worker' });

  const queue = createAuditQueue();
  const publisher = new BullOutboxPublisher(queue);

  const worker = new Worker<AuditJobData>(
    AUDIT_QUEUE_NAME,
    async (job: Job<AuditJobData>) => {
      const result = await processAuditRun(job.data.auditRunId, { logger: workerLogger });
      workerLogger.info(
        { jobId: job.id, auditRunId: job.data.auditRunId, result },
        'audit job processed',
      );
      return result;
    },
    {
      connection: createQueueConnection(),
      prefix: env.REDIS_QUEUE_PREFIX,
      concurrency: env.WORKER_CONCURRENCY,
    },
  );

  worker.on('failed', (job, error) => {
    workerLogger.warn(
      {
        jobId: job?.id,
        auditRunId: job?.data.auditRunId,
        attemptsMade: job?.attemptsMade,
        err: error,
      },
      'audit job attempt failed',
    );
  });
  worker.on('error', (error) => {
    workerLogger.error({ err: error }, 'audit worker error');
  });

  let stopped = false;
  let dispatching = false;

  const dispatchTick = async (): Promise<void> => {
    if (stopped || dispatching) return;
    dispatching = true;
    try {
      const result = await dispatchOutboxBatch({ publisher, logger: workerLogger });
      if (result.claimed > 0) {
        workerLogger.info(result, 'outbox dispatch batch completed');
      }
    } catch (error) {
      workerLogger.warn({ err: error }, 'outbox dispatch batch failed; will retry');
    } finally {
      dispatching = false;
      if (!stopped) setTimeout(() => void dispatchTick(), env.OUTBOX_POLL_INTERVAL_MS);
    }
  };

  let reconciling = false;
  const reconcileTick = async (): Promise<void> => {
    if (stopped || reconciling) return;
    reconciling = true;
    try {
      await reconcileOutboxAndRuns({ logger: workerLogger });
    } catch (error) {
      workerLogger.warn({ err: error }, 'outbox reconciliation failed; will retry');
    } finally {
      reconciling = false;
      if (!stopped) setTimeout(() => void reconcileTick(), Math.max(5_000, env.OUTBOX_POLL_INTERVAL_MS * 5));
    }
  };

  void dispatchTick();
  void reconcileTick();

  const heartbeatTick = async (): Promise<void> => {
    if (stopped) return;
    try {
      await writeWorkerHeartbeat(15);
    } catch (error) {
      workerLogger.warn({ err: error }, 'failed to publish worker heartbeat');
    } finally {
      if (!stopped) setTimeout(() => void heartbeatTick(), 5_000);
    }
  };
  void heartbeatTick();

  workerLogger.info(
    {
      queue: AUDIT_QUEUE_NAME,
      concurrency: env.WORKER_CONCURRENCY,
      providerMode: env.PROVIDER_MODE,
      outboxPollIntervalMs: env.OUTBOX_POLL_INTERVAL_MS,
    },
    'Modus worker started',
  );

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    stopped = true;
    workerLogger.info({ signal }, 'shutting down worker');

    const forceExit = setTimeout(() => {
      workerLogger.error('graceful shutdown timed out; forcing exit');
      process.exit(1);
    }, 20_000);
    forceExit.unref();

    await worker.close().catch(() => undefined);
    await queue.close().catch(() => undefined);
    await clearWorkerHeartbeat().catch(() => undefined);
    await prisma.$disconnect().catch(() => undefined);
    await closeRedis().catch(() => undefined);
    clearTimeout(forceExit);
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((error) => {
  logger.fatal({ err: error }, 'Worker failed to start');
  process.exit(1);
});
