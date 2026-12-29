import { zeroAddress } from 'viem';
import { describe, expect, it } from 'vitest';

import { parseVaultDetails, VAULT_DETAIL_READS } from './details';

const LEADER = '0x00000000000000000000000000000000000000aa';
const REFERRER = '0x00000000000000000000000000000000000000b2';
const state = {
  leader: LEADER,
  mode: 0,
  activated: true,
  emergency: false,
  agent: LEADER,
  totalSupply: 0n,
  checkpointPrice: 0n,
  checkpointAt: 0n,
  totalOwed: 0n,
  idleAssets: 0n,
  nextWithdrawalId: 0n,
  emergencyAt: 0n,
};

type Read = { status: 'success'; result: unknown } | { status: 'failure'; error: unknown };
const ok = (result: unknown): Read => ({ status: 'success', result });
const fail: Read = { status: 'failure', error: new Error('no such function') };

/** The reads of a vault, each function's answer from `answers` or a failure. */
const reads = (answers: Partial<Record<(typeof VAULT_DETAIL_READS)[number], unknown>>): Read[] =>
  VAULT_DETAIL_READS.map((name) => (name in answers ? ok(answers[name]) : fail));

describe('parseVaultDetails', () => {
  it('reads a vault of the referral platform: fee in millionths, referral features on', () => {
    const details = parseVaultDetails(
      reads({ state, platformEntryFeePpm: 100, referrerBuilder: REFERRER, referrerBuilderMaxFeeRate: 50n }),
    );
    expect(details?.platformEntryFeePpm).toBe(100);
    expect(details?.features).toEqual({
      referralCodes: true,
      referrerBuilder: true,
      entryFeePpm: true,
      tradeFee: true,
    });
    expect(details?.referrerBuilder).toBe(REFERRER);
    expect(details?.referrerBuilderMaxFeeRate).toBe(50);
  });

  it('reads a vault of an earlier factory: fee from basis points, referral features off', () => {
    const details = parseVaultDetails(reads({ state, platformEntryFeeBps: 1, builderMaxFeeRate: 50n }));
    expect(details?.platformEntryFeePpm).toBe(100);
    expect(details?.features).toEqual({
      referralCodes: false,
      referrerBuilder: false,
      entryFeePpm: false,
      tradeFee: false,
    });
    expect(details?.referrerBuilder).toBe(zeroAddress);
    expect(details?.builderMaxFeeRate).toBe(50);
  });

  it('is null until the state is read', () => {
    expect(parseVaultDetails(undefined)).toBeNull();
    expect(parseVaultDetails(reads({ platformEntryFeePpm: 100 }))).toBeNull();
  });
});
