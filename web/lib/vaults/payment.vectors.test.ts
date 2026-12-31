import { describe, expect, it } from 'vitest';

import vectors from '../../../contracts/vectors/vault-payments.json';

import { payment, withdrawQuote } from './math';

/**
 * What the withdrawal queue paid on the simulator (contracts/test/vectors/PaymentVectors.t.sol writes
 * contracts/vectors/vault-payments.json): for each payment, the figures the site reads before the call and what the
 * call paid. The site's `payment` (OpenVaultBase._payRecord and _paymentFees) must give the contract's shares, fee
 * shares, USDC, close fee and round fee to the unit; `withdrawQuote` the same for a request the cash pays whole.
 */

type Case = {
  kind: 'request' | 'process';
  in: Record<string, string | boolean>;
  out: Record<string, string>;
};

const cases = vectors as Case[];
const big = (v: string | boolean) => BigInt(v as string);

describe('payment vectors', () => {
  it('has every kind of payment', () => {
    expect(cases.length).toBeGreaterThanOrEqual(8);
    expect(cases.some((c) => c.in.roundOut === true && big(c.out.roundFee) > 0n)).toBe(true);
    expect(cases.some((c) => c.in.exempt === true)).toBe(true);
    expect(cases.some((c) => big(c.in.notional) === 0n)).toBe(true);
    expect(cases.some((c) => big(c.out.shares) < big(c.in.unpaid))).toBe(true);
  });

  it.each(cases.map((c, i) => [i, c] as const))('case %i pays what the contract paid', (_, c) => {
    const got = payment({
      unpaid: big(c.in.unpaid),
      cash: big(c.in.cash),
      pOut: big(c.in.pOut),
      entryPrice: big(c.in.entryPrice),
      exempt: c.in.exempt as boolean,
      performanceFeeBps: big(c.in.performanceFeeBps),
      closeFeeBps: big(c.in.closeFeeBps),
      takerFeeBps: big(c.in.takerFeeBps),
      notional: big(c.in.notional),
      supply: big(c.in.supply),
      locked: big(c.in.locked),
      roundOut: c.in.roundOut as boolean,
    });
    expect({
      shares: got.shares,
      feeShares: got.feeShares,
      assets: got.assets,
      closeFee: got.closeFee,
      roundFee: got.roundFee,
    }).toEqual({
      shares: big(c.out.shares),
      feeShares: big(c.out.feeShares),
      assets: big(c.out.assets),
      closeFee: big(c.out.closeFee),
      roundFee: big(c.out.roundFee),
    });
  });

  it('the withdraw quote is the contract’s payment for a request paid whole', () => {
    const whole = cases.filter((c) => c.kind === 'request' && c.out.shares === c.in.unpaid);
    expect(whole.length).toBeGreaterThan(0);
    for (const c of whole) {
      const unpaid = big(c.in.unpaid);
      const quote = withdrawQuote({
        shares: unpaid,
        price: big(c.in.pOut),
        entryPrice: big(c.in.entryPrice),
        isLeader: c.in.exempt as boolean,
        performanceFeeBps: Number(c.in.performanceFeeBps),
        closeFeeBps: Number(c.in.closeFeeBps),
        supply: big(c.in.supply),
        notional: big(c.in.notional),
        takerFeeBps: Number(c.in.takerFeeBps),
        // The vectors' `locked` already holds the request's shares; the quote adds them itself.
        locked: big(c.in.locked) - unpaid,
        roundOut: c.in.roundOut as boolean,
      });
      expect([quote.assets, quote.closeFee, quote.feeShares]).toEqual([
        big(c.out.assets),
        big(c.out.closeFee),
        big(c.out.feeShares),
      ]);
    }
  });
});
