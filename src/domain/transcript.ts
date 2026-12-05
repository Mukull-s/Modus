import { z } from 'zod';
import { getEnv } from '../config/env';
import { canonicalStringify, sha256Hex } from '../lib/crypto';
import { badRequest } from '../lib/errors';

export interface NormalizedTurn {
  index: number;
  speaker: string;
  text: string;
  startedAt?: string;
  endedAt?: string;
}

export interface NormalizedTranscript {
  turns: NormalizedTurn[];
  canonical: string;
  hash: string;
  charCount: number;
}

export interface NormalizedCallPayload {
  source?: string;
  sourceReference?: string;
  policyKey?: string;
  metadata: Record<string, unknown>;
  callStartedAt?: string;
  callEndedAt?: string;
  transcript: NormalizedTranscript;
}

export interface EvidenceCandidate {
  turnIndex: number;
  startOffset: number;
  endOffset: number;
  excerpt: string;
  contentHash: string;
}

export interface ValidatedEvidence extends EvidenceCandidate {
  valid: true;
}

export interface InvalidEvidence {
  valid: false;
  error: string;
}

const TIMESTAMP_TOLERANCE_MS = 5 * 60 * 1000;
const MAX_CALL_DURATION_MS = 24 * 60 * 60 * 1000;
const MAX_METADATA_CANONICAL_CHARS = 20_000;

const timestampSchema = z
  .string()
  .min(1)
  .max(64)
  .refine((value) => !Number.isNaN(Date.parse(value)), 'must be an ISO-8601 timestamp')
  .transform((value) => new Date(value).toISOString());

export const rawTurnSchema = z
  .object({
    speaker: z.string().trim().min(1).max(40),
    text: z.string().min(1).max(50_000),
    startedAt: timestampSchema.optional(),
    endedAt: timestampSchema.optional(),
  })
  .strict();

export const rawTranscriptSchema = z
  .object({
    turns: z.array(rawTurnSchema).min(1).max(getEnv().MAX_TRANSCRIPT_TURNS),
  })
  .strict();

export const callPayloadSchema = z
  .object({
    source: z.string().trim().min(1).max(100).optional(),
    sourceReference: z.string().trim().min(1).max(500).optional(),
    policyKey: z
      .string()
      .trim()
      .min(3)
      .max(100)
      .regex(/^[a-z][a-z0-9._-]*$/)
      .optional(),
    metadata: z.record(z.string(), z.unknown()).default({}),
    callStartedAt: timestampSchema.optional(),
    callEndedAt: timestampSchema.optional(),
    transcript: rawTranscriptSchema,
  })
  .strict();

export const idempotencyKeySchema = z.string().trim().min(8).max(200);

export const ingestCallSchema = callPayloadSchema.extend({
  idempotencyKey: idempotencyKeySchema.optional(),
});

export type RawCallPayload = z.infer<typeof callPayloadSchema>;

function normalizeSpeaker(speaker: string): string {
  const normalized = speaker.trim().toUpperCase();
  switch (normalized) {
    case 'BOT':
    case 'ASSISTANT':
      return 'AGENT';
    case 'USER':
    case 'HUMAN':
    case 'CALLER':
      return 'CUSTOMER';
    default:
      return normalized;
  }
}

function normalizeText(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function assertJsonMetadata(metadata: Record<string, unknown>): void {
  let encoded: string;
  try {
    encoded = canonicalStringify(metadata);
  } catch {
    throw badRequest('metadata must be JSON-serializable');
  }
  if (encoded.length > MAX_METADATA_CANONICAL_CHARS) {
    throw badRequest(`metadata exceeds ${MAX_METADATA_CANONICAL_CHARS} canonical characters`);
  }
  if (jsonDepth(metadata) > 8) {
    throw badRequest('metadata nesting depth must not exceed 8');
  }
}

function jsonDepth(value: unknown, depth = 0): number {
  if (depth > 8) return depth;
  if (Array.isArray(value)) {
    return value.reduce<number>((max, item) => Math.max(max, jsonDepth(item, depth + 1)), depth);
  }
  if (value !== null && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).reduce<number>(
      (max, item) => Math.max(max, jsonDepth(item, depth + 1)),
      depth,
    );
  }
  return depth;
}

