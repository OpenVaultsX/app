import { describe, expect, it } from 'vitest';

import {
  depositState,
  depositsRefused,
  HLP_VAULT,
  isDeprecatedProtocolVault,
  PROTOCOL_LEADER,
  type DepositFlags,
} from './deposits.ts';

const LIQUIDATOR = '0x63c621a33714ec48660e32f2374895c8026a3a00';
const LEADER = '0x1000000000000000000000000000000000000002';

const native = (over: Partial<DepositFlags> = {}): DepositFlags => ({
  kind: 'hyperliquid',
  address: '0x1000000000000000000000000000000000000001',
  leader: LEADER,
  relationship: 'normal',
  isClosed: false,
  allowDeposits: true,
  ...over,
});

describe('depositState', () => {
  it('is open only when every flag is read and none refuses', () => {
    expect(depositState(native())).toEqual({ state: 'open', reason: null });
  });

  it('is closed for a closed vault, whatever allowDeposits says', () => {
    expect(depositState(native({ isClosed: true }))).toEqual({ state: 'closed', reason: 'closed' });
    expect(depositState(native({ isClosed: true, allowDeposits: false }))).toEqual({
      state: 'closed',
      reason: 'closed',
    });
  });

  it('refuses when allowDeposits is false', () => {
    expect(depositState(native({ allowDeposits: false }))).toEqual({ state: 'refused', reason: 'depositsOff' });
  });

  it('refuses an internal strategy (child), even before its flags are read', () => {
    expect(depositState(native({ relationship: 'child', isClosed: null, allowDeposits: null }))).toEqual({
      state: 'refused',
      reason: 'child',
    });
  });

  it('refuses a protocol-led vault other than HLP: the Liquidator says allowDeposits true and is refused', () => {
    // vaultDetails of 0x63c6…3a00 live 2026-12-28: leader 0xcccc…cccc, relationship normal, allowDeposits true,
    // isClosed false; app.hyperliquid.xyz shows "This vault does not accept deposits".
    const liquidator = native({ address: LIQUIDATOR, leader: PROTOCOL_LEADER });
    expect(depositState(liquidator)).toEqual({ state: 'refused', reason: 'protocolLeader' });
    expect(isDeprecatedProtocolVault(liquidator)).toBe(true);
    // The flags not read yet change nothing: the leader alone decides.
    expect(depositState(native({ address: LIQUIDATOR, leader: PROTOCOL_LEADER, allowDeposits: null })).state).toBe(
      'refused',
    );
    // The leader's case does not matter.
    expect(depositState(native({ address: LIQUIDATOR, leader: PROTOCOL_LEADER.toUpperCase() })).state).toBe('refused');
  });

  it('keeps HLP open: the one protocol-led vault that takes deposits', () => {
    const hlp = native({ address: HLP_VAULT, leader: PROTOCOL_LEADER, relationship: 'parent' });
    expect(depositState(hlp)).toEqual({ state: 'open', reason: null });
    expect(isDeprecatedProtocolVault(hlp)).toBe(false);
    expect(depositState({ ...hlp, address: HLP_VAULT.toUpperCase() }).state).toBe('open');
    // HLP closed or with deposits off would still be refused by the flags.
    expect(depositState({ ...hlp, allowDeposits: false }).state).toBe('refused');
  });

  it('is unknown while a flag is not read, never open', () => {
    expect(depositState(native({ allowDeposits: null }))).toEqual({ state: 'unknown', reason: 'unread' });
    expect(depositState(native({ isClosed: null }))).toEqual({ state: 'unknown', reason: 'unread' });
    expect(depositState(native({ isClosed: null, allowDeposits: null })).state).toBe('unknown');
  });

  it('maps our vaults onto the same fields: stopped is closed, a contract that refuses is refused', () => {
    const ours = native({ kind: 'public', relationship: null });
    expect(depositState(ours).state).toBe('open');
    expect(depositState({ ...ours, isClosed: true })).toEqual({ state: 'closed', reason: 'closed' });
    expect(depositState({ ...ours, allowDeposits: false })).toEqual({ state: 'refused', reason: 'depositsOff' });
    expect(depositState({ ...ours, isClosed: null, allowDeposits: null }).state).toBe('unknown');
    // A protocol leader or a child relationship mean nothing for our contracts.
    expect(depositState({ ...ours, leader: PROTOCOL_LEADER }).state).toBe('open');
    expect(depositState({ ...ours, relationship: 'child' }).state).toBe('open');
  });

  it('counts refused and closed as refused for the lists; unknown and open are not', () => {
    expect(depositsRefused('refused')).toBe(true);
    expect(depositsRefused('closed')).toBe(true);
    expect(depositsRefused('unknown')).toBe(false);
    expect(depositsRefused('open')).toBe(false);
    expect(depositsRefused(undefined)).toBe(false);
  });
});
