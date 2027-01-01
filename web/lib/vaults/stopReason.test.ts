import { describe, expect, it } from 'vitest';

import messages from '@/i18n/messages.json';

import { stopReasonCode, stopReasonKey } from './stopReason';

describe('stopReasonCode', () => {
  it('reads the code from a number, a bigint or a string', () => {
    expect(stopReasonCode(1)).toBe(1);
    expect(stopReasonCode(2n)).toBe(2);
    expect(stopReasonCode('3')).toBe(3);
  });

  it('is null when the reason is missing or not one the contracts emit', () => {
    for (const raw of [undefined, null, '', 'x', 0, 5, 1.5, {}]) expect(stopReasonCode(raw)).toBeNull();
  });
});

describe('stopReasonKey', () => {
  it('maps each EMERGENCY_* code to its message key', () => {
    expect([1, 2, 3, 4].map(stopReasonKey)).toEqual(['leader', 'drawdown', 'overdue', 'keyMisuse']);
  });

  it('is null for an unknown or absent code', () => {
    expect(stopReasonKey(null)).toBeNull();
    expect(stopReasonKey(undefined)).toBeNull();
    expect(stopReasonKey(9)).toBeNull();
  });

  it('has a message for every key', () => {
    const words = messages.en.StopReason as Record<string, string>;
    expect([1, 2, 3, 4].map((code) => words[stopReasonKey(code)!])).toEqual([
      'Retired by the leader',
      'Stopped: drawdown limit',
      'Stopped: withdrawal overdue',
      'Stopped: trading key misuse',
    ]);
  });
});
