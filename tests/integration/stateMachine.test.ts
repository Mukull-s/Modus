import type { Prisma } from '@prisma/client';
import { prisma } from '../../src/lib/prisma';
import { ingestCall } from '../../src/services/calls.service';
import { ensureDefaultPolicy } from '../../src/services/policies.service';
import { transitionCall } from '../../src/domain/stateMachine';
import { isAppError } from '../../src/lib/errors';
import { hashCanonical } from '../../src/lib/crypto';
import { transcriptHashForTurns } from '../../src/domain/transcript';
import { compliantTurns } from '../helpers/fixtures';
import { closeTestResources, resetDatabase, uniqueKey } from '../helpers/testDb';

async function ingestCallOnly(): Promise<string> {
  const result = await ingestCall(
    {
      source: 'state-test',
      metadata: {},
      transcript: { turns: compliantTurns.map(({ speaker, text }) => ({ speaker, text })) },
    },
    uniqueKey('state'),
  );
  return result.call.id;
}

/**
 * Creates a call directly in the non-terminal RECEIVED state so transitions can
 * be exercised. Ingestion always ends at the terminal PERSISTED state, which
 * the database trigger correctly refuses to move backwards from.
 */
async function createReceivedCall(): Promise<string> {
  const call = await prisma.call.create({
    data: {
      idempotencyKey: uniqueKey('state-received'),
      requestHash: hashCanonical({ marker: uniqueKey('payload') }),
      status: 'RECEIVED',
      transcript: { turns: compliantTurns } as unknown as Prisma.InputJsonValue,
      canonicalTranscript: compliantTurns.map((turn) => `${turn.speaker}: ${turn.text}`).join('\n'),
      transcriptHash: transcriptHashForTurns(compliantTurns),
      metadata: {},
    },
  });
  return call.id;
}

beforeEach(async () => {
  await resetDatabase();
  await ensureDefaultPolicy();
});

afterAll(async () => {
  await closeTestResources();
});

describe('database-backed state machine (I11, I13)', () => {
  it('rejects an illegal call transition without writing an audit event', async () => {
    const callId = await ingestCallOnly();
    const before = await prisma.auditEvent.count({ where: { callId } });

    let caught: unknown;
    try {
      await prisma.$transaction((tx) =>
        transitionCall(tx, callId, 'VALIDATED', { eventType: 'illegal.transition' }),
      );
    } catch (error) {
      caught = error;
    }
    expect(isAppError(caught)).toBe(true);
    if (isAppError(caught)) expect(caught.code).toBe('ILLEGAL_STATE_TRANSITION');

    expect(await prisma.auditEvent.count({ where: { callId } })).toBe(before);
    const call = await prisma.call.findUniqueOrThrow({ where: { id: callId } });
    expect(call.status).toBe('PERSISTED');
  });

  it('writes the state update and audit event atomically', async () => {
    const callId = await createReceivedCall();
    const before = await prisma.auditEvent.count({ where: { callId, eventType: 'call.test_validated' } });

    await expect(
      prisma.$transaction(async (tx) => {
        await transitionCall(tx, callId, 'VALIDATED', { eventType: 'call.test_validated', actor: 'test' });
        throw new Error('force rollback');
      }),
    ).rejects.toThrow('force rollback');

    const rolledBack = await prisma.call.findUniqueOrThrow({ where: { id: callId } });
    expect(rolledBack.status).toBe('RECEIVED');
    expect(await prisma.auditEvent.count({ where: { callId, eventType: 'call.test_validated' } })).toBe(before);

    await prisma.$transaction((tx) =>
      transitionCall(tx, callId, 'VALIDATED', { eventType: 'call.test_validated', actor: 'test' }),
    );
    const updated = await prisma.call.findUniqueOrThrow({ where: { id: callId } });
    expect(updated.status).toBe('VALIDATED');
    expect(await prisma.auditEvent.count({ where: { callId, eventType: 'call.test_validated' } })).toBe(before + 1);
  });
});
