import { aggregateVerdict, type AggregationInput } from '../../src/domain/verdict';

const checks = [
  { checkKey: 'a', mandatory: true, severity: 'HIGH' as const, mode: 'DETERMINISTIC' as const },
  { checkKey: 'b', mandatory: true, severity: 'HIGH' as const, mode: 'SEMANTIC' as const },
];

function input(overrides: Partial<AggregationInput> = {}): AggregationInput {
  return {
    executionStatus: 'COMPLETED',
    checks,
    results: [
      { checkKey: 'a', status: 'PASS', covered: true },
      { checkKey: 'b', status: 'PASS', covered: true },
    ],
    findings: [],
    providerFailures: 0,
    invalidEvidenceCount: 0,
    ...overrides,
  };
}

describe('verdict aggregation', () => {
  it('passes only with 100% mandatory coverage and all mandatory checks passing (I1)', () => {
    expect(aggregateVerdict(input()).verdict).toBe('PASSED');

    const incomplete = aggregateVerdict(
      input({
        results: [
          { checkKey: 'a', status: 'PASS', covered: true },
          { checkKey: 'b', status: 'ERROR', covered: false },
        ],
      }),
    );
    expect(incomplete.verdict).toBe('INCONCLUSIVE');
    expect(incomplete.coveragePercent).toBe(50);
    expect(incomplete.reasonCodes).toContain('MANDATORY_COVERAGE_INCOMPLETE');
  });

  it('never returns PASSED when a provider failed, output was malformed, or evidence was invalid (I2, I6)', () => {
    expect(aggregateVerdict(input({ providerFailures: 1 })).verdict).toBe('INCONCLUSIVE');
    expect(aggregateVerdict(input({ executionStatus: 'PARTIAL' })).verdict).toBe('INCONCLUSIVE');
    expect(aggregateVerdict(input({ invalidEvidenceCount: 1 })).verdict).toBe('INCONCLUSIVE');
    expect(
      aggregateVerdict(
        input({
          executionStatus: 'FAILED',
          results: [],
        }),
      ).verdict,
    ).toBe('INCONCLUSIVE');
  });

  it('keeps a confirmed critical deterministic finding as FLAGGED even when execution failed (I7)', () => {
    const result = aggregateVerdict(
      input({
        executionStatus: 'FAILED',
        providerFailures: 2,
        findings: [
          {
            source: 'DETERMINISTIC',
            severity: 'CRITICAL',
            status: 'CONFIRMED',
            hasValidEvidence: true,
          },
        ],
      }),
    );
    expect(result.verdict).toBe('FLAGGED');
    expect(result.reasonCodes).toContain('CRITICAL_DETERMINISTIC_FINDING');
  });

  it('requires human review for ambiguity and flags confirmed non-critical findings', () => {
    expect(
      aggregateVerdict(input({ results: [{ checkKey: 'a', status: 'PASS', covered: true }, { checkKey: 'b', status: 'AMBIGUOUS', covered: true }] }))
        .verdict,
    ).toBe('NEEDS_REVIEW');

    expect(
      aggregateVerdict(
        input({
          findings: [
            { source: 'SEMANTIC', severity: 'HIGH', status: 'CONFIRMED', hasValidEvidence: true },
          ],
        }),
      ).verdict,
    ).toBe('FLAGGED');
  });

  it('is INCONCLUSIVE when there are no mandatory checks at all', () => {
    const result = aggregateVerdict(input({ checks: [], results: [] }));
    expect(result.verdict).toBe('INCONCLUSIVE');
    expect(result.reasonCodes).toContain('NO_MANDATORY_CHECKS');
  });

  it('keeps the documented precedence: provider failure outranks a non-critical confirmed finding (DEF-11)', () => {
    // DEF-11 is documented behavior, not an approved behavior change. A HIGH
    // deterministic finding is FLAGGED on its own, but a provider failure makes
    // the audit INCONCLUSIVE because semantic coverage is incomplete.
    const flagged = aggregateVerdict(
      input({
        findings: [{ source: 'DETERMINISTIC', severity: 'HIGH', status: 'CONFIRMED', hasValidEvidence: true }],
      }),
    );
    expect(flagged.verdict).toBe('FLAGGED');

    const providerFailed = aggregateVerdict(
      input({
        providerFailures: 1,
        findings: [{ source: 'DETERMINISTIC', severity: 'HIGH', status: 'CONFIRMED', hasValidEvidence: true }],
      }),
    );
    expect(providerFailed.verdict).toBe('INCONCLUSIVE');
    expect(providerFailed.reasonCodes).toEqual(
      expect.arrayContaining(['PROVIDER_FAILURE', 'CONFIRMED_FINDING']),
    );
  });

  it('does not let optional checks dilute mandatory coverage', () => {
    const result = aggregateVerdict(
      input({
        checks: [...checks, { checkKey: 'optional', mandatory: false, severity: 'LOW', mode: 'SEMANTIC' }],
      }),
    );
    expect(result.verdict).toBe('PASSED');
    expect(result.mandatoryChecksTotal).toBe(2);
    expect(result.mandatoryChecksCovered).toBe(2);
  });
});
