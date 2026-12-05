import fc from 'fast-check';
import {
  makeEvidence,
  normalizeCallPayload,
  parseStoredTranscript,
  redactForProvider,
  redactText,
  requestPayloadHash,
  resolveSemanticEvidence,
  storedTranscriptJson,
  transcriptHashForTurns,
  validateEvidence,
} from '../../src/domain/transcript';
import { turnsFrom } from '../helpers/fixtures';

const basePayload = {
  source: 'unit-test',
  metadata: { consented: true },
  transcript: {
    turns: [
      { speaker: 'BOT', text: 'Hello there.' },
      { speaker: 'USER', text: 'Hi, this is my number 555-123-4567.' },
    ],
  },
};

describe('transcript normalization and identity', () => {
  it('normalizes speakers, line endings, and hashes deterministically', () => {
    const normalized = normalizeCallPayload(basePayload);
    expect(normalized.transcript.turns.map((turn) => turn.speaker)).toEqual(['AGENT', 'CUSTOMER']);
    expect(normalized.transcript.turns[0]?.text).toBe('Hello there.');
    expect(normalized.transcript.hash).toBe(transcriptHashForTurns(normalized.transcript.turns));

    const normalizedCrlf = normalizeCallPayload({
      ...basePayload,
      transcript: { turns: [{ speaker: 'BOT', text: 'a\r\nb' }, { speaker: 'USER', text: 'c' }] },
    });
    expect(normalizedCrlf.transcript.turns[0]?.text).toBe('a\nb');
  });

  it('normalizes HUMAN like USER and CALLER (DEF-05)', () => {
    const normalized = normalizeCallPayload({
      source: 'unit-test',
      metadata: {},
      transcript: {
        turns: [
          { speaker: 'HUMAN', text: 'Hello.' },
          { speaker: 'CALLER', text: 'Hi.' },
          { speaker: 'USER', text: 'Thanks.' },
        ],
      },
    });
    expect(normalized.transcript.turns.map((turn) => turn.speaker)).toEqual([
      'CUSTOMER',
      'CUSTOMER',
      'CUSTOMER',
    ]);
  });

  it('uses payload identity rather than the idempotency key (I3/I4)', () => {
    const first = normalizeCallPayload(basePayload);
    const second = normalizeCallPayload(basePayload);
    expect(requestPayloadHash(first)).toBe(requestPayloadHash(second));

    const changed = normalizeCallPayload({ ...basePayload, metadata: { consented: false } });
    expect(requestPayloadHash(first)).not.toBe(requestPayloadHash(changed));
  });

  it('round-trips storage JSON and rejects non-contiguous stored turns', () => {
    const normalized = normalizeCallPayload(basePayload);
    const stored = storedTranscriptJson(normalized);
    expect(parseStoredTranscript(stored)).toEqual(normalized.transcript.turns);

    expect(() =>
      parseStoredTranscript({ turns: [{ index: 1, speaker: 'AGENT', text: 'x' }] }),
    ).toThrow(/contiguous/);
  });

  it('rejects invalid timestamps, reversed calls, and empty turns', () => {
    expect(() =>
      normalizeCallPayload({
        ...basePayload,
        callStartedAt: '2026-01-02T00:00:00.000Z',
        callEndedAt: '2026-01-01T00:00:00.000Z',
      }),
    ).toThrow(/callEndedAt/);

    expect(() =>
      normalizeCallPayload({ ...basePayload, transcript: { turns: [{ speaker: 'AGENT', text: '   ' }] } }),
    ).toThrow(/empty text/);

    expect(() =>
      normalizeCallPayload({
        ...basePayload,
        transcript: {
          turns: [
            { speaker: 'AGENT', text: 'first', startedAt: '2026-01-01T00:00:02.000Z' },
            { speaker: 'CUSTOMER', text: 'second', startedAt: '2026-01-01T00:00:01.000Z' },
          ],
        },
      }),
    ).toThrow(/non-decreasing/);
  });

  it('is property-based stable for arbitrary non-empty turns', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            speaker: fc.constantFrom('AGENT', 'CUSTOMER', 'BOT', 'USER'),
            text: fc.string({ minLength: 1, maxLength: 80 }).filter((value) => value.trim().length > 0),
          }),
          { minLength: 1, maxLength: 6 },
        ),
        (turns) => {
          const normalized = normalizeCallPayload({ metadata: {}, transcript: { turns } });
          const reparsed = parseStoredTranscript(storedTranscriptJson(normalized));
          expect(transcriptHashForTurns(reparsed)).toBe(normalized.transcript.hash);
          expect(reparsed.every((turn) => turn.text.length > 0)).toBe(true);
        },
      ),
      { numRuns: 30 },
    );
  });
});

describe('evidence validation and PII redaction', () => {
  const turns = turnsFrom([
    ['AGENT', 'This call is recorded.'],
    ['AGENT', 'You are guaranteed approval today.'],
  ]);

  it('accepts exact evidence and rejects tampering (I6)', () => {
    const evidence = makeEvidence(turns, 1, 8, 27);
    expect(evidence.excerpt).toBe('guaranteed approval');
    const valid = validateEvidence(turns, evidence);
    expect(valid.valid).toBe(true);

    expect(validateEvidence(turns, { ...evidence, excerpt: 'something else' }).valid).toBe(false);
    expect(validateEvidence(turns, { ...evidence, endOffset: 999 }).valid).toBe(false);
    expect(validateEvidence(turns, { ...evidence, contentHash: 'f'.repeat(64) }).valid).toBe(false);
  });

  it('preserves offsets while masking PII for external providers', () => {
    const text = 'Call me at 555-123-4567 or test@example.com.';
    const redacted = redactText(text, true);
    expect(redacted).toHaveLength(text.length);
    expect(redacted).not.toContain('555-123-4567');
    expect(redacted).not.toContain('test@example.com');
    expect(redactText(text, false)).toBe(text);

    const redactedTurns = redactForProvider(turns, {}, true).turns;
    expect(resolveSemanticEvidence(turns, redactedTurns, 1, 'guaranteed approval').valid).toBe(true);
  });

  it('maps a provider quote from redacted text back to the raw transcript', () => {
    const raw = turnsFrom([['AGENT', 'My number is 555-123-4567, call anytime.']]);
    const redacted = redactForProvider(raw, {}, true).turns;
    const visibleQuote = redacted[0]!.text.slice(4, 15);
    const resolved = resolveSemanticEvidence(raw, redacted, 0, visibleQuote);
    expect(resolved.valid).toBe(true);
    if (resolved.valid) {
      expect(resolved.startOffset).toBe(4);
      expect(raw[0]!.text.slice(resolved.startOffset, resolved.endOffset)).toBe(resolved.excerpt);
    }

    expect(resolveSemanticEvidence(raw, redacted, 0, 'not in the transcript').valid).toBe(false);
    expect(resolveSemanticEvidence(raw, redacted, 99, 'x').valid).toBe(false);
  });

  it('property-based validates every in-bounds slice', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 2, maxLength: 100 }),
        fc.integer({ min: 0, max: 40 }),
        fc.integer({ min: 1, max: 40 }),
        (text, startBase, length) => {
          if (text.trim().length === 0) return;
          const single = turnsFrom([['AGENT', text]]);
          const start = Math.min(startBase, text.length - 1);
          const end = Math.min(text.length, start + length);
          if (start >= end) return;
          const evidence = makeEvidence(single, 0, start, end);
          expect(validateEvidence(single, evidence).valid).toBe(true);
        },
      ),
      { numRuns: 40 },
    );
  });
});
