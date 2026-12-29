import { describe, expect, it } from 'vitest';

import { factoryCheck, type FactoryRead } from './factoryCheck';

const current = '0x0000000000000000000000000000000000000001';
const earlier = '0x0000000000000000000000000000000000000002';
const read = (factory: `0x${string}`, over: Partial<FactoryRead> = {}): FactoryRead => ({
  factory,
  isPending: false,
  isError: false,
  data: undefined,
  ...over,
});

describe('factoryCheck', () => {
  it('confirms only an explicit true from a factory, and says which one', () => {
    expect(factoryCheck([read(current, { data: true })])).toEqual({ check: 'vault', factory: current });
    expect(factoryCheck([read(current, { data: false })])).toEqual({ check: 'notVault' });
    expect(factoryCheck([read(current)])).toEqual({ check: 'notVault' });
  });

  it('lists a vault of an earlier factory as a vault', () => {
    expect(factoryCheck([read(current, { data: false }), read(earlier, { data: true })])).toEqual({
      check: 'vault',
      factory: earlier,
    });
    // A factory that confirms it settles the check even while another one is still answering or failed.
    expect(factoryCheck([read(current, { isPending: true }), read(earlier, { data: true })]).check).toBe('vault');
    expect(factoryCheck([read(current, { isError: true }), read(earlier, { data: true })]).check).toBe('vault');
  });

  it('waits while any read is pending and none has confirmed', () => {
    expect(factoryCheck([read(current, { isPending: true })]).check).toBe('loading');
    expect(factoryCheck([read(current, { data: false }), read(earlier, { isPending: true })]).check).toBe('loading');
  });

  it('fails without a factory or when a read failed and none confirmed', () => {
    expect(factoryCheck([]).check).toBe('failed');
    expect(factoryCheck([read(current, { isError: true })]).check).toBe('failed');
    expect(factoryCheck([read(current, { data: false }), read(earlier, { isError: true })]).check).toBe('failed');
  });
});
