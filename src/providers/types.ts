import { z } from 'zod';
import type { Severity } from '@prisma/client';
import type { NormalizedTurn } from '../domain/transcript';

export const semanticEvidenceSchema = z
  .object({
    turnIndex: z.number().int().min(0),
    quote: z.string().min(1).max(500),
  })
  .strict();

export const semanticCheckOutputSchema = z
  .object({
    checkKey: z.string().min(1).max(64),
    status: z.enum(['PASS', 'FAIL', 'AMBIGUOUS']),
    confidence: z.number().min(0).max(1),
    reasoning: z.string().min(1).max(2_000),
    evidence: z.array(semanticEvidenceSchema).max(20).default([]),
  })
  .strict();

export const semanticOutputSchema = z
  .object({
    provider: z.string().min(1).max(100),
    model: z.string().min(1).max(120),
    checks: z.array(semanticCheckOutputSchema).min(1).max(200),
  })
  .strict();

export type SemanticOutput = z.infer<typeof semanticOutputSchema>;
export type SemanticCheckOutput = z.infer<typeof semanticCheckOutputSchema>;

export interface SemanticCheckInput {
  checkKey: string;
  description: string;
  severity: Severity;
  instruction: string;
  /** True when a combined check's deterministic rule already passed. */
  deterministicPassed: boolean;
}

export interface SemanticEvaluationInput {
  auditRunId: string;
  callId: string;
  policyKey: string;
  policyVersion: number;
  promptVersion: string;
  checks: SemanticCheckInput[];
  /** PII-redacted turns. Offsets are preserved by the redaction implementation. */
  turns: NormalizedTurn[];
  metadata: Record<string, unknown>;
}

export interface SemanticEvaluator {
  readonly name: string;
  readonly model: string;
  readonly version: string;
  evaluate(input: SemanticEvaluationInput): Promise<SemanticOutput>;
}

export type ProviderErrorKind = 'TIMEOUT' | 'RATE_LIMIT' | 'PROVIDER_ERROR' | 'MALFORMED_OUTPUT';

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly transient: boolean;

  constructor(kind: ProviderErrorKind, message: string, transient: boolean) {
    super(message);
    this.name = 'ProviderError';
    this.kind = kind;
    this.transient = transient;
  }
}