export function normalizeCallPayload(payload: RawCallPayload): NormalizedCallPayload {
  const env = getEnv();
  assertJsonMetadata(payload.metadata);

  const callStartedMs = payload.callStartedAt ? Date.parse(payload.callStartedAt) : undefined;
  const callEndedMs = payload.callEndedAt ? Date.parse(payload.callEndedAt) : undefined;

  if (callStartedMs !== undefined && callEndedMs !== undefined) {
    if (callEndedMs < callStartedMs) {
      throw badRequest('callEndedAt must be greater than or equal to callStartedAt');
    }
    if (callEndedMs - callStartedMs > MAX_CALL_DURATION_MS) {
      throw badRequest('call duration cannot exceed 24 hours');
    }
  }

  const now = Date.now();
  if (callStartedMs !== undefined && callStartedMs > now + TIMESTAMP_TOLERANCE_MS) {
    throw badRequest('callStartedAt cannot be in the future');
  }

  let previousTurnStart: number | undefined;
  let charCount = 0;

  const turns: NormalizedTurn[] = payload.transcript.turns.map((turn, index) => {
    const text = normalizeText(turn.text);
    if (text.trim().length === 0) {
      throw badRequest(`transcript turn ${index} has empty text`);
    }

    const startedMs = turn.startedAt ? Date.parse(turn.startedAt) : undefined;
    const endedMs = turn.endedAt ? Date.parse(turn.endedAt) : undefined;

    if (startedMs !== undefined && endedMs !== undefined && endedMs < startedMs) {
      throw badRequest(`transcript turn ${index} ends before it starts`);
    }
    if (startedMs !== undefined && previousTurnStart !== undefined && startedMs < previousTurnStart) {
      throw badRequest('turn startedAt timestamps must be non-decreasing');
    }
    if (startedMs !== undefined) previousTurnStart = startedMs;

    if (callStartedMs !== undefined && startedMs !== undefined && startedMs < callStartedMs - TIMESTAMP_TOLERANCE_MS) {
      throw badRequest(`transcript turn ${index} starts before callStartedAt`);
    }
    if (callEndedMs !== undefined && endedMs !== undefined && endedMs > callEndedMs + TIMESTAMP_TOLERANCE_MS) {
      throw badRequest(`transcript turn ${index} ends after callEndedAt`);
    }
    if (startedMs !== undefined && startedMs > now + TIMESTAMP_TOLERANCE_MS) {
      throw badRequest(`transcript turn ${index} starts in the future`);
    }

    const normalized: NormalizedTurn = {
      index,
      speaker: normalizeSpeaker(turn.speaker),
      text,
      ...(turn.startedAt ? { startedAt: turn.startedAt } : {}),
      ...(turn.endedAt ? { endedAt: turn.endedAt } : {}),
    };
    charCount += normalized.speaker.length + normalized.text.length + 2;
    return normalized;
  });

  if (charCount > env.MAX_TRANSCRIPT_CHARS) {
    throw badRequest(`transcript exceeds maximum size of ${env.MAX_TRANSCRIPT_CHARS} characters`);
  }

  const canonical = turns.map((turn) => `${turn.speaker}: ${turn.text}`).join('\n');
  const hash = sha256Hex(
    canonicalStringify({
      turns: turns.map((turn) => ({ speaker: turn.speaker, text: turn.text })),
    }),
  );

  return {
    ...(payload.source ? { source: payload.source } : {}),
    ...(payload.sourceReference ? { sourceReference: payload.sourceReference } : {}),
    ...(payload.policyKey ? { policyKey: payload.policyKey } : {}),
    metadata: payload.metadata,
    ...(payload.callStartedAt ? { callStartedAt: payload.callStartedAt } : {}),
    ...(payload.callEndedAt ? { callEndedAt: payload.callEndedAt } : {}),
    transcript: { turns, canonical, hash, charCount },
  };
}

