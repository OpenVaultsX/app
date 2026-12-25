import { describe, expect, it } from 'vitest';

import { sameAddress } from './address';

describe('sameAddress', () => {
  it('matches addresses whatever their case, and never a missing one', () => {
    expect(
      sameAddress('0xAbC0000000000000000000000000000000000001', '0xabc0000000000000000000000000000000000001'),
    ).toBe(true);
    expect(
      sameAddress('0xabc0000000000000000000000000000000000001', '0xabc0000000000000000000000000000000000002'),
    ).toBe(false);
    expect(sameAddress(undefined, undefined)).toBe(false);
    expect(sameAddress('0xabc0000000000000000000000000000000000001', null)).toBe(false);
  });
});
