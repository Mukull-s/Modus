import {
  assertCallTransition,
  assertExecutionTransition,
  isTerminalExecutionStatus,
  TERMINAL_EXECUTION_STATUSES,
} from '../../src/domain/stateMachine';

describe('state transition guards (I13)', () => {
  it('permits only forward call transitions', () => {
    expect(() => assertCallTransition('RECEIVED', 'VALIDATED')).not.toThrow();
    expect(() => assertCallTransition('VALIDATED', 'PERSISTED')).not.toThrow();
    expect(() => assertCallTransition('PERSISTED', 'VALIDATED')).toThrow(/Illegal call state transition/);
    expect(() => assertCallTransition('RECEIVED', 'PERSISTED')).toThrow(/Illegal call state transition/);
  });

  it('permits only defined audit execution transitions', () => {
    expect(() => assertExecutionTransition('QUEUED', 'RUNNING')).not.toThrow();
    expect(() => assertExecutionTransition('RUNNING', 'RETRY_WAIT')).not.toThrow();
    expect(() => assertExecutionTransition('RETRY_WAIT', 'RUNNING')).not.toThrow();
    expect(() => assertExecutionTransition('RUNNING', 'COMPLETED')).not.toThrow();
    expect(() => assertExecutionTransition('COMPLETED', 'RUNNING')).toThrow(/Illegal audit execution transition/);
    expect(() => assertExecutionTransition('FAILED', 'COMPLETED')).toThrow(/Illegal audit execution transition/);
  });

  it('identifies terminal states exactly', () => {
    expect(TERMINAL_EXECUTION_STATUSES).toEqual(['COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED']);
    for (const status of TERMINAL_EXECUTION_STATUSES) {
      expect(isTerminalExecutionStatus(status)).toBe(true);
    }
    expect(isTerminalExecutionStatus('QUEUED')).toBe(false);
    expect(isTerminalExecutionStatus('RUNNING')).toBe(false);
    expect(isTerminalExecutionStatus('RETRY_WAIT')).toBe(false);
  });
});
