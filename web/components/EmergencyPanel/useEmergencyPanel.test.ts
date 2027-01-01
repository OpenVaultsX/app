import { describe, expect, it, vi } from 'vitest';

vi.mock('wagmi', () => ({ useReadContracts: vi.fn() }));

import { MIN_ROUND_USDC } from '@/lib/vaults/math';

import { distributionPhase } from './useEmergencyPanel';

describe('distributionPhase', () => {
  it('is ready before any round, distributing mid-round, distributed once every holder is paid', () => {
    expect(distributionPhase({ paidPerShare: 0n, paidHolders: 0, holders: 5, idle: 0n })).toBe('ready');
    expect(distributionPhase({ paidPerShare: 1n, paidHolders: 2, holders: 5, idle: 0n })).toBe('distributing');
    expect(distributionPhase({ paidPerShare: 1n, paidHolders: 5, holders: 5, idle: 0n })).toBe('distributed');
  });

  it('is ready for a new round once a round’s minimum has arrived since the last one', () => {
    expect(distributionPhase({ paidPerShare: 1n, paidHolders: 5, holders: 5, idle: MIN_ROUND_USDC })).toBe('ready');
  });
});
