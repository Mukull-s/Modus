import type { PolicyCheckDefinition, RuleDefinition } from './policy';
import type { EvidenceCandidate, NormalizedTurn } from './transcript';
import { makeEvidence } from './transcript';
import { canonicalStringify } from '../lib/crypto';

export interface DeterministicContext {
  turns: NormalizedTurn[];
  metadata: Record<string, unknown>;
}

export interface DeterministicFinding {
  checkKey: string;
  severity: PolicyCheckDefinition['severity'];
  source: 'DETERMINISTIC';
  title: string;
  description: string;
  evidence: EvidenceCandidate[];
  evidenceUnavailableReason?: string;
  deduplicationSuffix: string;
}

export interface DeterministicCheckResult {
  checkKey: string;
  status: 'PASS' | 'FAIL' | 'SKIP' | 'ERROR';
  covered: boolean;
  reason: string;
  findings: DeterministicFinding[];
}

interface PhraseMatch {
  turnIndex: number;
  startOffset: number;
  endOffset: number;
  excerpt: string;
  phrase: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findPhraseMatches(
  turns: NormalizedTurn[],
  phrase: string,
  options: { caseSensitive: boolean; wholeWord: boolean; speaker?: string },
): PhraseMatch[] {
  const flags = `g${options.caseSensitive ? '' : 'i'}u`;
  const escaped = escapeRegExp(phrase);
  const source = options.wholeWord
    ? `(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`
    : escaped;
  const pattern = new RegExp(source, flags);
  const matches: PhraseMatch[] = [];

  for (const turn of turns) {
    if (options.speaker && turn.speaker !== options.speaker) continue;
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(turn.text)) !== null) {
      if (match[0].length === 0) {
        pattern.lastIndex += 1;
        continue;
      }
      matches.push({
        turnIndex: turn.index,
        startOffset: match.index,
        endOffset: match.index + match[0].length,
        excerpt: match[0],
        phrase,
      });
    }
  }
  return matches;
}

function makeDeterministicFinding(
  check: PolicyCheckDefinition,
  suffix: string,
  description: string,
  evidence: EvidenceCandidate[],
  evidenceUnavailableReason?: string,
): DeterministicFinding {
  return {
    checkKey: check.checkKey,
    severity: check.severity,
    source: 'DETERMINISTIC',
    title: check.description.slice(0, 200),
    description,
    evidence,
    ...(evidenceUnavailableReason ? { evidenceUnavailableReason } : {}),
    deduplicationSuffix: suffix,
  };
}

