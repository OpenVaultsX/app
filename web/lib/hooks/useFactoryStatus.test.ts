import { describe, expect, it } from 'vitest';

import { factoryStatus } from './useFactoryStatus';

describe('factoryStatus', () => {
  it('is paused only when the factory answered that creation is paused', () => {
    expect(factoryStatus({ data: true, isError: false })).toEqual({ creationPaused: true });
    expect(factoryStatus({ data: false, isError: false })).toEqual({ creationPaused: false });
  });

  it('shows nothing before the chain has answered', () => {
    expect(factoryStatus({ data: undefined, isError: false })).toEqual({ creationPaused: false });
  });

  it('shows nothing when the read failed, even over an earlier answer', () => {
    expect(factoryStatus({ data: undefined, isError: true })).toEqual({ creationPaused: false });
    expect(factoryStatus({ data: true, isError: true })).toEqual({ creationPaused: false });
  });
});
