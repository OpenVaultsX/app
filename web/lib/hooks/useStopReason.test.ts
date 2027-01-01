import { describe, expect, it } from 'vitest';
import type { Address } from 'viem';

import { emergencyItem } from './useVaultHistory';
import { firstStopReason } from './useStopReason';

const CALLER = '0x00000000000000000000000000000000000000aa' as Address;
const BASE = { time: 1_700_000_000, txHash: '0xh' };

describe('emergencyItem (the direct history path)', () => {
  it('carries the event reason into the feed row', () => {
    expect(emergencyItem(BASE, CALLER, 1)).toEqual({
      ...BASE,
      kind: 'emergency',
      account: CALLER,
      amount: 0n,
      reason: 1,
    });
  });

  it('keeps the row, with no reason, when the event gives none the contracts emit', () => {
    expect(emergencyItem(BASE, CALLER, undefined).reason).toBeNull();
    expect(emergencyItem(BASE, CALLER, 7).reason).toBeNull();
  });
});

describe('firstStopReason', () => {
  it('reads the reason of the first EmergencyTriggered event', () => {
    expect(firstStopReason([{ args: { reason: 4 } }, { args: { reason: 1 } }])).toBe(4);
  });

  it('is null with no event or no reason', () => {
    expect(firstStopReason([])).toBeNull();
    expect(firstStopReason([{ args: {} }])).toBeNull();
  });
});