/** Payload identity for idempotency comparison. Excludes the idempotency key itself. */
export function requestPayloadHash(payload: NormalizedCallPayload): string {
  return sha256Hex(
    canonicalStringify({
      source: payload.source ?? null,
      sourceReference: payload.sourceReference ?? null,
      policyKey: payload.policyKey ?? null,
      metadata: payload.metadata,
      callStartedAt: payload.callStartedAt ?? null,
      callEndedAt: payload.callEndedAt ?? null,
      turns: payload.transcript.turns.map((turn) => ({
        speaker: turn.speaker,
        text: turn.text,
        startedAt: turn.startedAt ?? null,
        endedAt: turn.endedAt ?? null,
      })),
    }),
  );
}

export function storedTranscriptJson(payload: NormalizedCallPayload): unknown {
  return {
    turns: payload.transcript.turns,
    canonicalCharCount: payload.transcript.charCount,
  };
}

const storedTurnSchema = z
  .object({
    index: z.number().int().min(0),
    speaker: z.string().min(1).max(40),
    text: z.string().min(1),
    startedAt: z.string().optional(),
    endedAt: z.string().optional(),
  })
  .strict();

const storedTranscriptSchema = z
  .object({
    turns: z.array(storedTurnSchema).min(1).max(getEnv().MAX_TRANSCRIPT_TURNS),
    canonicalCharCount: z.number().int().min(0).optional(),
  })
  .strict();

export function parseStoredTranscript(value: unknown): NormalizedTurn[] {
  const parsed = storedTranscriptSchema.parse(value);
  return parsed.turns.map((turn, position) => {
    if (turn.index !== position) {
      throw badRequest('stored transcript turn indexes are not contiguous');
    }
    return turn;
  });
}

export function transcriptHashForTurns(turns: NormalizedTurn[]): string {
  return sha256Hex(
    canonicalStringify({
      turns: turns.map((turn) => ({ speaker: turn.speaker, text: turn.text })),
    }),
  );
}

// ---------------------------------------------------------------------------
// Evidence
// ---------------------------------------------------------------------------

export function makeEvidence(turns: NormalizedTurn[], turnIndex: number, startOffset: number, endOffset: number): EvidenceCandidate {
  const turn = turns[turnIndex];
  if (!turn) {
    throw new Error(`Cannot create evidence for missing turn ${turnIndex}`);
  }
  const excerpt = turn.text.slice(startOffset, endOffset);
  return {
    turnIndex,
    startOffset,
    endOffset,
    excerpt,
    contentHash: sha256Hex(excerpt),
  };
}

/**
 * Validates a deterministic evidence candidate against the canonical stored
 * transcript. Offsets are UTF-16 code-unit offsets into the stored turn text.
 */
export function validateEvidence(
  turns: NormalizedTurn[],
  candidate: EvidenceCandidate,
): ValidatedEvidence | InvalidEvidence {
  const turn = turns[candidate.turnIndex];
  if (!turn) {
    return { valid: false, error: `turnIndex ${candidate.turnIndex} does not exist` };
  }
  if (!Number.isInteger(candidate.startOffset) || !Number.isInteger(candidate.endOffset)) {
    return { valid: false, error: 'offsets must be integers' };
  }
  if (candidate.startOffset < 0 || candidate.endOffset <= candidate.startOffset) {
    return { valid: false, error: 'offsets must satisfy 0 <= startOffset < endOffset' };
  }
  if (candidate.endOffset > turn.text.length) {
    return { valid: false, error: 'endOffset exceeds stored turn length' };
  }
  const excerpt = turn.text.slice(candidate.startOffset, candidate.endOffset);
  if (excerpt !== candidate.excerpt) {
    return { valid: false, error: 'excerpt does not match stored transcript span' };
  }
  if (sha256Hex(excerpt) !== candidate.contentHash) {
    return { valid: false, error: 'content hash does not match stored transcript span' };
  }
  return { valid: true, ...candidate };
}

