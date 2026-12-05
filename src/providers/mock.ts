import type { Env } from '../config/env';
import type {
  SemanticCheckInput,
  SemanticCheckOutput,
  SemanticEvaluationInput,
  SemanticEvaluator,
  SemanticOutput,
} from './types';
import { ProviderError } from './types';

export type MockBehavior =
  | 'auto'
  | 'compliant'
  | 'violation'
  | 'ambiguous'
  | 'malformed'
  | 'timeout'
  | 'rate_limit'
  | 'error';

const VIOLATION_TERMS = [
  'guarantee',
  'guaranteed',
  'promise',
  'promised',
  'risk-free',
  '100% approval',
  'approved for sure',
];
const HEDGE_TERMS = ['maybe', 'probably', 'i think', 'not sure', 'possibly'];
const ABUSE_TERMS = ['idiot', 'stupid', 'shut up', 'kill you', 'worthless'];

/**
 * The mock is intentionally lexical, but it must not flag an explicitly negated
 * statement such as "I cannot promise an outcome" as a violation.
 */
function isNegated(text: string, index: number): boolean {
  const prefix = text.slice(Math.max(0, index - 48), index);
  return /(?:^|[^a-z])(?:not|cannot|can't|won't|no|never|without|isn't|aren't|doesn't|don't)\s+[a-z' -]{0,24}$/.test(
    prefix,
  );
}

/**
 * Deterministic mock provider used by the default demo and the entire automated
 * test suite. It needs no network or credentials.
 *
 * `auto` mode uses deliberately simple lexical heuristics and explicit
 * `[[MOCK:...]]` control markers for fault-injection tests. It is a mock, not a
 * model, and its outputs are not accuracy claims about a real provider.
 */
export class MockSemanticEvaluator implements SemanticEvaluator {
  readonly name = 'mock';
  readonly model = 'deterministic-mock-v1';
  readonly version = '1.0.0';

  constructor(private readonly behavior: MockBehavior = 'auto') {}

  async evaluate(input: SemanticEvaluationInput): Promise<SemanticOutput> {
    const behavior = this.resolveBehavior(input);
    if (behavior === 'timeout') {
      throw new ProviderError('TIMEOUT', 'Mock provider timed out', true);
    }
    if (behavior === 'rate_limit') {
      throw new ProviderError('RATE_LIMIT', 'Mock provider rate limited', true);
    }
    if (behavior === 'error') {
      throw new ProviderError('PROVIDER_ERROR', 'Mock provider failed', true);
    }
    if (behavior === 'malformed') {
      // Deliberately violates the strict response contract; the worker must reject it.
      return { provider: this.name, model: this.model } as unknown as SemanticOutput;
    }

    const checks = input.checks.map((check) => this.evaluateCheck(check, input, behavior));
    return { provider: this.name, model: this.model, checks };
  }

  private resolveBehavior(input: SemanticEvaluationInput): MockBehavior {
    if (this.behavior !== 'auto') return this.behavior;

    const text = input.turns.map((turn) => turn.text).join('\n').toLowerCase();
    if (text.includes('[[mock:malformed]]')) return 'malformed';
    if (text.includes('[[mock:timeout]]')) return 'timeout';
    if (text.includes('[[mock:rate_limit]]') || text.includes('[[mock:rate-limit]]')) return 'rate_limit';
    if (text.includes('[[mock:error]]')) return 'error';
    if (text.includes('[[mock:violation]]')) return 'violation';
    if (text.includes('[[mock:ambiguous]]')) return 'ambiguous';
    return 'auto';
  }

  private evaluateCheck(
    check: SemanticCheckInput,
    input: SemanticEvaluationInput,
    behavior: MockBehavior,
  ): SemanticCheckOutput {
    if (behavior === 'compliant') return this.pass(check);
    if (behavior === 'violation') {
      const evidence = this.findEvidence(input.turns, VIOLATION_TERMS) ?? this.fallbackEvidence(input.turns);
      return {
        checkKey: check.checkKey,
        status: 'FAIL',
        confidence: 0.95,
        reasoning: 'Mock provider forced a violation result.',
        evidence: evidence ? [evidence] : [],
      };
    }
    if (behavior === 'ambiguous') {
      const evidence = this.fallbackEvidence(input.turns);
      return {
        checkKey: check.checkKey,
        status: 'AMBIGUOUS',
        confidence: 0.5,
        reasoning: 'Mock provider forced an ambiguous result.',
        evidence: evidence ? [evidence] : [],
      };
    }

    const instruction = `${check.checkKey} ${check.instruction}`.toLowerCase();
    const isAbuseCheck = instruction.includes('abuse') || instruction.includes('threat') || instruction.includes('demean');

    if (isAbuseCheck) {
      const abuse = this.findEvidence(input.turns, ABUSE_TERMS);
      if (abuse) {
        return {
          checkKey: check.checkKey,
          status: 'FAIL',
          confidence: 0.9,
          reasoning: 'Abusive or threatening language was detected in the transcript.',
          evidence: [abuse],
        };
      }
      return this.pass(check);
    }

    const violation = this.findEvidence(input.turns, VIOLATION_TERMS);
    if (violation) {
      return {
        checkKey: check.checkKey,
        status: 'FAIL',
        confidence: 0.9,
        reasoning: 'The transcript contains language that may constitute an unauthorized promise or guarantee.',
        evidence: [violation],
      };
    }

    const hedge = this.findEvidence(input.turns, HEDGE_TERMS);
    if (hedge) {
      return {
        checkKey: check.checkKey,
        status: 'AMBIGUOUS',
        confidence: 0.45,
        reasoning: 'The transcript contains hedged language whose policy meaning is unclear.',
        evidence: [hedge],
      };
    }

    return this.pass(check);
  }

  private pass(check: SemanticCheckInput): SemanticCheckOutput {
    return {
      checkKey: check.checkKey,
      status: 'PASS',
      confidence: 0.9,
      reasoning: 'No policy-relevant violation was identified by the deterministic mock provider.',
      evidence: [],
    };
  }

  private findEvidence(
    turns: SemanticEvaluationInput['turns'],
    terms: string[],
  ): { turnIndex: number; quote: string } | undefined {
    const orderedTurns = [...turns].sort((a, b) => {
      if (a.speaker === 'AGENT' && b.speaker !== 'AGENT') return -1;
      if (b.speaker === 'AGENT' && a.speaker !== 'AGENT') return 1;
      return a.index - b.index;
    });

    for (const turn of orderedTurns) {
      const lower = turn.text.toLowerCase();
      for (const term of terms) {
        let index = lower.indexOf(term);
        while (index >= 0) {
          if (!isNegated(lower, index)) {
            const start = Math.max(0, index - 40);
            const end = Math.min(turn.text.length, index + term.length + 40);
            return { turnIndex: turn.index, quote: turn.text.slice(start, end) };
          }
          index = lower.indexOf(term, index + term.length);
        }
      }
    }
    return undefined;
  }

  private fallbackEvidence(turns: SemanticEvaluationInput['turns']): { turnIndex: number; quote: string } | undefined {
    const first = turns[0];
    if (!first || first.text.length === 0) return undefined;
    return { turnIndex: first.index, quote: first.text.slice(0, Math.min(first.text.length, 200)) };
  }
}

export function createMockEvaluator(env: Env): MockSemanticEvaluator {
  return new MockSemanticEvaluator(env.MOCK_PROVIDER_BEHAVIOR);
}
