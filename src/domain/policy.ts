import safeRegex from 'safe-regex2';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { canonicalStringify, sha256Hex } from '../lib/crypto';
import { badRequest } from '../lib/errors';

export const severitySchema = z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);
export const evaluationModeSchema = z.enum(['DETERMINISTIC', 'SEMANTIC', 'COMBINED']);

const speakerSchema = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .transform((value) => value.toUpperCase());

const phraseCommon = {
  phrases: z.array(z.string().min(1).max(300)).min(1).max(100),
  caseSensitive: z.boolean().default(false),
  wholeWord: z.boolean().default(false),
  speaker: speakerSchema.optional(),
};

export const forbiddenPhraseRuleSchema = z
  .object({
    type: z.literal('forbidden_phrase'),
    ...phraseCommon,
    /** Number of occurrences that are tolerated. Defaults to zero. */
    maxOccurrences: z.number().int().min(0).max(10_000).optional(),
  })
  .strict();

export const requiredPhraseRuleSchema = z
  .object({
    type: z.literal('required_phrase'),
    ...phraseCommon,
    requireAll: z.boolean().default(false),
  })
  .strict();

export const forbiddenPatternRuleSchema = z
  .object({
    type: z.literal('forbidden_pattern'),
    pattern: z.string().min(1).max(500),
    flags: z.enum(['', 'i', 'm', 'im']).default('i'),
    speaker: speakerSchema.optional(),
    maxMatches: z.number().int().min(0).max(10_000).optional(),
  })
  .strict();

export const metadataConstraintRuleSchema = z
  .object({
    type: z.literal('metadata_constraint'),
    path: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/, 'path must be dotted alphanumeric segments'),
    op: z.enum(['exists', 'eq', 'neq', 'in', 'lt', 'lte', 'gt', 'gte', 'contains']),
    value: z.unknown().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.op === 'exists') return;
    if (value.value === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['value'], message: 'value is required for this operator' });
      return;
    }
    if (value.op === 'in' && !Array.isArray(value.value)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['value'], message: 'value must be an array for "in"' });
    }
    if (['lt', 'lte', 'gt', 'gte'].includes(value.op) && typeof value.value !== 'number') {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['value'], message: 'value must be a number for ordering operators' });
    }
    if (value.op === 'contains' && typeof value.value !== 'string') {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['value'], message: 'value must be a string for "contains"' });
    }
  });

export const transcriptStructureRuleSchema = z
  .object({
    type: z.literal('transcript_structure'),
    minTurns: z.number().int().min(0).max(50_000).optional(),
    maxTurns: z.number().int().min(0).max(50_000).optional(),
    firstSpeaker: speakerSchema.optional(),
    minAgentTurns: z.number().int().min(0).max(50_000).optional(),
    maxWordsPerTurn: z.number().int().min(1).max(100_000).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const hasConstraint = [
      value.minTurns,
      value.maxTurns,
      value.firstSpeaker,
      value.minAgentTurns,
      value.maxWordsPerTurn,
    ].some((item) => item !== undefined);
    if (!hasConstraint) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'at least one structure constraint is required' });
    }
    if (value.minTurns !== undefined && value.maxTurns !== undefined && value.minTurns > value.maxTurns) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['maxTurns'], message: 'maxTurns must be >= minTurns' });
    }
  });

// A plain union (rather than discriminatedUnion) is required because two
// members refine their output with ZodEffects, which Zod cannot use as
// discriminated-union options. The literal `type` field still narrows correctly.
export const ruleSchema = z.union([
  forbiddenPhraseRuleSchema,
  requiredPhraseRuleSchema,
  forbiddenPatternRuleSchema,
  metadataConstraintRuleSchema,
  transcriptStructureRuleSchema,
]);

export type RuleDefinition = z.infer<typeof ruleSchema>;

export const policyCheckInputSchema = z
  .object({
    key: z
      .string()
      .min(3)
      .max(64)
      .regex(/^[a-z][a-z0-9_]*$/, 'check key must be lower_snake_case'),
    description: z.string().trim().min(3).max(500),
    severity: severitySchema,
    mandatory: z.boolean(),
    mode: evaluationModeSchema,
    rule: ruleSchema.nullable().optional(),
    semanticInstruction: z.string().trim().min(10).max(2_000).nullable().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const hasRule = value.rule !== null && value.rule !== undefined;
    const hasInstruction = typeof value.semanticInstruction === 'string' && value.semanticInstruction.length > 0;

    if (value.mode === 'DETERMINISTIC' && (!hasRule || hasInstruction)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['mode'],
        message: 'DETERMINISTIC checks require a rule and no semanticInstruction',
      });
    }
    if (value.mode === 'SEMANTIC' && (hasRule || !hasInstruction)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['mode'],
        message: 'SEMANTIC checks require a semanticInstruction and no rule',
      });
    }
    if (value.mode === 'COMBINED' && (!hasRule || !hasInstruction)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['mode'],
        message: 'COMBINED checks require both a rule and a semanticInstruction',
      });
    }

    if (value.rule?.type === 'forbidden_pattern') {
      validatePattern(value.rule.pattern, value.rule.flags, ctx);
    }
  });

