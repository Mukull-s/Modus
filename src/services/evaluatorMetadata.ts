import { getEnv } from '../config/env';
import { hashCanonical } from '../lib/crypto';

export interface EvaluatorMetadata {
  evaluatorName: string;
  evaluatorVersion: string;
  promptVersion: string;
  configHash: string;
}

export function evaluatorMetadata(policyContentHash: string): EvaluatorMetadata {
  const env = getEnv();
  const evaluatorName = env.PROVIDER_MODE === 'http' ? 'http-openai-compatible' : 'mock';
  return {
    evaluatorName,
    evaluatorVersion: env.EVALUATOR_VERSION,
    promptVersion: env.PROMPT_VERSION,
    configHash: hashCanonical({
      policyContentHash,
      evaluatorName,
      evaluatorVersion: env.EVALUATOR_VERSION,
      promptVersion: env.PROMPT_VERSION,
      piiRedactionEnabled: env.PII_REDACTION_ENABLED,
    }),
  };
}
