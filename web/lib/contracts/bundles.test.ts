import { describe, expect, it } from 'vitest';
import { BaseError, UserRejectedRequestError } from 'viem';

import { bundlingOf, isBundleUnsupported, isRefused } from './bundles';

const withCode = (code: number) => new BaseError('wallet', { cause: Object.assign(new Error('rpc'), { code }) });

describe('bundlingOf', () => {
  it('reads the chain’s capabilities as the wallet gives them', () => {
    expect(bundlingOf({ atomic: { status: 'supported' } })).toBe('atomic');
    expect(bundlingOf({ atomic: { status: 'unsupported' } })).toBe('calls');
    expect(bundlingOf({})).toBe('calls');
  });

  it('sends one transaction per step without EIP-5792, or where it would first upgrade the account', () => {
    expect(bundlingOf(undefined)).toBe('none');
    expect(bundlingOf(null)).toBe('none');
    expect(bundlingOf({ atomic: { status: 'ready' } })).toBe('none');
  });
});

describe('a bundle the wallet refuses', () => {
  it('as unsupported falls back to one transaction per step', () => {
    for (const code of [4200, -32601, 5700, 5710, 5740, 5750, 5760])
      expect(isBundleUnsupported(withCode(code))).toBe(true);
    expect(isBundleUnsupported(withCode(-32000))).toBe(false);
    expect(isBundleUnsupported(new Error('plain'))).toBe(false);
  });

  it('declined by the leader is a refusal, not a fallback', () => {
    const declined = new UserRejectedRequestError(new Error('User rejected the request.'));
    expect(isRefused(declined)).toBe(true);
    expect(isBundleUnsupported(declined)).toBe(false);
    expect(isRefused(withCode(5710))).toBe(false);
  });
});