/**
 * Resolves a semantic provider quote against the redacted transcript sent to
 * the provider, then maps the offsets to the raw stored transcript. Redaction
 * preserves string length, so offsets remain valid against storage.
 */
export function resolveSemanticEvidence(
  rawTurns: NormalizedTurn[],
  redactedTurns: NormalizedTurn[],
  turnIndex: number,
  quote: string,
): ValidatedEvidence | InvalidEvidence {
  const rawTurn = rawTurns[turnIndex];
  const redactedTurn = redactedTurns[turnIndex];
  if (!rawTurn || !redactedTurn) {
    return { valid: false, error: `turnIndex ${turnIndex} does not exist` };
  }
  if (quote.length === 0) {
    return { valid: false, error: 'evidence quote is empty' };
  }
  const startOffset = redactedTurn.text.indexOf(quote);
  if (startOffset < 0) {
    return { valid: false, error: 'evidence quote was not found in the redacted transcript sent to the provider' };
  }
  const endOffset = startOffset + quote.length;
  const rawExcerpt = rawTurn.text.slice(startOffset, endOffset);
  if (rawExcerpt.length !== quote.length) {
    return { valid: false, error: 'evidence offsets do not map to stored transcript' };
  }
  return {
    valid: true,
    turnIndex,
    startOffset,
    endOffset,
    excerpt: rawExcerpt,
    contentHash: sha256Hex(rawExcerpt),
  };
}

// ---------------------------------------------------------------------------
// PII redaction for external providers
// ---------------------------------------------------------------------------

interface Range {
  start: number;
  end: number;
}

const PII_PATTERNS: RegExp[] = [
  // Card-like digit groups first so a card is not partially masked as a phone.
  /\b(?:\d{13,19}|\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{4})\b/g,
  /\b\d{3}-\d{2}-\d{4}\b/g,
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
  /(?:\+?\d[\d\s().-]{7,}\d)/g,
];

function maskPreservingOffsets(text: string): string {
  const ranges: Range[] = [];
  for (const pattern of PII_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      if (match[0].length === 0) {
        pattern.lastIndex += 1;
        continue;
      }
      ranges.push({ start: match.index, end: match.index + match[0].length });
    }
  }
  if (ranges.length === 0) return text;

  ranges.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Range[] = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ ...range });
    }
  }

  const chars = text.split('');
  for (const range of merged) {
    for (let index = range.start; index < range.end; index += 1) {
      chars[index] = '#';
    }
  }
  return chars.join('');
}

export function redactText(text: string, enabled = getEnv().PII_REDACTION_ENABLED): string {
  return enabled ? maskPreservingOffsets(text) : text;
}

export function redactTurns(turns: NormalizedTurn[], enabled = getEnv().PII_REDACTION_ENABLED): NormalizedTurn[] {
  return turns.map((turn) => ({ ...turn, text: redactText(turn.text, enabled) }));
}

export function redactForProvider(
  turns: NormalizedTurn[],
  metadata: Record<string, unknown>,
  enabled = getEnv().PII_REDACTION_ENABLED,
): { turns: NormalizedTurn[]; metadata: Record<string, unknown> } {
  return {
    turns: redactTurns(turns, enabled),
    metadata: redactMetadata(metadata, enabled),
  };
}

function redactMetadata(value: unknown, enabled: boolean): Record<string, unknown> {
  if (!enabled) return value as Record<string, unknown>;
  const redactValue = (input: unknown): unknown => {
    if (typeof input === 'string') return redactText(input, true);
    if (Array.isArray(input)) return input.map(redactValue);
    if (input !== null && typeof input === 'object') {
      const result: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(input as Record<string, unknown>)) {
        result[key] = redactValue(item);
      }
      return result;
    }
    return input;
  };
  return redactValue(value) as Record<string, unknown>;
}
