import {
  AuditExecutionStatus,
  CallStatus,
  Prisma,
} from '@prisma/client';
import { conflict, notFound } from '../lib/errors';
import type { TxClient } from '../lib/prisma';

const CALL_TRANSITIONS: Record<CallStatus, readonly CallStatus[]> = {
  RECEIVED: ['VALIDATED', 'REJECTED'],
  VALIDATED: ['PERSISTED', 'REJECTED'],
  PERSISTED: [],
  REJECTED: [],
};

const EXECUTION_TRANSITIONS: Record<AuditExecutionStatus, readonly AuditExecutionStatus[]> = {
  QUEUED: ['RUNNING', 'FAILED', 'CANCELLED'],
  RUNNING: ['COMPLETED', 'PARTIAL', 'FAILED', 'RETRY_WAIT', 'CANCELLED'],
  RETRY_WAIT: ['RUNNING', 'FAILED', 'CANCELLED'],
  COMPLETED: [],
  PARTIAL: [],
  FAILED: [],
  CANCELLED: [],
};

export const TERMINAL_EXECUTION_STATUSES: readonly AuditExecutionStatus[] = [
  'COMPLETED',
  'PARTIAL',
  'FAILED',
  'CANCELLED',
];

export function isTerminalExecutionStatus(status: AuditExecutionStatus): boolean {
  return TERMINAL_EXECUTION_STATUSES.includes(status);
}

export function assertCallTransition(from: CallStatus, to: CallStatus): void {
  if (!CALL_TRANSITIONS[from].includes(to)) {
    throw conflict(
      'ILLEGAL_STATE_TRANSITION',
      `Illegal call state transition: ${from} -> ${to}`,
      { from, to },
    );
  }
}

export function assertExecutionTransition(from: AuditExecutionStatus, to: AuditExecutionStatus): void {
  if (!EXECUTION_TRANSITIONS[from].includes(to)) {
    throw conflict(
      'ILLEGAL_STATE_TRANSITION',
      `Illegal audit execution transition: ${from} -> ${to}`,
      { from, to },
    );
  }
}

export interface AuditEventInput {
  callId?: string;
  auditRunId?: string;
  aggregateType: 'CALL' | 'AUDIT_RUN' | 'REVIEW';
  aggregateId: string;
  eventType: string;
  fromState?: string;
  toState?: string;
  actor?: string;
  payload?: Prisma.InputJsonValue;
}

export async function createAuditEvent(tx: TxClient, input: AuditEventInput): Promise<void> {
  await tx.auditEvent.create({
    data: {
      callId: input.callId,
      auditRunId: input.auditRunId,
      aggregateType: input.aggregateType,
      aggregateId: input.aggregateId,
      eventType: input.eventType,
      fromState: input.fromState,
      toState: input.toState,
      actor: input.actor ?? 'system',
      payload: input.payload ?? {},
    },
  });
}

type CallScalarUpdate = Omit<Prisma.CallUncheckedUpdateInput, 'id' | 'status' | 'createdAt'>;

export interface CallTransitionOptions {
  eventType: string;
  actor?: string;
  payload?: Prisma.InputJsonValue;
  update?: CallScalarUpdate;
}

/**
 * Locks the call row, validates the transition, updates it, and appends an audit
 * event in the caller's transaction. I11 and I13 are enforced here rather than
 * in route handlers.
 */
export async function transitionCall(
  tx: TxClient,
  callId: string,
  to: CallStatus,
  options: CallTransitionOptions,
): Promise<{ from: CallStatus; to: CallStatus }> {
  const rows = await tx.$queryRaw<Array<{ status: CallStatus }>>`
    SELECT status FROM "calls" WHERE id = ${callId}::uuid FOR UPDATE
  `;
  const current = rows[0];
  if (!current) throw notFound(`Call ${callId} not found`);

  assertCallTransition(current.status, to);

  await tx.call.update({
    where: { id: callId },
    data: { ...(options.update ?? {}), status: to },
  });
  await createAuditEvent(tx, {
    callId,
    aggregateType: 'CALL',
    aggregateId: callId,
    eventType: options.eventType,
    fromState: current.status,
    toState: to,
    actor: options.actor ?? 'system',
    payload: options.payload,
  });
  return { from: current.status, to };
}

type AuditRunScalarUpdate = Omit<Prisma.AuditRunUncheckedUpdateInput, 'id' | 'createdAt'>;

export interface AuditRunTransitionOptions {
  eventType: string;
  actor?: string;
  payload?: Prisma.InputJsonValue;
  update?: AuditRunScalarUpdate;
}

/**
 * Locks the audit run row, validates the transition, updates execution state and
 * appends an audit event in the same transaction. The row lock prevents two
 * workers from finalizing the same run concurrently.
 */
export async function transitionAuditRun(
  tx: TxClient,
  auditRunId: string,
  to: AuditExecutionStatus,
  options: AuditRunTransitionOptions,
): Promise<{ from: AuditExecutionStatus; to: AuditExecutionStatus; callId: string }> {
  const rows = await tx.$queryRaw<Array<{ execution_status: AuditExecutionStatus; call_id: string }>>`
    SELECT execution_status, call_id FROM "audit_runs" WHERE id = ${auditRunId}::uuid FOR UPDATE
  `;
  const current = rows[0];
  if (!current) throw notFound(`Audit run ${auditRunId} not found`);

  assertExecutionTransition(current.execution_status, to);

  const now = new Date();
  const update: AuditRunScalarUpdate = {
    ...(options.update ?? {}),
    executionStatus: to,
  };
  if (isTerminalExecutionStatus(to) && update.completedAt === undefined) {
    update.completedAt = now;
  }

  await tx.auditRun.update({
    where: { id: auditRunId },
    data: update,
  });
  await createAuditEvent(tx, {
    callId: current.call_id,
    auditRunId,
    aggregateType: 'AUDIT_RUN',
    aggregateId: auditRunId,
    eventType: options.eventType,
    fromState: current.execution_status,
    toState: to,
    actor: options.actor ?? 'system',
    payload: options.payload,
  });
  return { from: current.execution_status, to, callId: current.call_id };
}
