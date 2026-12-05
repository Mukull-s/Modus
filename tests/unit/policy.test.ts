import {
  parsePersistedChecks,
  policyCheckInputSchema,
  policyDraftInputSchema,
  policyVersionContentHash,
  validatePattern,
} from '../../src/domain/policy';

const deterministicCheck = {
  key: 'no_guarantee',
  description: 'Agent must not guarantee an outcome.',
  severity: 'CRITICAL' as const,
  mandatory: true,
  mode: 'DETERMINISTIC' as const,
  rule: {
    type: 'forbidden_phrase' as const,
    phrases: ['guaranteed'],
    caseSensitive: false,
    wholeWord: true,
    maxOccurrences: 0,
  },
};

describe('policy schemas and hashing', () => {
  it('accepts valid DETERMINISTIC, SEMANTIC, and COMBINED checks', () => {
    expect(policyCheckInputSchema.parse(deterministicCheck).key).toBe('no_guarantee');
    expect(
      policyCheckInputSchema.parse({
        key: 'semantic_check',
        description: 'Agent must not make unauthorized promises.',
        severity: 'HIGH',
        mandatory: true,
        mode: 'SEMANTIC',
        semanticInstruction: 'Determine whether the agent made an unauthorized promise.',
      }).mode,
    ).toBe('SEMANTIC');
    expect(
      policyCheckInputSchema.parse({
        ...deterministicCheck,
        key: 'combined_check',
        mode: 'COMBINED',
        semanticInstruction: 'Determine whether the agent guaranteed an outcome.',
      }).mode,
    ).toBe('COMBINED');
  });

  it('rejects inconsistent mode/rule/instruction combinations', () => {
    expect(() =>
      policyCheckInputSchema.parse({ ...deterministicCheck, semanticInstruction: 'extra instruction' }),
    ).toThrow();

    expect(() =>
      policyCheckInputSchema.parse({
        ...deterministicCheck,
        mode: 'SEMANTIC',
        rule: null,
      }),
    ).toThrow();

    expect(() =>
      policyCheckInputSchema.parse({
        ...deterministicCheck,
        mode: 'COMBINED',
        semanticInstruction: null,
      }),
    ).toThrow();
  });

  it('rejects unsafe regular expressions before they reach transcript evaluation', () => {
    expect(() => validatePattern('(a+)+$', 'i')).toThrow(/safe/);
    expect(() => validatePattern('([a-z]+)*', 'i')).toThrow(/safe/);
    expect(() => validatePattern('\\bfoo\\b', 'i')).not.toThrow();
  });

  it('requires at least one mandatory check and unique keys', () => {
    const base = {
      key: 'unit.policy',
      name: 'Unit policy',
      checks: [{ ...deterministicCheck, mandatory: false }],
    };
    expect(() => policyDraftInputSchema.parse(base)).toThrow(/mandatory/);
    expect(() =>
      policyDraftInputSchema.parse({
        ...base,
        checks: [deterministicCheck, deterministicCheck],
      }),
    ).toThrow(/duplicate/);
  });

  it('hashes policy content independently of check order inputs but not of changes', () => {
    const definition = {
      checkKey: deterministicCheck.key,
      description: deterministicCheck.description,
      severity: deterministicCheck.severity,
      mandatory: true,
      mode: deterministicCheck.mode,
      rule: deterministicCheck.rule,
      semanticInstruction: null,
      sortOrder: 0,
    };
    const hashA = policyVersionContentHash('unit.policy', 1, [deterministicCheck]);
    const hashB = policyVersionContentHash('unit.policy', 1, [definition]);
    expect(hashA).toBe(hashB);

    const changed = policyVersionContentHash('unit.policy', 1, [
      { ...deterministicCheck, severity: 'HIGH' },
    ]);
    expect(changed).not.toBe(hashA);
  });

  it('parses persisted rows back into a stable definition', () => {
    const definitions = parsePersistedChecks([
      {
        checkKey: 'no_guarantee',
        description: deterministicCheck.description,
        severity: 'CRITICAL',
        mandatory: true,
        mode: 'DETERMINISTIC',
        rule: deterministicCheck.rule,
        semanticInstruction: null,
        sortOrder: 3,
      },
    ]);
    expect(definitions[0]).toMatchObject({
      checkKey: 'no_guarantee',
      severity: 'CRITICAL',
      mode: 'DETERMINISTIC',
      sortOrder: 3,
    });
    expect(definitions[0]?.rule?.type).toBe('forbidden_phrase');
  });
});
