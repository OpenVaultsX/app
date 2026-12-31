import { describe, expect, it } from 'vitest';

import {
  GAS_LOW_HYPE,
  GAS_TOPUP_HYPE,
  gasHypeOf,
  gasNeedsTopUp,
  gasState,
  KEY_EXPIRY_WARN_DAYS,
  keyExpiry,
  traderTtl,
  TRANSFER_GAS_HYPE,
  transfersCovered,
} from './leader';

const DAY = 86_400_000;

describe('gas for Core → EVM transfers', () => {
  it('takes HYPE from the spot balances, zero when none is listed, null before the read', () => {
    expect(gasHypeOf(undefined)).toBeNull();
    expect(gasHypeOf([])).toBe(0);
    expect(gasHypeOf([{ coin: 'USDC', total: 100 }])).toBe(0);
    expect(gasHypeOf([{ coin: 'HYPE', total: 0.03557769 }])).toBe(0.03557769);
  });

  it('counts whole transfers at 200k gas and 0.1 gwei (W10): the first vault had about 1,700 left', () => {
    expect(TRANSFER_GAS_HYPE).toBeCloseTo(0.00002, 10);
    expect(transfersCovered(0.03557769)).toBe(1778);
    expect(transfersCovered(0.00001)).toBe(0);
    expect(transfersCovered(-1)).toBe(0);
  });

  it('is unknown until read, empty at zero, low under the mark, ok above it', () => {
    expect(gasState(null)).toEqual({ level: 'unknown', hype: null, transfers: null });
    expect(gasState(0)).toMatchObject({ level: 'empty', hype: 0, transfers: 0 });
    expect(gasState(GAS_LOW_HYPE / 2)).toMatchObject({ level: 'low', transfers: 25 });
    expect(gasState(GAS_LOW_HYPE)).toMatchObject({ level: 'ok', transfers: 50 });
    expect(gasState(0.0356)).toMatchObject({ level: 'ok' });
  });

  it('asks for a top-up only when the shortage is known', () => {
    expect(gasNeedsTopUp(gasState(null))).toBe(false);
    expect(gasNeedsTopUp(gasState(0))).toBe(true);
    expect(gasNeedsTopUp(gasState(0.0005))).toBe(true);
    expect(gasNeedsTopUp(gasState(0.002))).toBe(false);
  });

  it('the one-click top-up lands the account well above the low mark', () => {
    expect(GAS_TOPUP_HYPE).toBeGreaterThanOrEqual(GAS_LOW_HYPE * 5);
    expect(transfersCovered(GAS_TOPUP_HYPE)).toBe(500);
  });
});

describe('keyExpiry', () => {
  const key = '0x00000000000000000000000000000000000000b2';
  const now = 1_790_000_000_000;

  it('is unknown before the read and missing when Hyperliquid does not list the key', () => {
    expect(keyExpiry(undefined, key, now)).toEqual({ status: 'unknown' });
    expect(keyExpiry([], key, now)).toEqual({ status: 'missing' });
    expect(
      keyExpiry([{ address: '0xb441000000000000000000000000000000000001', validUntil: now + DAY }], key, now),
    ).toEqual({ status: 'missing' });
  });

  it('matches the address case-insensitively and reports the days left', () => {
    const agents = [{ address: key.toLowerCase(), validUntil: now + 180 * DAY }];
    expect(keyExpiry(agents, key, now)).toEqual({
      status: 'live',
      expiresAt: now + 180 * DAY,
      daysLeft: 180,
      soon: false,
    });
  });

  it('warns inside the last two weeks and reports an expired key', () => {
    const soon = keyExpiry([{ address: key, validUntil: now + (KEY_EXPIRY_WARN_DAYS - 1) * DAY }], key, now);
    expect(soon).toMatchObject({ status: 'live', daysLeft: KEY_EXPIRY_WARN_DAYS - 1, soon: true });
    const edge = keyExpiry([{ address: key, validUntil: now + KEY_EXPIRY_WARN_DAYS * DAY }], key, now);
    expect(edge).toMatchObject({ soon: false });
    expect(keyExpiry([{ address: key, validUntil: now - 1 }], key, now)).toEqual({
      status: 'expired',
      expiresAt: now - 1,
    });
  });

  it('a key without an expiry is live for good', () => {
    expect(keyExpiry([{ address: key, validUntil: null }], key, now)).toEqual({
      status: 'live',
      expiresAt: null,
      daysLeft: null,
      soon: false,
    });
  });
});

describe('traderTtl', () => {
  const DAY = 86_400;
  it('is the site’s 179 days under the platform’s 180-day maximum', () => {
    expect(traderTtl(179 * DAY, 180 * DAY)).toBe(179 * DAY);
  });
  it('stays a day under a lower maximum, half of it when the maximum is a day', () => {
    expect(traderTtl(179 * DAY, 30 * DAY)).toBe(29 * DAY);
    expect(traderTtl(179 * DAY, DAY)).toBe(DAY / 2);
  });
  it('is the site’s value until the maximum is read', () => {
    expect(traderTtl(179 * DAY, undefined)).toBe(179 * DAY);
  });
});
