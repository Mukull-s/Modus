import { evaluateDeterministicCheck } from '../../src/domain/deterministic';
import { validateEvidence } from '../../src/domain/transcript';
import { checkFixture, compliantTurns, turnsFrom } from '../helpers/fixtures';

describe('deterministic policy engine', () => {
  it('finds forbidden phrases with exact UTF-16 evidence spans', () => {
    const turns = turnsFrom([
      ['AGENT', 'This call is recorded.'],
      ['AGENT', 'You are guaranteed approval and it is guaranteed approval.'],
    ]);
    const check = checkFixture({
      checkKey: 'no_guarantee',
      severity: 'CRITICAL',
      rule: {
        type: 'forbidden_phrase',
        phrases: ['guaranteed approval'],
        caseSensitive: false,
        wholeWord: true,
        maxOccurrences: 0,
      },
    });

    const result = evaluateDeterministicCheck(check, { turns, metadata: {} });
    expect(result.status).toBe('FAIL');
    expect(result.findings).toHaveLength(2);
    for (const finding of result.findings) {
      const evidence = finding.evidence[0]!;
      const validated = validateEvidence(turns, evidence);
      expect(validated.valid).toBe(true);
      expect(evidence.excerpt.toLowerCase()).toBe('guaranteed approval');
    }
  });

  it('honours maxOccurrences and speaker scoping', () => {
    const turns = turnsFrom([
      ['AGENT', 'I will call you back.'],
      ['CUSTOMER', 'You will call me back?'],
    ]);
    const check = checkFixture({
      rule: {
        type: 'forbidden_phrase',
        phrases: ['call you back'],
        caseSensitive: false,
        wholeWord: false,
        speaker: 'AGENT',
        maxOccurrences: 1,
      },
    });
    expect(evaluateDeterministicCheck(check, { turns, metadata: {} }).status).toBe('PASS');
  });

  it('produces an explicit evidence-unavailable reason when a required phrase is absent (I6)', () => {
    const check = checkFixture({
      rule: {
        type: 'required_phrase',
        phrases: ['this call may be recorded'],
        caseSensitive: false,
        wholeWord: false,
        requireAll: true,
      },
    });
    const result = evaluateDeterministicCheck(check, { turns: compliantTurns, metadata: {} });
    expect(result.status).toBe('PASS');

    const missing = evaluateDeterministicCheck(check, {
      turns: turnsFrom([['AGENT', 'Hello.'], ['CUSTOMER', 'Hi.']]),
      metadata: {},
    });
    expect(missing.status).toBe('FAIL');
    expect(missing.findings[0]?.evidence).toHaveLength(0);
    expect(missing.findings[0]?.evidenceUnavailableReason).toBeTruthy();
  });

  it('evaluates forbidden patterns and metadata constraints', () => {
    const turns = turnsFrom([['AGENT', 'The card is 4111 1111 1111 1111.']]);
    const patternCheck = checkFixture({
      rule: {
        type: 'forbidden_pattern',
        pattern: '\\b\\d{4}[ -]\\d{4}[ -]\\d{4}[ -]\\d{4}\\b',
        flags: 'i',
        maxMatches: 0,
      },
    });
    expect(evaluateDeterministicCheck(patternCheck, { turns, metadata: {} }).status).toBe('FAIL');

    const metadataCheck = checkFixture({
      rule: { type: 'metadata_constraint', path: 'consent.recording', op: 'eq', value: true },
    });
    expect(
      evaluateDeterministicCheck(metadataCheck, { turns, metadata: { consent: { recording: true } } }).status,
    ).toBe('PASS');
    expect(evaluateDeterministicCheck(metadataCheck, { turns, metadata: {} }).status).toBe('FAIL');
  });

  it('evaluates transcript structure constraints', () => {
    const check = checkFixture({
      rule: {
        type: 'transcript_structure',
        minTurns: 2,
        firstSpeaker: 'AGENT',
        maxWordsPerTurn: 20,
      },
    });
    expect(evaluateDeterministicCheck(check, { turns: compliantTurns, metadata: {} }).status).toBe('PASS');

    const empty = evaluateDeterministicCheck(check, { turns: [], metadata: {} });
    expect(empty.status).toBe('FAIL');
    expect(empty.findings.length).toBeGreaterThan(0);
  });
});
