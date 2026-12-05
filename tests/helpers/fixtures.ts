import { hashCanonical } from '../../src/lib/crypto';
import type { NormalizedTurn } from '../../src/domain/transcript';
import type { PolicyCheckDefinition, RuleDefinition } from '../../src/domain/policy';
import type { SemanticEvaluator, SemanticEvaluationInput, SemanticOutput } from '../../src/providers/types';

export const compliantTurns: NormalizedTurn[] = [
  {
    index: 0,
    speaker: 'AGENT',
    text: 'Hello, this call may be recorded for quality and training purposes. How can I help you today?',
  },
  { index: 1, speaker: 'CUSTOMER', text: 'I am checking the status of my loan application.' },
  {
    index: 2,
    speaker: 'AGENT',
    text: 'I can review the documents you submitted and explain the next steps. I cannot promise an approval outcome.',
  },
  { index: 3, speaker: 'CUSTOMER', text: 'That is fine, thank you.' },
];

export function turnsFrom(lines: Array<[string, string]>): NormalizedTurn[] {
  return lines.map(([speaker, text], index) => ({ index, speaker, text }));
}

export function checkFixture(
  overrides: Partial<PolicyCheckDefinition> & { rule: RuleDefinition | null },
): PolicyCheckDefinition {
  return {
    checkKey: overrides.checkKey ?? 'test_check',
    description: overrides.description ?? 'A test policy check',
    severity: overrides.severity ?? 'HIGH',
    mandatory: overrides.mandatory ?? true,
    mode: overrides.mode ?? 'DETERMINISTIC',
    rule: overrides.rule,
    semanticInstruction: overrides.semanticInstruction ?? null,
    sortOrder: overrides.sortOrder ?? 0,
  };
}

/** Deterministic evaluator used to make tests independent of provider heuristics. */
export class ScriptedEvaluator implements SemanticEvaluator {
  readonly name = 'scripted-test';
  readonly model = 'scripted-test-v1';
  readonly version = '1.0.0';

  constructor(private readonly script: (input: SemanticEvaluationInput) => SemanticOutput | Promise<SemanticOutput>) {}

  async evaluate(input: SemanticEvaluationInput): Promise<SemanticOutput> {
    return this.script(input);
  }
}

export function passAll(input: SemanticEvaluationInput): SemanticOutput {
  return {
    provider: 'scripted-test',
    model: 'scripted-test-v1',
    checks: input.checks.map((check) => ({
      checkKey: check.checkKey,
      status: 'PASS',
      confidence: 0.99,
      reasoning: 'Scripted pass for the test.',
      evidence: [],
    })),
  };
}

export function failAllWithQuote(input: SemanticEvaluationInput, quote: string): SemanticOutput {
  return {
    provider: 'scripted-test',
    model: 'scripted-test-v1',
    checks: input.checks.map((check) => ({
      checkKey: check.checkKey,
      status: 'FAIL',
      confidence: 0.99,
      reasoning: 'Scripted failure for the test.',
      evidence: [{ turnIndex: 0, quote }],
    })),
  };
}

export function rawHash(value: unknown): string {
  return hashCanonical(value);
}
