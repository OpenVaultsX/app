import { describe, expect, it, vi } from 'vitest';
import { zeroAddress } from 'viem';

vi.mock('wagmi', () => ({ useReadContract: vi.fn(), useReadContracts: vi.fn() }));
vi.mock('@/lib/hooks/useVaultActions', () => ({ useVaultActions: vi.fn() }));

import { builderDiffers } from './useBuilderCard';

const A = '0x1111111111111111111111111111111111111111';
const B = '0x2222222222222222222222222222222222222222';

describe('builderDiffers', () => {
  it('offers the factory’s builder when its address or its rate is not the vault’s', () => {
    expect(builderDiffers({ builder: A, rate: 10n }, { builder: B, rate: 10n })).toBe(true);
    expect(builderDiffers({ builder: A, rate: 10n }, { builder: A, rate: 20n })).toBe(true);
    // Addresses compare without their checksum case.
    expect(builderDiffers({ builder: A, rate: 10n }, { builder: A.toUpperCase() as never, rate: 10n })).toBe(false);
  });

  it('offers nothing until all four are read, or when the factory has no builder', () => {
    expect(builderDiffers({ builder: A, rate: undefined }, { builder: B, rate: 10n })).toBe(false);
    expect(builderDiffers({ builder: A, rate: 10n }, { builder: undefined, rate: 10n })).toBe(false);
    expect(builderDiffers({ builder: A, rate: 10n }, { builder: zeroAddress, rate: 20n })).toBe(false);
  });
});
