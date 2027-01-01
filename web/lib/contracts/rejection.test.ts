import { BaseError, UserRejectedRequestError } from 'viem';
import { describe, expect, it } from 'vitest';

import { isUserRejection } from './rejection';

describe('isUserRejection', () => {
  it('finds the refusal anywhere in the error chain', () => {
    expect(isUserRejection(new UserRejectedRequestError(new Error('no')))).toBe(true);
    const wrapped = new BaseError('Request failed', { cause: Object.assign(new Error('rpc'), { code: 4001 }) });
    expect(isUserRejection(wrapped)).toBe(true);
    expect(isUserRejection(Object.assign(new Error('x'), { code: 4001 }))).toBe(true);
  });

  it('reads the words of wallets that send no code', () => {
    expect(isUserRejection(new Error('User denied transaction signature'))).toBe(true);
    expect(isUserRejection(new Error('Request cancelled'))).toBe(true);
    expect(isUserRejection('User rejected the request.')).toBe(true);
  });

  it('is false for failures', () => {
    expect(isUserRejection(new BaseError('Execution reverted'))).toBe(false);
    expect(isUserRejection(Object.assign(new Error('x'), { code: 5710 }))).toBe(false);
    expect(isUserRejection(null)).toBe(false);
  });
});