export type PolicyCheckInput = z.infer<typeof policyCheckInputSchema>;

export interface PolicyCheckDefinition {
  checkKey: string;
  description: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  mandatory: boolean;
  mode: 'DETERMINISTIC' | 'SEMANTIC' | 'COMBINED';
  rule: RuleDefinition | null;
  semanticInstruction: string | null;
  sortOrder: number;
}

export const policyDraftInputSchema = z
  .object({
    key: z
      .string()
      .min(3)
      .max(100)
      .regex(/^[a-z][a-z0-9._-]*$/, 'policy key must be lower-case dot/dash/underscore notation'),
    name: z.string().trim().min(3).max(200),
    description: z.string().trim().max(2_000).optional(),
    effectiveAt: z
      .string()
      .refine((value) => !Number.isNaN(Date.parse(value)), 'must be an ISO-8601 timestamp')
      .transform((value) => new Date(value).toISOString())
      .optional(),
    checks: z.array(policyCheckInputSchema).min(1).max(200),
  })
  .strict()
  .superRefine((value, ctx) => {
    const keys = new Set<string>();
    for (const check of value.checks) {
      if (keys.has(check.key)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['checks'], message: `duplicate check key ${check.key}` });
      }
      keys.add(check.key);
    }
    if (!value.checks.some((check) => check.mandatory)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['checks'], message: 'at least one mandatory check is required' });
    }
  });

export type PolicyDraftInput = z.infer<typeof policyDraftInputSchema>;

export const publishPolicyInputSchema = z
  .object({
    effectiveAt: z
      .string()
      .refine((value) => !Number.isNaN(Date.parse(value)), 'must be an ISO-8601 timestamp')
      .transform((value) => new Date(value).toISOString())
      .optional(),
  })
  .strict()
  .default({});

export function validatePattern(pattern: string, flags: string, ctx?: z.RefinementCtx): void {
  const fullFlags = `${flags}g`;
  let safe = false;
  try {
    safe = safeRegex(pattern);
  } catch {
    safe = false;
  }

  // Reject patterns prone to catastrophic backtracking before a transcript ever reaches them.
  if (!safe) {
    if (ctx) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['rule', 'pattern'], message: 'pattern is not safe for bounded evaluation' });
      return;
    }
    throw badRequest('policy pattern is not safe for bounded evaluation');
  }

  try {
    // Compile once to surface syntax errors at policy creation/publish time.
    new RegExp(pattern, fullFlags);
  } catch {
    if (ctx) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['rule', 'pattern'], message: 'pattern is not a valid regular expression' });
      return;
    }
    throw badRequest('policy pattern is not a valid regular expression');
  }
}

export function policyVersionContentHash(
  policyKey: string,
  version: number,
  checks: PolicyCheckInput[] | PolicyCheckDefinition[],
): string {
  const serialized = checks.map((check) => {
    const definition = 'checkKey' in check ? check : toDefinition(check);
    return {
      key: definition.checkKey,
      description: definition.description,
      severity: definition.severity,
      mandatory: definition.mandatory,
      mode: definition.mode,
      rule: definition.rule,
      semanticInstruction: definition.semanticInstruction,
    };
  });
  return sha256Hex(canonicalStringify({ policyKey, version, checks: serialized }));
}

function toDefinition(check: PolicyCheckInput): PolicyCheckDefinition {
  return {
    checkKey: check.key,
    description: check.description,
    severity: check.severity,
    mandatory: check.mandatory,
    mode: check.mode,
    rule: check.rule ?? null,
    semanticInstruction: check.semanticInstruction ?? null,
    sortOrder: 0,
  };
}

export function parsePersistedChecks(
  rows: Array<{
    checkKey: string;
    description: string;
    severity: string;
    mandatory: boolean;
    mode: string;
    rule: unknown;
    semanticInstruction: string | null;
    sortOrder: number;
  }>,
): PolicyCheckDefinition[] {
  return rows.map((row) => {
    const input = policyCheckInputSchema.parse({
      key: row.checkKey,
      description: row.description,
      severity: row.severity,
      mandatory: row.mandatory,
      mode: row.mode,
      rule: row.rule,
      semanticInstruction: row.semanticInstruction,
    });
    return {
      checkKey: input.key,
      description: input.description,
      severity: input.severity,
      mandatory: input.mandatory,
      mode: input.mode,
      rule: input.rule ?? null,
      semanticInstruction: input.semanticInstruction ?? null,
      sortOrder: row.sortOrder,
    };
  });
}

export function checksToCreateInput(checks: PolicyCheckInput[]) {
  return checks.map((check, index) => ({
    checkKey: check.key,
    description: check.description,
    severity: check.severity,
    mandatory: check.mandatory,
    mode: check.mode,
    rule: (check.rule ?? undefined) as Prisma.InputJsonValue | undefined,
    semanticInstruction: check.semanticInstruction ?? undefined,
    sortOrder: index,
  }));
}
