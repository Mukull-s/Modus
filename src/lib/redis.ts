import IORedis from 'ioredis';
import { getEnv } from '../config/env';

let shared: IORedis | undefined;

/** General-purpose Redis connection (health checks, worker heartbeat). */
export function getRedis(): IORedis {
  if (!shared) {
    const env = getEnv();
    shared = new IORedis(env.REDIS_URL, {
      lazyConnect: true,
      enableReadyCheck: false,
      maxRetriesPerRequest: 1,
      retryStrategy: (attempt) => Math.min(attempt * 250, 5_000),
    });
    shared.on('error', () => {
      // Connection errors are surfaced through health checks and dispatcher logs.
      // Avoid an unhandled error event; do not log payloads here.
    });
  }
  return shared;
}

/** Dedicated connection for BullMQ. BullMQ requires maxRetriesPerRequest=null. */
export function createQueueConnection(): IORedis {
  const env = getEnv();
  const connection = new IORedis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    retryStrategy: (attempt) => Math.min(attempt * 250, 5_000),
  });
  connection.on('error', () => {
    // Intentionally ignored: BullMQ reconnect logs are produced by the queue itself.
  });
  return connection;
}

export async function pingRedis(timeoutMs = 1_000): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  const started = Date.now();
  const redis = getRedis();
  try {
    await Promise.race([
      redis.ping(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('redis ping timeout')), timeoutMs)),
    ]);
    return { ok: true, latencyMs: Date.now() - started };
  } catch (error) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      error: error instanceof Error ? error.name : 'RedisError',
    };
  }
}

export async function closeRedis(): Promise<void> {
  if (shared) {
    const connection = shared;
    shared = undefined;
    if (connection.status !== 'end') {
      connection.disconnect();
    }
  }
}

export interface WorkerHeartbeatStatus {
  ok: boolean;
  status: 'operational' | 'unavailable';
  lastSeenAt: string | null;
}

export function workerHeartbeatKey(): string {
  return `${getEnv().REDIS_QUEUE_PREFIX}:worker:heartbeat`;
}

export async function writeWorkerHeartbeat(ttlSeconds = 15): Promise<void> {
  const redis = getRedis();
  const payload = JSON.stringify({ aliveAt: new Date().toISOString() });
  await redis.set(workerHeartbeatKey(), payload, 'EX', ttlSeconds);
}

export async function clearWorkerHeartbeat(): Promise<void> {
  const redis = getRedis();
  await redis.del(workerHeartbeatKey());
}

export async function readWorkerHeartbeat(timeoutMs = 1_000): Promise<WorkerHeartbeatStatus> {
  const redis = getRedis();
  try {
    const raw = await Promise.race([
      redis.get(workerHeartbeatKey()),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('redis heartbeat timeout')), timeoutMs)),
    ]);
    if (!raw) {
      return { ok: false, status: 'unavailable', lastSeenAt: null };
    }
    const parsed = JSON.parse(raw) as { aliveAt?: unknown };
    return {
      ok: true,
      status: 'operational',
      lastSeenAt: typeof parsed.aliveAt === 'string' ? parsed.aliveAt : null,
    };
  } catch {
    return { ok: false, status: 'unavailable', lastSeenAt: null };
  }
}
