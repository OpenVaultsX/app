import { describe, expect, it } from 'vitest';

import { factoryCheck } from './factoryCheck';

const factory = '0x0000000000000000000000000000000000000001';

describe('factoryCheck', () => {
  it('confirms only an explicit true from the factory', () => {
    expect(factoryCheck({ factory, isPending: false, isError: false, data: true })).toBe('vault');
    expect(factoryCheck({ factory, isPending: false, isError: false, data: false })).toBe('notVault');
    expect(factoryCheck({ factory, isPending: false, isError: false, data: undefined })).toBe('notVault');
  });

  it('waits while the read is pending', () => {
    expect(factoryCheck({ factory, isPending: true, isError: false, data: undefined })).toBe('loading');
  });

  it('fails without a factory or when the read fails', () => {
    expect(factoryCheck({ factory: undefined, isPending: true, isError: false, data: undefined })).toBe('failed');
    expect(factoryCheck({ factory, isPending: false, isError: true, data: undefined })).toBe('failed');
  });
});
