import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const integer = (fallback: number, min: number, max: number) =>
  z.coerce.number().int().min(min).max(max).default(fallback);

const booleanString = (fallback: boolean) =>
  z
    .enum(['true', 'false'])
    .default(fallback ? 'true' : 'false')
    .transform((value) => value === 'true');

// dotenv keeps blank assignments as empty strings. Treat them as unset so a
// copied .env.example with empty optional provider fields stays valid.
const optionalString = (schema: z.ZodTypeAny) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: integer(3000, 1, 65535),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    APP_VERSION: z.string().min(1).max(50).default('1.0.0'),

    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    REDIS_URL: z.string().min(1).default('redis://localhost:6379'),
    REDIS_QUEUE_PREFIX: z.string().min(1).max(50).default('modus'),
    DEFAULT_POLICY_KEY: z.string().min(1).max(100).default('modus.voice-safety.baseline'),

    MAX_TRANSCRIPT_CHARS: integer(200_000, 1_000, 5_000_000),
    MAX_TRANSCRIPT_TURNS: integer(2_000, 1, 50_000),
    MAX_REQUEST_BYTES: z.string().default('2mb'),
    PII_REDACTION_ENABLED: booleanString(true),

    WORKER_CONCURRENCY: integer(4, 1, 100),
    AUDIT_JOB_ATTEMPTS: integer(3, 1, 20),
    AUDIT_JOB_BACKOFF_MS: integer(1_000, 10, 300_000),
    AUDIT_STALE_RUNNING_MS: integer(120_000, 1_000, 3_600_000),
    OUTBOX_POLL_INTERVAL_MS: integer(1_000, 50, 300_000),
    OUTBOX_BATCH_SIZE: integer(20, 1, 500),
    OUTBOX_MAX_ATTEMPTS: integer(50, 1, 10_000),
    OUTBOX_PUBLISH_TIMEOUT_MS: integer(5_000, 100, 120_000),

    PROVIDER_MODE: z.enum(['mock', 'http']).default('mock'),
    MOCK_PROVIDER_BEHAVIOR: z
      .enum(['auto', 'compliant', 'violation', 'ambiguous', 'malformed', 'timeout', 'rate_limit', 'error'])
      .default('auto'),
    MOCK_PROVIDER_DELAY_MS: integer(0, 0, 60_000),
    PROVIDER_BASE_URL: optionalString(z.string().url()),
    PROVIDER_API_KEY: optionalString(z.string().min(1)),
    PROVIDER_MODEL: optionalString(z.string().min(1).max(120)),
    PROVIDER_TIMEOUT_MS: integer(15_000, 100, 300_000),

    EVALUATOR_VERSION: z.string().min(1).max(50).default('1.0.0'),
    PROMPT_VERSION: z.string().min(1).max(100).default('modus-semantic-prompt-v1'),
  })
  .superRefine((value, ctx) => {
    if (value.PROVIDER_MODE === 'http') {
      if (!value.PROVIDER_BASE_URL) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['PROVIDER_BASE_URL'], message: 'required when PROVIDER_MODE=http' });
      }
      if (!value.PROVIDER_MODEL) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['PROVIDER_MODEL'], message: 'required when PROVIDER_MODE=http' });
      }
    }
  });

export type Env = z.infer<typeof envSchema>;

let cached: Env | undefined;

export function getEnv(): Env {
  if (!cached) {
    const parsed = envSchema.safeParse(process.env);
    if (!parsed.success) {
      const details = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
        .join('; ');
      throw new Error(`Invalid environment configuration: ${details}`);
    }
    cached = parsed.data;
  }
  return cached;
}

/** Test helper: clear cached configuration after mutating process.env. */
export function resetEnvCache(): void {
  cached = undefined;
}
