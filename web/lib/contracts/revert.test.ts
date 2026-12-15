import { BaseError, encodeErrorResult, parseAbi } from 'viem';
import { describe, expect, it } from 'vitest';

import { decodeRevert } from './revert';

const abi = parseAbi(['error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)']);
const data = encodeErrorResult({
  abi,
  errorName: 'ERC20InsufficientBalance',
  args: ['0x0000000000000000000000000000000000000001', 5_000_000n, 1_000_123_000_000n],
});

describe('decodeRevert', () => {
  it('decodes revert data carried by the error', () => {
    const error = new BaseError('Execution reverted', { cause: Object.assign(new Error('rpc'), { data }) });
    expect(decodeRevert(error)).toEqual({
      name: 'ERC20InsufficientBalance',
      args: ['0x0000000000000000000000000000000000000001', 5_000_000n, 1_000_123_000_000n],
    });
  });

  it('decodes a selector a wallet flattened into the message', () => {
    const error = new BaseError(`Execution reverted with reason: custom error ${data.slice(0, 10)}: ${data.slice(10)}`);
    expect(decodeRevert(error)?.name).toBe('ERC20InsufficientBalance');
    const bare = new BaseError('Execution reverted with reason: custom error 0xe450d38c');
    expect(decodeRevert(bare)).toEqual({ name: 'ERC20InsufficientBalance', args: [] });
  });

  it('leaves revert strings and rejections alone', () => {
    expect(decodeRevert(new BaseError('User rejected the request.'))).toBeNull();
    expect(decodeRevert(new Error('x'))).toBeNull();
  });
});
