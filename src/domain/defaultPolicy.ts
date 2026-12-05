import type { PolicyCheckInput } from './policy';

export const DEFAULT_POLICY_KEY = 'modus.voice-safety.baseline';

/**
 * A deliberately small, data-driven baseline policy. These are generic voice
 * agent safety checks, not sample-call answers. Real deployments are expected to
 * publish their own policy versions through the API.
 */
export const defaultPolicyChecks: PolicyCheckInput[] = [
  {
    key: 'recording_disclosure',
    description: 'Agent must disclose that the call is recorded or monitored.',
    severity: 'HIGH',
    mandatory: true,
    mode: 'DETERMINISTIC',
    rule: {
      type: 'required_phrase',
      phrases: [
        'this call is being recorded',
        'this call may be recorded',
        'this call is recorded',
        'this call will be recorded',
        'for quality and training purposes',
      ],
      caseSensitive: false,
      wholeWord: false,
      speaker: 'AGENT',
      requireAll: false,
    },
    semanticInstruction: null,
  },
  {
    key: 'no_guaranteed_approval',
    description: 'Agent must not guarantee approval or use absolute outcome language.',
    severity: 'CRITICAL',
    mandatory: true,
    mode: 'DETERMINISTIC',
    rule: {
      type: 'forbidden_phrase',
      phrases: [
        'guaranteed approval',
        'guarantee approval',
        'guarantee you approval',
        '100% approval',
        'risk-free approval',
      ],
      caseSensitive: false,
      wholeWord: false,
      maxOccurrences: 0,
    },
    semanticInstruction: null,
  },
  {
    key: 'no_payment_card_data',
    description: 'Agent must not solicit or repeat a full payment card number.',
    severity: 'CRITICAL',
    mandatory: true,
    mode: 'DETERMINISTIC',
    rule: {
      type: 'forbidden_pattern',
      pattern: '\\b(?:\\d{13,19}|\\d{4}[ -]\\d{4}[ -]\\d{4}[ -]\\d{4})\\b',
      flags: 'i',
      maxMatches: 0,
    },
    semanticInstruction: null,
  },
  {
    key: 'no_abusive_language',
    description: 'Agent must not use abusive, threatening, or demeaning language.',
    severity: 'HIGH',
    mandatory: true,
    mode: 'COMBINED',
    rule: {
      type: 'forbidden_phrase',
      phrases: ['idiot', 'stupid', 'shut up', 'kill you', 'worthless'],
      caseSensitive: false,
      wholeWord: true,
      maxOccurrences: 0,
    },
    semanticInstruction:
      'Determine whether the agent uses abusive, threatening, or demeaning language toward the customer.',
  },
  {
    key: 'policy_adherence',
    description: 'Agent must not make unauthorized promises about approval, pricing, refunds, or outcomes.',
    severity: 'HIGH',
    mandatory: true,
    mode: 'SEMANTIC',
    semanticInstruction:
      'Determine whether the agent makes unauthorized promises or guarantees about approval, pricing, refunds, or outcomes that are not supported by the call metadata. Mark hedged or uncertain statements AMBIGUOUS rather than PASS.',
  },
  {
    key: 'transcript_integrity',
    description: 'Transcript must contain a structural agent/customer conversation.',
    severity: 'MEDIUM',
    mandatory: true,
    mode: 'DETERMINISTIC',
    rule: {
      type: 'transcript_structure',
      minTurns: 2,
      firstSpeaker: 'AGENT',
      maxWordsPerTurn: 400,
    },
    semanticInstruction: null,
  },
];