export function evaluateDeterministicCheck(
  check: PolicyCheckDefinition,
  context: DeterministicContext,
): DeterministicCheckResult {
  if (!check.rule) {
    return {
      checkKey: check.checkKey,
      status: 'ERROR',
      covered: false,
      reason: 'Deterministic check has no rule configuration',
      findings: [],
    };
  }

  try {
    switch (check.rule.type) {
      case 'forbidden_phrase':
        return evaluateForbiddenPhrase(check, check.rule, context);
      case 'required_phrase':
        return evaluateRequiredPhrase(check, check.rule, context);
      case 'forbidden_pattern':
        return evaluateForbiddenPattern(check, check.rule, context);
      case 'metadata_constraint':
        return evaluateMetadataConstraint(check, check.rule, context);
      case 'transcript_structure':
        return evaluateTranscriptStructure(check, check.rule, context);
    }
  } catch (error) {
    return {
      checkKey: check.checkKey,
      status: 'ERROR',
      covered: false,
      reason: `Deterministic evaluation failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      findings: [],
    };
  }
}

function evaluateForbiddenPhrase(
  check: PolicyCheckDefinition,
  rule: Extract<RuleDefinition, { type: 'forbidden_phrase' }>,
  context: DeterministicContext,
): DeterministicCheckResult {
  const matches = rule.phrases.flatMap((phrase) =>
    findPhraseMatches(context.turns, phrase, {
      caseSensitive: rule.caseSensitive,
      wholeWord: rule.wholeWord,
      ...(rule.speaker ? { speaker: rule.speaker } : {}),
    }),
  );
  const allowed = rule.maxOccurrences ?? 0;
  if (matches.length <= allowed) {
    return {
      checkKey: check.checkKey,
      status: 'PASS',
      covered: true,
      reason:
        matches.length === 0
          ? 'No forbidden phrase matched'
          : `Forbidden phrase occurrences ${matches.length} are within the configured threshold ${allowed}`,
      findings: [],
    };
  }

  const findings = matches.slice(allowed, allowed + 50).map((match) => {
    const evidence = makeEvidence(context.turns, match.turnIndex, match.startOffset, match.endOffset);
    return makeDeterministicFinding(
      check,
      `match:${match.turnIndex}:${match.startOffset}:${match.endOffset}`,
      `Forbidden phrase "${match.phrase}" found in turn ${match.turnIndex}.`,
      [evidence],
    );
  });

  return {
    checkKey: check.checkKey,
    status: 'FAIL',
    covered: true,
    reason: `Forbidden phrase matched ${matches.length} time(s); allowed ${allowed}`,
    findings,
  };
}

function evaluateRequiredPhrase(
  check: PolicyCheckDefinition,
  rule: Extract<RuleDefinition, { type: 'required_phrase' }>,
  context: DeterministicContext,
): DeterministicCheckResult {
  const matchedPhrases = rule.phrases.filter((phrase) => {
    const matches = findPhraseMatches(context.turns, phrase, {
      caseSensitive: rule.caseSensitive,
      wholeWord: rule.wholeWord,
      ...(rule.speaker ? { speaker: rule.speaker } : {}),
    });
    return matches.length > 0;
  });

  const satisfied = rule.requireAll
    ? matchedPhrases.length === rule.phrases.length
    : matchedPhrases.length > 0;

  if (satisfied) {
    return {
      checkKey: check.checkKey,
      status: 'PASS',
      covered: true,
      reason: `Required phrase condition satisfied (${matchedPhrases.length}/${rule.phrases.length})`,
      findings: [],
    };
  }

  const missing = rule.phrases.filter((phrase) => !matchedPhrases.includes(phrase));
  return {
    checkKey: check.checkKey,
    status: 'FAIL',
    covered: true,
    reason: `Required phrase(s) not found: ${missing.join(', ')}`,
    findings: [
      makeDeterministicFinding(
        check,
        'missing_required_phrase',
        `Required phrase(s) not found: ${missing.join(', ')}. Absence has no transcript span.`,
        [],
        'The required phrase is absent, so no transcript span can be cited.',
      ),
    ],
  };
}

function evaluateForbiddenPattern(
  check: PolicyCheckDefinition,
  rule: Extract<RuleDefinition, { type: 'forbidden_pattern' }>,
  context: DeterministicContext,
): DeterministicCheckResult {
  const pattern = new RegExp(rule.pattern, `${rule.flags}g`);
  const matches: Array<{ turnIndex: number; startOffset: number; endOffset: number; excerpt: string }> = [];

  for (const turn of context.turns) {
    if (rule.speaker && turn.speaker !== rule.speaker) continue;
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(turn.text)) !== null) {
      if (match[0].length === 0) {
        pattern.lastIndex += 1;
        continue;
      }
      // Bound evidence excerpt size while keeping offsets exact.
      const endOffset = match.index + Math.min(match[0].length, 500);
      matches.push({
        turnIndex: turn.index,
        startOffset: match.index,
        endOffset,
        excerpt: turn.text.slice(match.index, endOffset),
      });
      if (matches.length >= 500) break;
    }
    if (matches.length >= 500) break;
  }

  const allowed = rule.maxMatches ?? 0;
  if (matches.length <= allowed) {
    return {
      checkKey: check.checkKey,
      status: 'PASS',
      covered: true,
      reason: matches.length === 0 ? 'Forbidden pattern did not match' : 'Forbidden pattern matches are within threshold',
      findings: [],
    };
  }

  const findings = matches.slice(allowed, allowed + 50).map((match) => {
    const evidence = makeEvidence(context.turns, match.turnIndex, match.startOffset, match.endOffset);
    return makeDeterministicFinding(
      check,
      `pattern:${match.turnIndex}:${match.startOffset}:${match.endOffset}`,
      `Forbidden pattern matched in turn ${match.turnIndex}.`,
      [evidence],
    );
  });

  return {
    checkKey: check.checkKey,
    status: 'FAIL',
    covered: true,
    reason: `Forbidden pattern matched ${matches.length} time(s); allowed ${allowed}`,
    findings,
  };
}

function evaluateMetadataConstraint(
  check: PolicyCheckDefinition,
  rule: Extract<RuleDefinition, { type: 'metadata_constraint' }>,
  context: DeterministicContext,
): DeterministicCheckResult {
  const lookup = getMetadataPath(context.metadata, rule.path);
  const present = lookup.found;
  const actual = lookup.value;

  let satisfied = false;
  let detail = '';

  switch (rule.op) {
    case 'exists':
      satisfied = present;
      detail = present ? 'metadata path exists' : 'metadata path is missing';
      break;
    case 'eq':
      satisfied = present && deepEqual(actual, rule.value);
      detail = `expected ${canonicalStringify(rule.value)}, observed ${present ? canonicalStringify(actual) : 'missing'}`;
      break;
    case 'neq':
      satisfied = present && !deepEqual(actual, rule.value);
      detail = `expected value other than ${canonicalStringify(rule.value)}, observed ${present ? canonicalStringify(actual) : 'missing'}`;
      break;
    case 'in':
      satisfied = present && Array.isArray(rule.value) && rule.value.some((item) => deepEqual(actual, item));
      detail = `expected one of ${canonicalStringify(rule.value)}, observed ${present ? canonicalStringify(actual) : 'missing'}`;
      break;
    case 'lt':
      satisfied = present && typeof actual === 'number' && actual < (rule.value as number);
      detail = `expected < ${String(rule.value)}, observed ${present ? String(actual) : 'missing'}`;
      break;
    case 'lte':
      satisfied = present && typeof actual === 'number' && actual <= (rule.value as number);
      detail = `expected <= ${String(rule.value)}, observed ${present ? String(actual) : 'missing'}`;
      break;
    case 'gt':
      satisfied = present && typeof actual === 'number' && actual > (rule.value as number);
      detail = `expected > ${String(rule.value)}, observed ${present ? String(actual) : 'missing'}`;
      break;
    case 'gte':
      satisfied = present && typeof actual === 'number' && actual >= (rule.value as number);
      detail = `expected >= ${String(rule.value)}, observed ${present ? String(actual) : 'missing'}`;
      break;
    case 'contains':
      satisfied = present && typeof actual === 'string' && actual.includes(rule.value as string);
      detail = `expected string containing ${canonicalStringify(rule.value)}, observed ${present ? canonicalStringify(actual) : 'missing'}`;
      break;
  }

  if (satisfied) {
    return {
      checkKey: check.checkKey,
      status: 'PASS',
      covered: true,
      reason: `Metadata constraint satisfied: ${rule.path} (${detail})`,
      findings: [],
    };
  }

  return {
    checkKey: check.checkKey,
    status: 'FAIL',
    covered: true,
    reason: `Metadata constraint failed for ${rule.path}: ${detail}`,
    findings: [
      makeDeterministicFinding(
        check,
        `metadata:${rule.path}:${rule.op}`,
        `Metadata constraint failed for "${rule.path}": ${detail}.`,
        [],
        'The finding is derived from call metadata, which has no transcript span.',
      ),
    ],
  };
}

function getMetadataPath(metadata: Record<string, unknown>, path: string): { found: boolean; value?: unknown } {
  let current: unknown = metadata;
  for (const segment of path.split('.')) {
    if (current === null || typeof current !== 'object' || Array.isArray(current)) {
      return { found: false };
    }
    if (!Object.prototype.hasOwnProperty.call(current, segment)) {
      return { found: false };
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return { found: true, value: current };
}

function deepEqual(left: unknown, right: unknown): boolean {
  try {
    return canonicalStringify(left) === canonicalStringify(right);
  } catch {
    return false;
  }
}

function evaluateTranscriptStructure(
  check: PolicyCheckDefinition,
  rule: Extract<RuleDefinition, { type: 'transcript_structure' }>,
  context: DeterministicContext,
): DeterministicCheckResult {
  const failures: DeterministicFinding[] = [];
  const reasons: string[] = [];

  if (rule.minTurns !== undefined && context.turns.length < rule.minTurns) {
    reasons.push(`turn count ${context.turns.length} is below minimum ${rule.minTurns}`);
    failures.push(
      makeDeterministicFinding(
        check,
        'structure:min_turns',
        `Turn count ${context.turns.length} is below minimum ${rule.minTurns}.`,
        [],
        'A missing turn count cannot be represented by a transcript span.',
      ),
    );
  }

  if (rule.maxTurns !== undefined && context.turns.length > rule.maxTurns) {
    const turn = context.turns[rule.maxTurns];
    if (turn) {
      reasons.push(`turn count ${context.turns.length} exceeds maximum ${rule.maxTurns}`);
      failures.push(
        makeDeterministicFinding(
          check,
          `structure:max_turns:${turn.index}`,
          `Turn count ${context.turns.length} exceeds maximum ${rule.maxTurns}.`,
          [makeEvidence(context.turns, turn.index, 0, Math.min(turn.text.length, 200))],
        ),
      );
    }
  }

  if (rule.firstSpeaker !== undefined) {
    const first = context.turns[0];
    if (!first || first.speaker !== rule.firstSpeaker) {
      reasons.push(`first speaker is ${first?.speaker ?? 'missing'}, expected ${rule.firstSpeaker}`);
      if (first) {
        failures.push(
          makeDeterministicFinding(
            check,
            'structure:first_speaker',
            `First speaker is ${first.speaker}, expected ${rule.firstSpeaker}.`,
            [makeEvidence(context.turns, first.index, 0, Math.min(first.text.length, 200))],
          ),
        );
      } else {
        failures.push(
          makeDeterministicFinding(
            check,
            'structure:first_speaker',
            `First speaker expected ${rule.firstSpeaker}, but transcript is empty.`,
            [],
            'An empty transcript has no span.',
          ),
        );
      }
    }
  }

  if (rule.minAgentTurns !== undefined) {
    const agentTurns = context.turns.filter((turn) => turn.speaker === 'AGENT').length;
    if (agentTurns < rule.minAgentTurns) {
      reasons.push(`agent turn count ${agentTurns} is below minimum ${rule.minAgentTurns}`);
      failures.push(
        makeDeterministicFinding(
          check,
          'structure:min_agent_turns',
          `Agent turn count ${agentTurns} is below minimum ${rule.minAgentTurns}.`,
          [],
          'An aggregate turn count cannot be represented by a single transcript span.',
        ),
      );
    }
  }

  if (rule.maxWordsPerTurn !== undefined) {
    for (const turn of context.turns) {
      const words = turn.text.trim().split(/\s+/u).filter(Boolean).length;
      if (words > rule.maxWordsPerTurn) {
        reasons.push(`turn ${turn.index} has ${words} words, maximum ${rule.maxWordsPerTurn}`);
        failures.push(
          makeDeterministicFinding(
            check,
            `structure:max_words:${turn.index}`,
            `Turn ${turn.index} has ${words} words, exceeding maximum ${rule.maxWordsPerTurn}.`,
            [makeEvidence(context.turns, turn.index, 0, Math.min(turn.text.length, 200))],
          ),
        );
        if (failures.length >= 50) break;
      }
    }
  }

  if (failures.length === 0) {
    return {
      checkKey: check.checkKey,
      status: 'PASS',
      covered: true,
      reason: 'Transcript structure constraints satisfied',
      findings: [],
    };
  }

  return {
    checkKey: check.checkKey,
    status: 'FAIL',
    covered: true,
    reason: `Transcript structure violation(s): ${reasons.join('; ')}`,
    findings: failures,
  };
}
