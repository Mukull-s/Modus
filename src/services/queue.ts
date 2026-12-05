import { Queue, type JobsOptions } from 'bullmq';
import { getEnv } from '../config/env';
import { createQueueConnection } from '../lib/redis';

export const AUDIT_QUEUE_NAME = 'audit';
export const AUDIT_DEAD_LETTER_QUEUE_NAME = 'audit-dead-letter';

export interface AuditJobData {
  auditRunId: string;
  callId: string;
  policyVersionId: string;
  attempt?: number;
}

export interface OutboxJobInput {
  jobId: string;
  eventType: string;
  payload: AuditJobData & Record<string, unknown>;
}

export interface OutboxJobPublisher {
  publish(input: OutboxJobInput): Promise<void>;
}

export function createAuditQueue(): Queue<AuditJobData> {
  const env = getEnv();
  return new Queue<AuditJobData>(AUDIT_QUEUE_NAME, {
    connection: createQueueConnection(),
    prefix: env.REDIS_QUEUE_PREFIX,
    defaultJobOptions: auditJobOptions(),
  });
}

export function createDeadLetterQueue(): Queue {
  const env = getEnv();
  return new Queue(AUDIT_DEAD_LETTER_QUEUE_NAME, {
    connection: createQueueConnection(),
    prefix: env.REDIS_QUEUE_PREFIX,
  });
}

export function auditJobOptions(): JobsOptions {
  const env = getEnv();
  return {
    attempts: env.AUDIT_JOB_ATTEMPTS,
    backoff: { type: 'exponential', delay: env.AUDIT_JOB_BACKOFF_MS },
    removeOnComplete: { count: 1_000, age: 24 * 60 * 60 },
    removeOnFail: false,
  };
}

export class BullOutboxPublisher implements OutboxJobPublisher {
  constructor(private readonly queue: Queue<AuditJobData>) {}

  async publish(input: OutboxJobInput): Promise<void> {
    await this.queue.add('audit.run', input.payload, {
      ...auditJobOptions(),
      jobId: input.jobId,
    });
  }
}

export async function closeQueues(queues: Array<Queue | undefined>): Promise<void> {
  for (const queue of queues) {
    if (queue) {
      try {
        await queue.close();
      } catch {
        // Closing is best-effort during shutdown.
      }
    }
  }
}
