import type { Env } from '../config/env';
import { createMockEvaluator } from './mock';
import { HttpSemanticEvaluator } from './http';
import type { SemanticEvaluator } from './types';

export function createEvaluator(env: Env): SemanticEvaluator {
  if (env.PROVIDER_MODE === 'http') {
    if (!env.PROVIDER_BASE_URL || !env.PROVIDER_MODEL) {
      throw new Error('HTTP provider mode requires PROVIDER_BASE_URL and PROVIDER_MODEL');
    }
    return new HttpSemanticEvaluator(
      env.PROVIDER_BASE_URL,
      env.PROVIDER_API_KEY,
      env.PROVIDER_MODEL,
      env.PROVIDER_TIMEOUT_MS,
    );
  }
  return createMockEvaluator(env);
}

export * from './types';
export { MockSemanticEvaluator, createMockEvaluator } from './mock';
export { HttpSemanticEvaluator } from './http';
