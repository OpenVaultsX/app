#!/usr/bin/env python3
"""The run on the deployed factory (docs/MAINNET_RUN.md section 10): no deploy, one funded wallet, the owner's own
keystore as the leader W1. Every vault it creates is a test vault named with TECH_PREFIX. The whole scenario is
`scenario()` below; the mechanics are in v3_checks.py and the openvaults package, the frame in v3_run.py.

  python3 run_v3.py markets                       public market data into markets_v3.json (no keys, no money)
  python3 run_v3.py setup --leader NAME           D1, D2 and R as keystores in ~/.openvaults-run-v3, the run file, the
                                                  budget; prints what W1 needs
  python3 run_v3.py budget                        the money table alone
  python3 run_v3.py run --leader NAME             everything, resumable: a step that passed is skipped
  python3 run_v3.py step NAME [NAME ...]          one step or a few, in order, passed before or not
  python3 run_v3.py status                        what passed, the balances
  python3 run_v3.py export                        docs/mainnet-runs/<date>.md from the run file, without wallet addresses
  --local                                         against local.py (python3 local.py in another terminal first)
  --password-file PATH                            the leader keystore's password file; without it the script asks once
  --retry                                         runs the step that failed again. Only once the log has been read
  --skip MARKET[,MARKET]                          markets left out of the market loop, e.g. XMR2/USDC
  --rpc URL                                       another HyperEVM RPC (default https://rpc.hyperliquid.xyz/evm)
  --deployment PATH                               the deployments file of the platform to test (default
                                                  contracts/deployments/999.json, or OPENVAULTS_DEPLOYMENT)

The leader keystore name also comes from LEADER_KEYSTORE. Nothing of the leader is written anywhere; D1, D2 and R are
fresh wallets whose keystores stay in ~/.openvaults-run-v3 (RUN_V3_HOME). The run's record is runs/<file>.json beside
this script (git-ignored). Everything printed also goes to run_v3.log.

The platform's addresses (factory, FeeRouter, VaultAccountFactory, routers, registry) are read from the deployments
file alone; the script refuses a platform that is not the vault model it is written for (paid at fulfilment,
docs/SECURITY_REVIEW.md: a withdrawal locks its shares in a queue, every pricing call pays the queue in order at its
exit price less the platform's close fee and the round fee, closing rounds sized on the queue's need beyond the free
cash).
"""
from __future__ import annotations

import json
import os
import secrets
import sys
import time
from typing import Any

sys.path.insert(0, os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")))

from openvaults import ChainError, Market, MarketKind, Mode, Payout, Request, Side, Vault, VaultParams, hype, poll, usd  # noqa: E402
from openvaults.core import MAINNET_INFO  # noqa: E402
from openvaults.units import Percent, Shares, Usd  # noqa: E402
from openvaults.wallets import new_keystore  # noqa: E402

import v3_checks as do  # noqa: E402
from v3_rules import perf_shares_moved, trading_fee_rule  # noqa: E402
from v3_run import MARKETS_FILE, RUN_HOME, Run, Step  # noqa: E402

# Naming: every vault the run creates is a test vault, told apart by this prefix (docs/MAINNET_RUN.md 10.1).
TECH_PREFIX = "_"
SEED = usd(100)  # the factory's minimum
# What W1 gives the others (USDC, HYPE for gas) up front; the scenario puts D1 30 then 100 in, D2 about 37 then 40.
GIVE = {"D1": (usd(100), hype(0.01)), "D2": (usd(40), hype(0.01)), "R": (0, hype(0.01))}
RESERVE_USDC, RESERVE_HYPE = usd(10), hype(0.03)
MIN_LEADER_A, LOCKUP_B = 6000, 90  # vault A keeps W1 at 60% of the vault at least; B has a 90-second lock-up
ATTACK_SIZE = 2.0  # a reduce-only order worth this many NAVs, with no position
# Vault B's positions: a HYPE short (120 USD) and a small BTC long (12 USD) at HyperCore's leverage, and a spot token
# bought with the vault's free USDC down to FREE_KEEP, so that every withdrawal over that is short of cash and needs a
# closing round (a spot balance is locked whole; a perp at 10x locks a tenth of its notional, so perps alone would
# leave over 200 USD free). The rounds close the shortfall's fraction of every position: the token's and the short's
# slices mostly above HyperCore's 10 USD minimum, the BTC slice (about 2 USD) always under it and grown to the minimum
# while the round still has USDC to free.
SHORT_USD, BTC_LONG_USD = 120, 12
FREE_KEEP = usd(15)
# D1 (100 in): 30 (withdrawClose), 20 (twoLeavers), 15 (roundSize), 15 (leaderReduce), 11 (freeCash), the rest
# (fullExit); D2 (30 in after depositsB): 20 (twoLeavers), the rest at the stop.
D1_CLOSE, D1_LEAVE, D2_LEAVE, D1_ROUND, D1_REDUCE, D1_FREE = usd(30), usd(20), usd(20), usd(15), usd(15), usd(11)
# The run's vaults charge the platform's close fee at this rate (bps of the paid shares' part of the positions, to the
# FeeRouter), so that the fee's formula is exercised; the factory allows up to 100.
CLOSE_FEE_BPS = 10
# freeCash: what the leader brings from HyperCore to HyperEVM so that the next withdrawal is paid at once from it.
BRING = usd(12)
LOCK_PREFER = ("USOL/USDC", "UBTC/USDC", "UETH/USDC", "HYPE/USDC")  # liquid pairs a round's sale of 10-40 USD fills on
MARKETS = __import__("openvaults").load_markets(MARKETS_FILE) if os.path.exists(MARKETS_FILE) else {}
BTC, ETH, SOL, HYPE = (MARKETS.get(c) for c in ("BTC", "ETH", "SOL", "HYPE"))
HYPE_USDC = MARKETS.get("HYPE/USDC")


def HYPE_USDC_PRICE(run: Run) -> float:  # noqa: N802
    """HYPE's oracle price in USD."""
    assert HYPE
    return run.platform.pricer.prices(HYPE)[0] / 1e8


def test_vault(name: str, symbol: str, markets: list[Market], min_leader_bps: int = 0, lockup: int = 0) -> VaultParams:
    """A public vault with a 10% performance fee, no entry fee, the platform's close fee at CLOSE_FEE_BPS, the drawdown
    stop off, the widest price band (2%), an order up to the whole NAV (so the order cap never binds the fee) and a 3x
    exposure cap."""
    return VaultParams(TECH_PREFIX + name, TECH_PREFIX + symbol, Mode.PUBLIC, tuple(markets), close_fee_bps=CLOSE_FEE_BPS,
                       min_leader_share_bps=min_leader_bps, lockup_seconds=lockup)


def scenario(run: Run) -> None:
    """The whole run, top to bottom. Every block runs once and is recorded; see docs/MAINNET_RUN.md 10.2. The
    trading-fee rule is checked on every order and the paid-in-full rule on every withdrawal (v3_rules.py)."""
    trading_fee_rule(run)
    leader, d1, d2, referrer, fee_router = run.leader, run.d1, run.d2, run.referrer, run.fee_router
    vaults, router, expect, note = run.vaults, run.platform.referrals, run.expect, run.note
    markets_a, markets_b = do.split_markets(MARKETS)
    assert BTC and ETH and SOL and HYPE and HYPE_USDC
    first_spot_a = next(m for m in markets_a if m.kind is MarketKind.SPOT)  # HYPE/USDC: the one the single-market checks use
    first_hip3_a = next(m for m in markets_a if m.kind is MarketKind.HIP3)

    @run.step(Step.FUND)
    def fund() -> None:
        "The leader gives D1 100 USDC, D2 40 USDC and each of the three 0.01 HYPE, once it holds the whole budget"
        b = do.budget(run, GIVE, SEED, RESERVE_USDC, RESERVE_HYPE, CLOSE_FEE_BPS)
        have = leader.balances()
        run.record.meta.setdefault("start", {"usdc": have.usdc, "hype": have.hype})
        held = [(run.participants[w].balances(), g) for w, g in GIVE.items()]
        need_usdc = b.need_usdc - sum(min(u, bal.usdc) for bal, (u, _) in held)
        need_hype = b.need_hype - sum(min(h, bal.hype) for bal, (_, h) in held)
        if have.usdc < need_usdc or have.hype < need_hype:
            raise ChainError(f"W1 {leader.address} has {Usd(have.usdc)} and {have.hype / 1e18:.4f} HYPE on HyperEVM; it needs "
                             f"{Usd(need_usdc)} and {need_hype / 1e18:.3f} HYPE more. Nothing was sent")
        for who, (u, h) in GIVE.items():
            leader.fund(run.participants[who], u, h)
        run.balances()

    @run.step(Step.REFERRAL)
    def referral() -> None:
        "R registers a referral code"
        code = run.record.meta.get("code") or f"ovrun-{secrets.token_hex(3)}"
        key = referrer.register_code(code)
        run.record.meta.update(code=router.code_of(referrer.address), codeKey=key)
        expect(router.code_owner(key).lower() == referrer.address.lower(), f"R owns the code {run.record.meta['code']}")

    @run.step(Step.CREATE_A)
    def create_a() -> None:
        "The leader creates vault A with R's code: the HIP-3 perps and the spot pairs that fit a small block"
        do.create_test_vault(run, "A", test_vault("system markets", "SYSMKT", markets_a, MIN_LEADER_A), SEED, run.record.meta["codeKey"])

    @run.step(Step.DEPOSITS_A)
    def deposits_a() -> None:
        "D1 deposits 30 without a code; D2 deposits with R's code exactly up to the leader's 60% floor"
        a = vaults.a
        entry_fee = usd(30) * a.platform_entry_fee_ppm() // 10**6
        price, platform_usdc, r_usdc = a.share_price(), fee_router.usdc(), router.usdc_balance(referrer.address)
        d1.deposit(a, usd(30))
        expect(a.share_price() == price, "D1's deposit left the share price unchanged", Shares(a.share_price()))
        expect(fee_router.usdc() - platform_usdc == entry_fee, "the platform got D1's entry fee", Usd(entry_fee))
        expect(router.usdc_balance(referrer.address) == r_usdc, "R got nothing from D1's fee (D1 has no referrer)")
        expect(int(router.referrer_of(d1.address), 16) == 0, "D1 has no referrer")
        time.sleep(4)
        platform_usdc = fee_router.usdc()
        amount, shares = a.floor_deposit(leader.address)
        run.say(f"  D2 deposits {Usd(amount)} for {Shares(shares)}: W1 lands on its {MIN_LEADER_A / 100:g}% floor")
        d2.deposit(a, amount, run.record.meta["codeKey"])
        expect(router.referrer_of(d2.address).lower() == referrer.address.lower(), "D2's referrer is R")
        discount_until = router.referral_of(d2.address)[2]
        expect(discount_until > run.platform.chain.time() and fee_router.usdc() == platform_usdc, "D2 pays no platform entry fee for the referee discount")
        expect(router.usdc_balance(referrer.address) == r_usdc, "R got nothing from D2's deposit (the fee was waived)")
        expect(a.balance_of(d2.address) == shares, "D2's shares are the deposit at the price, no fee off", Shares(a.balance_of(d2.address)))
        expect(0 <= a.leader_free_shares(leader.address) < 10**13, "W1 is at its floor", Shares(a.leader_free_shares(leader.address)))
        run.record.vaults["A"].extra["depositBlockD2"] = run.platform.chain.block_number()
        expect("NotReady" in d2.withdraw_refused(a, usd(16)), "a withdrawal within coreCreditBlocks of the deposit waits (NotReady)")

    @run.step(Step.FLOOR)
    def floor() -> None:
        "At the floor: an opening order is refused, a reduce-only order pays nothing; D2 then withdraws 16"
        a = vaults.a
        refused = leader.order_refused(a, leader.order(a, first_spot_a, Side.BUY, 11))
        expect("LeaderStakeTooLow" in refused, "an opening market order at the floor reverts LeaderStakeTooLow", refused[:60])
        holders = a.holders(run.labels())
        attack = leader.trade(a, first_hip3_a, Side.SELL, 12, reduce_only=True, wait=False)
        expect(a.holders(run.labels()) == holders, "the reduce-only order with no position left every holder's shares as they were")
        expect(not attack.filled and a.position(first_hip3_a).lots == 0, "HyperCore opened nothing")
        run.platform.chain.wait_blocks(run.platform.factory.tunables().core_credit_blocks + 1, run.record.vaults["A"].extra["depositBlockD2"])
        payout = d2.withdraw(a, usd(16), settled_by=leader)
        expect(abs(payout.received - usd(16)) < usd(0.01) and payout.done, "D2 received 16 USDC from a vault without positions", Usd(payout.received))
        expect(payout.fees == 0 and payout.round_fees == 0 and not payout.rounds and len(payout.payments) == 1,
               "nothing to close: no close fee, no round fee, no closing round, paid whole in one payment",
               f"{payout.calls} processWithdrawal call(s) until the USDC asked from HyperCore landed")
        expect(a.leader_share_bps(leader.address) > MIN_LEADER_A + 1, "W1 is above its floor again", Percent(a.leader_share_bps(leader.address) / 100))

    @run.step(Step.PRICES)
    def prices() -> None:
        "Orders the contract refuses, and the ones it sends but HyperCore cannot fill"
        a, m = vaults.a, first_spot_a
        band = a.price_band_bps() / 100
        refused = leader.order_refused(a, leader.order(a, m, Side.BUY, 11, pct=band + 1))
        expect("PriceOutOfBand" in refused, f"a buy {band + 1:g}% above the oracle reverts PriceOutOfBand", refused[:60])
        refused = leader.order_refused(a, leader.order(a, m, Side.BUY, a.nav() / 1e6 * 1.5))
        expect("OrderTooLarge" in refused, "an order worth 1.5 NAV reverts OrderTooLarge", refused[:60])
        # The reviewer's attack: a reduce-only market order far above the cap, with no position. HyperCore refuses it;
        # the leader pays their share of one capped fee, nobody else anything.
        holders, most = a.holders(run.labels()), a.capped_fee_for(leader.address)
        attack = leader.trade(a, first_hip3_a, Side.SELL, a.nav() / 1e6 * ATTACK_SIZE, reduce_only=True, wait=False)
        after = a.holders(run.labels())
        expect(after["D1"] == holders["D1"] and after["D2"] == holders["D2"] and after["R"] >= holders["R"], "the attack cost the depositors nothing")
        expect(attack.fee_usd <= most + 1, "W1 paid at most its share of one capped fee", f"{Usd(attack.fee_usd)} of at most {Usd(most)}")
        expect(a.position(first_hip3_a).lots == 0, "HyperCore opened nothing")
        # An IOC inside the band that cannot cross the book: nothing fills, the fee is paid all the same.
        leader.fund_spot(a, usd(12))
        balance, nav = a.position(m).wei, a.nav()
        under = leader.trade(a, m, Side.BUY, 11, pct=-1.5, wait=False)
        expect(a.position(m).wei == balance, "the IOC under the bid filled nothing")
        joined = usd(under.joined_usd)
        expect(abs(a.nav() - nav - joined) <= usd(0.01), "the NAV is unchanged" + (" but for the token balance that joined it" if joined else ""), Usd(a.nav() - nav))

    @run.step(Step.MARKETS_A)
    def markets_a_loop() -> None:
        "Every spot pair and HIP-3 perp of vault A, one by one: buy about 11 USD, check, sell back"
        do.every_market(run, vaults.a, markets_a, band_edge_on=first_spot_a)

    @run.step(Step.GTC)
    def gtc() -> None:
        "A resting order pays no fee, holds USDC, and is released by cancelOrder only after the floors"
        a, m = vaults.a, first_spot_a
        leader.fund_spot(a, usd(12))
        resting = leader.rest(a, m, Side.BUY, 11, run.next_cloid())
        expect(m.coin in a.resting(), "the order rests on HyperCore", a.resting())
        expect(a.position(m).hold >= 0 and a.spot_usdc_on_hold() > 0, "the spot USDC on hold is the resting buy's", Usd(a.spot_usdc_on_hold()))
        expect(a.active_market(m)[1] == 1, "the market counts one resting order")
        leader.cancel(a, m, resting.order.cloid)
        expect(a.active_market(m)[1] == 1, "a cancel before 30 blocks and 30 s keeps the order counted")
        expect(a.wait_until_gone(m), "HyperCore cancelled it all the same", a.resting())
        a.wait_for_cancel_floors(resting.order.cloid)
        leader.cancel(a, m, resting.order.cloid)
        expect(a.active_market(m)[1] == 0, "the second cancel releases it")
        expect(a.spot_usdc_on_hold() == 0, "no USDC on hold")

    @run.step(Step.DUST)
    def dust() -> None:
        "A token balance under 10 USD is left out of the withdrawal price and does not block D1's full exit"
        a, m = vaults.a, first_spot_a
        if a.balance_of(d1.address) == 0:
            note("D1 left vault A in an earlier attempt of this step (see run_v3.log for its checks); nothing to do again")
            return
        if not 0 < a.token_value(m)[1] < usd(10):  # a step run again finds the dust in place
            leader.fund_spot(a, usd(21))
            bought = leader.trade(a, m, Side.BUY, 19)
            expect(bought.filled, "bought about 19 USD", bought)
            sold = leader.trade(a, m, Side.SELL, 10.5)
            expect(sold.filled, "sold 10.5 USD of it", sold)
        value, whole_lots = a.token_value(m)
        expect(0 < whole_lots < usd(10), "what is left is dust: its whole lots are under 10 USD", f"{Usd(value)}, whole lots {Usd(whole_lots)}")
        expect(abs(a.nav() - a.unsellable(markets_a) - a.priced_assets()) <= usd(0.05), "the withdrawal price leaves the dust out",
               f"NAV {Usd(a.nav())}, priced {Usd(a.priced_assets())}, unsellable {Usd(a.unsellable(markets_a))}")
        worth = a.balance_of(d1.address) * a.quote().withdrawal // 10**30
        payout = d1.withdraw(a, shares=a.balance_of(d1.address), settled_by=leader)
        # The close fee is on D1's part of the dust (a few cents at CLOSE_FEE_BPS); the free USDC covers the
        # withdrawal, so no round goes out for it and no round fee is paid.
        expect(a.balance_of(d1.address) == 0 and payout.done and abs(payout.received - worth) <= worth // 500 + 1,
               "D1 left whole, paid what the exit price said less the close fee on its part of the dust",
               f"{Usd(payout.received)} of {Usd(worth)}, fee {Usd(payout.fees)}")
        expect(not payout.rounds and payout.round_fees == 0, "no closing round, no round fee: the free USDC covered it", f"{payout.calls} call(s)")
        # The dust is bought up to a saleable balance and sold, so the run does not leave it behind.
        leader.fund_spot(a, usd(13))
        leader.trade(a, m, Side.BUY, 11)
        swept = leader.place(a, leader.order(a, m, Side.SELL, lots=a.position(m).lots))
        expect(swept.filled and a.position(m).lots == 0, "the dust was bought up and sold with the rest", Usd(a.token_value(m)[0]))

    @run.step(Step.STOP_A)
    def stop_a() -> None:
        "Vault A is stopped with a HIP-3 position, two tokens and a resting order; distribute pays everyone"
        traded = [m for m in markets_a if m.kind is MarketKind.SPOT and run.record.markets.get(m.name, {}).get("closed")][:2]
        do.stop_with_positions_and_distribute(run, "A", vaults.a, [first_hip3_a, *traded])

    @run.step(Step.CREATE_B)
    def create_b() -> None:
        "The leader creates vault B without a code: the four perps and the rest of the spot pairs, a 90-second lock-up"
        do.create_test_vault(run, "B", test_vault("system withdrawals", "SYSWDR", markets_b, lockup=LOCKUP_B), SEED, None)

    @run.step(Step.DEPOSITS_B)
    def deposits_b() -> None:
        "D1 deposits 100 and D2 40 into B: the minimum, the lock-up and the wait after a deposit; D2 takes 10 out once unlocked"
        b, chain = vaults.b, run.platform.chain
        leader.fund(d1, usd(100), 0)  # vault A paid D1 and D2 back a little less than they put in (fees, the dust left out)
        leader.fund(d2, usd(40), 0)
        minimum = run.platform.factory.tunables().min_withdrawal
        refused = d1.deposit_refused(b, minimum - 1)
        expect("BelowMinimum" in refused, f"a deposit under the minimum withdrawal ({Usd(minimum)}) reverts BelowMinimum", refused[:60])
        platform_usdc = fee_router.usdc()
        d1.deposit(b, usd(100))
        locked = b.locked_until(d1.address) - chain.time()
        expect(0 < locked <= LOCKUP_B, f"D1's shares are locked for {LOCKUP_B} s from the deposit", f"{locked} s left")
        expect("SharesLocked" in d1.withdraw_refused(b, usd(10)), "a withdrawal within the lock-up reverts SharesLocked")
        expect(fee_router.usdc() - platform_usdc == usd(100) * b.platform_entry_fee_ppm() // 10**6, "the platform got D1's entry fee")
        d2.deposit(b, usd(40))
        expect(router.referrer_of(d2.address).lower() == referrer.address.lower(), "D2 is still referred by R (no code needed)")
        chain.wait_blocks(run.platform.factory.tunables().core_credit_blocks + 1)
        expect("SharesLocked" in d2.withdraw_refused(b, usd(10)), "after coreCreditBlocks the lock-up still holds")
        b.wait_for_unlock(d2.address)
        expect(d2.withdraw_refused(b, usd(10)) == "", "after the lock-up the withdrawal passes")
        payout = d2.withdraw(b, usd(10), settled_by=referrer)
        expect(abs(payout.received - usd(10)) < usd(0.01) and payout.done and payout.fees == 0 and payout.round_fees == 0 and not payout.rounds,
               "after the lock-up D2 takes 10 USDC out: no close fee, no round fee and no closing round without positions", str(payout))

    def lock_token() -> Market:
        """The spot pair of vault B whose token holds the vault's cash (a liquid one, so a round's sale fills)."""
        spots = {m.name: m for m in markets_b if m.kind is MarketKind.SPOT}
        name = next((n for n in LOCK_PREFER if n in spots), None)
        if not name:
            raise ChainError(f"vault B lists none of {LOCK_PREFER}: no liquid spot pair to hold its cash in (its spot pairs: {sorted(spots)})")
        return spots[name]

    @run.step(Step.POSITION)
    def position() -> None:
        "The leader shorts 120 USD of the HYPE perp, longs 12 USD of BTC and buys a spot token with the free USDC but 15"
        b = vaults.b
        fill = leader.trade(b, HYPE, Side.SELL, SHORT_USD)
        expect(fill.filled and b.position(HYPE).size == -fill.size, "the short filled whole", b.position(HYPE))
        fill = leader.trade(b, BTC, Side.BUY, BTC_LONG_USD)
        expect(fill.filled and b.position(BTC).size == fill.size, "the BTC long filled whole", b.position(BTC))
        lev = {m.name: run.platform.core.leverage(b.address, m.perp_index) for m in (HYPE, BTC)}
        run.say(f"  HyperCore margins the perps at {lev}: locked {Usd(b.locked(markets_b))} of a {Usd(b.core_value(markets_b))} account, free {Usd(b.free_cash())}")
        token = lock_token()
        left = do.lock_free_cash(run, b, token, FREE_KEEP)
        expect(usd(10) < left < D1_CLOSE - usd(3), f"the vault's free cash is under the next withdrawal ({Usd(D1_CLOSE)}): it will need a closing round", Usd(left))
        run.record.vaults["B"].extra["lockToken"] = token.name

    def held_lots(vault: Vault) -> dict[str, int]:
        """Every position of vault B in lots (a token's whole lots), by market name."""
        return {p.market.name: (abs(p.lots) if p.market.kind is not MarketKind.SPOT else p.lots) for p in vault.positions(markets_b)}

    def expected_round(vault: Vault, request: Request, pre: tuple[int, int, int, int, int]) -> tuple[tuple[int, int, int], bool]:
        """What the round sent by `request`'s call should close, as the contract sizes it (`_settleQueue`, `_sendRound`):
        after the call's own payments, need = lockedShares × P_out' with P_out' = (supply × P_out − what the payments
        took) / the supply left; shortfall = (need − free cash) × 1.005, free cash the HyperEVM cash after the payments
        plus the free Core USDC; fraction = min(shortfall / (C − free Core USDC), 1). From the chain at the end of the
        block before the request (what the call read: HyperCore as of the block's start), or, when the RPC gives no
        past block, from `pre` = (lockedShares, supply, cash, C, free Core USDC) read just before the request.
        ((fraction, the buffered shortfall, locked), exact)."""
        receipt = request.receipt
        paid = vault.payments_of(receipt)
        out, paid_shares = sum(p.assets + p.fee for p in paid), sum(p.shares for p in paid)
        moved = perf_shares_moved(vault, receipt)
        try:
            block = hex(receipt.block - 1)
            locked0, supply0, cash0 = vault.locked_shares(block), vault.supply(block), vault.cash(block)
            core, core_free = vault.core_value(markets_b, block), vault.core_free(block)
            exact = True
        except ChainError:
            locked0, supply0, cash0, core, core_free = pre
            exact = False
        exit0 = supply0 * request.price // 10**30
        supply1, locked1 = supply0 - paid_shares + moved, locked0 + request.shares - paid_shares
        need = locked1 * (max(exit0 - out, 0) * 10**30 // supply1) // 10**30 if supply1 else 0
        free = cash0 - out + core_free
        short = vault.buffered(max(need - free, 0))
        locked = core - core_free
        run.say(f"  the round's sizing: need {Usd(need)} (lockedShares {Shares(locked1)} at the price after the call's payments), free cash {Usd(free)}, "
                f"shortfall {Usd(max(need - free, 0))} + 0.5% = {Usd(short)} over locked {Usd(locked)} (C less the free Core USDC){'' if exact else ', read before the request'}")
        return (vault.round_fraction(short, locked), short, locked), exact

    def queue_state(vault: Vault) -> tuple[int, int, int, int, int]:
        """(lockedShares, supply, cash on HyperEVM, C, free Core USDC) now."""
        return vault.locked_shares(), vault.supply(), vault.cash(), vault.core_value(markets_b), vault.core_free()

    def record_payout(name: str, payout: Payout) -> None:
        run.record.vaults["B"].extra[name] = {"id": payout.id, "shares": payout.request.shares / 1e18, "estimate": payout.request.estimate / 1e6,
                                              "received": payout.received / 1e6, "fees": payout.fees / 1e6, "roundFees": payout.round_fees / 1e6,
                                              "requestBlock": payout.request.receipt.block, "calls": payout.calls,
                                              "payments": [{"block": p.block, "shares": p.shares / 1e18, "assets": p.assets / 1e6, "fee": p.fee / 1e6,
                                                            "roundFee": p.round_fee / 1e6, "done": p.done} for p in payout.payments],
                                              "rounds": [{"block": r.block, "fraction": r.share, "closedNotional": r.closed_notional / 1e6, "done": r.done} for r in payout.rounds]}

    @run.step(Step.WITHDRAW_CLOSE)
    def withdraw_close() -> None:
        "D1 withdraws 30: the shares are locked, the queue is short, a closing round goes out, and the payment comes in parts as the cash arrives, each at its call's price less the two fees"
        b = vaults.b
        pre, before = queue_state(b), held_lots(b)
        free = pre[2] + pre[4]
        expect(free < D1_CLOSE - usd(3), "the vault's free cash is under the withdrawal: a closing round will be due", f"free {Usd(free)}, locked shares {Shares(pre[0])}")
        request = d1.request_withdrawal(b, D1_CLOSE)
        expect(request.sent and not request.paid_at_once, "the request's call sent a closing round (the queue is short) and could not pay it whole",
               f"{request.rounds[0]}" if request.rounds else "no round")
        w = b.withdrawal(request.id)
        expect(b.locked_shares() == w.unpaid > 0 and b.queued() == [w] and abs(b.need() - w.unpaid * b.quote().withdrawal // 10**30) <= 1,
               "the shares wait in the queue: need = lockedShares × P_out", f"{Shares(b.locked_shares())}, need {Usd(b.need())}")
        payout = d1.settle(b, [request], settled_by=referrer)[0]
        later = [p for p in payout.payments if p.block > request.receipt.block]
        expect(payout.done and len(payout.payments) >= 2 and len(later) >= 1,
               "D1 was paid in parts as the cash came (the USDC asked from HyperCore lands a block later; the round's proceeds the call after)",
               f"{len(payout.payments)} payment(s) in blocks {[p.block for p in payout.payments]}, the request in {request.receipt.block}")
        expect(all(p.round_fee > 0 for p in later) and all(p.round_fee == 0 for p in request.payments),
               "every part paid after the round pays the round fee; a part paid in the request's own call (before its round) pays none",
               f"round fees {[Usd(p.round_fee) for p in payout.payments]}")
        do.round_check(run, b, markets_b, list(payout.rounds), before, *expected_round(b, request, pre))
        expect(b.locked_shares() == 0 and not b.queued() and b.need() == 0, "nothing waits in the queue any more")
        record_payout("withdrawClose", payout)

    @run.step(Step.TWO_LEAVERS)
    def two_leavers() -> None:
        "D1 (20) and D2 (20) withdraw back to back: both locked at once, paid in request order, each part at its paying call's price"
        b = vaults.b
        pre = queue_state(b)
        shares2 = b.shares_for(D2_LEAVE)  # read before D1's request, so that D2's is mined right after it
        first = d1.request_withdrawal(b, D1_LEAVE)
        second = d2.request_withdrawal(b, shares=shares2)
        w1, w2 = b.withdrawal(first.id), b.withdrawal(second.id)
        expect(second.id == first.id + 1 and w2.shares == second.shares and w2.requested_block == second.receipt.block
               and b.locked_shares() == w1.unpaid + w2.unpaid and (w1.paid or b.pay_head() == first.id),
               "D2's request was accepted at once: its shares locked behind D1's, the queue's head still D1's",
               f"locked {Shares(w1.unpaid)} (D1) + {Shares(w2.unpaid)} (D2), head {b.pay_head()}")
        note(f"D1's call {'sent a closing round' if first.sent else 'sent no round'} (free cash before: {Usd(pre[2] + pre[4])}); D2's call "
             f"{'sent one too' if second.sent else 'sent none: within the credit window of the last one, or nothing short'}"
             + (f"; D2's call paid D1 {Usd(sum(p.assets for p in b.payments_of(second.receipt) if p.id == first.id))} from the cash that had landed"
                if any(p.id == first.id for p in b.payments_of(second.receipt)) else ""))
        if not w1.paid:
            refused = leader.order_refused(b, leader.order(b, HYPE, Side.SELL, 12))
            note("an opening order on HYPE while the queue is owed: " + (f"refused ({refused[:40]})" if refused else "accepted (the free USDC covers the queue)"))
        p1, p2 = d1.settle(b, [first, second], settled_by=referrer)
        expect(p1.done and p2.done, "both paid whole, every part at the exit price of its paying call less the two fees",
               f"D1 {Usd(p1.received)} in {len(p1.payments)} payment(s); D2 {Usd(p2.received)} in {len(p2.payments)}")
        last1, first2 = p1.payments[-1], p2.payments[0]
        expect((last1.block, last1.index) < (first2.block, first2.index), "FIFO: D1's last payment came before D2's first (an earlier block, or earlier in the same block)",
               f"blocks {last1.block} and {first2.block}")
        note(f"{len(p2.rounds)} closing round(s) in all: " + "; ".join(f"block {r.block} {r.share * 100:.3f}%" for r in p2.rounds))
        expect(b.locked_shares() == 0 and not b.queued(), "nothing waits in the queue any more")
        record_payout("twoLeavers.D1", p1)
        record_payout("twoLeavers.D2", p2)

    @run.step(Step.ROUND_SIZE)
    def round_size() -> None:
        "D1 withdraws 15, short of cash: the round's fraction is the need beyond the free cash, plus 0.5%, over what closing everything would free; no market falls by more"
        b = vaults.b
        token = lock_token()
        left = do.lock_free_cash(run, b, token, usd(3))
        expect(left < D1_ROUND - usd(3), "the vault's free cash is under the withdrawal: a closing round will be due", Usd(left))
        pre, before = queue_state(b), held_lots(b)
        request = d1.request_withdrawal(b, D1_ROUND)
        expect(request.sent, "the request's call sent a closing round", f"{request.rounds[0]}" if request.rounds else "no round")
        payout = d1.settle(b, [request], settled_by=referrer)[0]
        expect(payout.done, "paid whole, every part at its paying call's price", str(payout))
        do.round_check(run, b, markets_b, list(payout.rounds), before, *expected_round(b, request, pre))
        record_payout("roundSize", payout)

    @run.step(Step.LEADER_REDUCE)
    def leader_reduce() -> None:
        "D1 withdraws 15 and a round goes out; meanwhile the leader's reduce-only order on the HYPE short goes through; D1 is paid at the price of the moment"
        b = vaults.b
        token = lock_token()
        left = do.lock_free_cash(run, b, token, usd(3))
        expect(left < D1_REDUCE - usd(3), "the vault's free cash is under the withdrawal: a closing round will be due", Usd(left))
        short_before = abs(b.position(HYPE).size)
        request = d1.request_withdrawal(b, D1_REDUCE)
        expect(request.sent, "the request's call sent a closing round", f"{request.rounds[0]}" if request.rounds else "no round")
        # The leader keeps trading while the round's closes land: a closing order is never refused for the queue
        # (QueueOwed is for opening orders), and no market is held for a round (there is no MarketBusy any more).
        cut = leader.order(b, HYPE, Side.BUY, 12, reduce_only=True)
        refused = leader.order_refused(b, cut)
        expect(refused == "", "a reduce-only order on HYPE is accepted while the round is out on it", refused[:60] or "accepted")
        fill = leader.place(b, cut)
        expect(fill.filled, "the reduce-only order on HYPE went through and filled", fill)
        refused = leader.order_refused(b, leader.order(b, ETH, Side.BUY, 12))
        expect(refused == "" or "QueueOwed" in refused, "an opening order on another market passes, or is refused QueueOwed while the queue's USDC is on its way",
               refused[:60] or "passes")
        payout = d1.settle(b, [request], settled_by=referrer)[0]
        expect(payout.done, "D1 was paid whole at the price of each paying call, whatever the leader did meanwhile", str(payout))
        closed = short_before - abs(b.position(HYPE).size)
        expect(closed >= fill.size - 1.5 / 10**HYPE.sz_decimals, "the short fell by the leader's own close at least (plus the round's slice)",
               f"{closed:g} HYPE; the leader closed {fill.size:g}")
        expect(b.locked_shares() == 0, "nothing waits in the queue any more")
        record_payout("leaderReduce", payout)

    @run.step(Step.FREE_CASH)
    def free_cash() -> None:
        "The leader brings 12 USDC to HyperEVM; D1 withdraws 11, paid at once in its own call: the platform's close fee only, no round, no round fee"
        b = vaults.b
        token = lock_token()
        # Cash for the queue the leader's way: sell a little of the token, move the spot USDC to the perp account and
        # withdrawFromCore it to HyperEVM (a block later each).
        sold = leader.place(b, leader.order(b, token, Side.SELL, lots=run.pricer.lots_for(token, 14)))
        expect(sold.filled, f"{token.name}: sold about 14 USD of it for the cash", sold)
        expect(poll(lambda: b.spot_usdc() >= BRING + usd(1)), "the sale's USDC is on the spot account", Usd(b.spot_usdc()))
        b.move_usdc(leader.account, b.spot_usdc() - usd(0.5), to_perp=True)
        expect(poll(lambda: run.platform.core.withdrawable(b.address) >= BRING), "the USDC is free perp margin", Usd(run.platform.core.withdrawable(b.address)))
        cash = leader.bring_cash(b, BRING)
        expect(cash >= BRING and b.locked_shares() == 0, f"the leader brought {Usd(BRING)} to HyperEVM: the vault's cash covers the next withdrawal, nothing is queued", Usd(cash))
        request = d1.request_withdrawal(b, D1_FREE)
        expect(request.paid_at_once and not request.sent, "paid whole in the request's own call from the free cash; no closing round",
               f"{Usd(request.paid_in_call)} in {len(request.payments)} payment(s)")
        payout = d1.settle(b, [request], settled_by=referrer)[0]
        p = payout.payment
        expect(payout.calls == 0 and len(payout.payments) == 1 and p.done, "one payment, no processWithdrawal call", str(payout))
        expect(p.fee > 0 and p.round_fee == 0, "the platform's close fee only (positions are open): no round fee, no round went out at or after the request",
               f"fee {Usd(p.fee)}, round fee {Usd(p.round_fee)}")
        expect(p.assets >= request.min_assets, "minAssets respected (it applies to a request paid whole in its own call)", f"{Usd(p.assets)} for a floor of {Usd(request.min_assets)}")
        expect(b.cash() < BRING, "the payment came out of the cash the leader brought", Usd(b.cash()))
        record_payout("freeCash", payout)

    @run.step(Step.FULL_EXIT)
    def full_exit() -> None:
        "D1 withdraws everything: paid at the exit price of each paying call less the two fees"
        b = vaults.b
        if b.balance_of(d1.address) == 0:
            note("D1 left vault B in an earlier attempt of this step (see run_v3.log for its checks); nothing to do again")
            return
        worth = b.balance_of(d1.address) * b.quote().withdrawal // 10**30
        payout = d1.withdraw(b, shares=b.balance_of(d1.address), settled_by=referrer)
        expect(b.balance_of(d1.address) == 0, "D1 has no shares left")
        expect(payout.done and payout.received <= worth and payout.received >= worth * 97 // 100,
               "paid its shares at the exit price of the paying call(s) less the two fees (within 3% of the estimate at the request: the rounds' costs are everyone's pro rata)",
               f"{Usd(payout.received)} of {Usd(worth)}, fees {Usd(payout.fees)}, round fees {Usd(payout.round_fees)}")
        note(f"{len(payout.rounds)} closing round(s): " + ("; ".join(str(r) for r in payout.rounds) or "the free cash covered it"))
        record_payout("fullExit", payout)

    @run.step(Step.MARKETS_B)
    def markets_b_loop() -> None:
        "Every perp and the rest of the spot pairs on vault B: open about 12 USD, check, close"
        b = vaults.b
        # The position step parked the vault's free cash in the lock token so the withdrawals needed rounds; sell it
        # back and move the USDC to the perp account, where the market loop takes its margin and its spot buys from.
        token = lock_token()
        lots = held_lots(b).get(token.name, 0)
        if lots > 0:
            sold = leader.place(b, leader.order(b, token, Side.SELL, lots=lots))
            expect(sold.filled, f"{token.name}: the vault's {lots} lots sold back to USDC for the market loop", sold)
            expect(poll(lambda: b.spot_usdc() > usd(5)), "the sale's USDC is on the spot account", Usd(b.spot_usdc()))
        if b.spot_usdc() > usd(1):
            b.move_usdc(leader.account, b.spot_usdc() - usd(0.5), to_perp=True)
            expect(poll(lambda: run.platform.core.withdrawable(b.address) > usd(20)), "the USDC is free perp margin", Usd(run.platform.core.withdrawable(b.address)))
        do.every_market(run, b, markets_b)

    @run.step(Step.STOP_B)
    def stop_b() -> None:
        "Vault B is stopped with the HYPE short, three perps and a resting order; distribute pays everyone"
        do.stop_with_positions_and_distribute(run, "B", vaults.b, [BTC, ETH, SOL])

    @run.step(Step.CLOSEOUT)
    def closeout() -> None:
        "R claims its referral balances; D1, D2 and R send everything back to the leader"
        referrer.claim_referral_balances()
        for p in (d1, d2, referrer):
            p.send_everything_to(leader)
        end = leader.balances()
        run.record.meta["end"] = {"usdc": end.usdc, "hype": end.hype}
        start = run.record.meta.get("start", run.record.meta["end"])
        run.say(f"  W1 ends with {Usd(end.usdc)} and {end.hype / 1e18:.6f} HYPE; the run cost {Usd(start['usdc'] - end.usdc)} and {(start['hype'] - end.hype) / 1e18:.6f} HYPE")
        expect(all(p.usdc() == 0 for p in (d1, d2, referrer)), "D1, D2 and R are empty")


# ---------------------------------------------------------------- the command line


def markets_snapshot() -> None:
    """markets_v3.json from the public info API: the allowlist's spot pairs with their tokens' decimals and oracle
    perps, the four main perps, and the most traded perp of each allowed HIP-3 dex. Public data only."""
    import urllib.request

    from openvaults.abi import CONTRACTS
    from openvaults.types import HIP3_ASSET_OFFSET

    def info(body: dict) -> Any:
        request = urllib.request.Request(MAINNET_INFO, json.dumps(body).encode(), {"Content-Type": "application/json", "User-Agent": "curl/8"})
        with urllib.request.urlopen(request, timeout=20) as r:
            return json.load(r)

    with open(os.path.join(CONTRACTS, "script/allowlist/mainnet.json")) as f:
        allow = json.load(f)
    spot_meta, meta, mids = info({"type": "spotMeta"}), info({"type": "meta"}), info({"type": "allMids"})
    tokens = {t["index"]: t for t in spot_meta["tokens"]}
    pairs = {u["index"]: u for u in spot_meta["universe"]}
    perp_meta = dict(enumerate(meta["universe"]))
    perps = {}
    for coin in ("BTC", "ETH", "SOL", "HYPE"):
        i = next(i for i, p in perp_meta.items() if p["name"] == coin)
        perps[coin] = {"asset": i, "szDecimals": perp_meta[i]["szDecimals"], "mid": float(mids[coin])}
    spots = []
    for s in allow["spots"]:
        pair, token, oracle = pairs[s["spotIndex"]], tokens[pairs[s["spotIndex"]]["tokens"][0]], perp_meta[s["oraclePerp"]]
        mid = mids.get(pair["name"]) or mids.get(token["name"])
        spots.append({"pair": s["pair"], "spotIndex": s["spotIndex"], "token": token["index"], "szDecimals": token["szDecimals"],
                      "weiDecimals": token["weiDecimals"], "oraclePerp": s["oraclePerp"], "oracleName": oracle["name"],
                      "oracleSzDecimals": oracle["szDecimals"], "mid": float(mid) if mid else None, "oracleMid": float(mids[oracle["name"]])})
    dexes = info({"type": "perpDexs"})
    hip3 = []
    for d in allow["hip3Dexes"]:
        name = dexes[d["dex"]]["name"]
        universe, ctxs = info({"type": "metaAndAssetCtxs", "dex": name})
        volume, i, u, c = max((float(c["dayNtlVlm"]), i, u, c) for i, (u, c) in enumerate(zip(universe["universe"], ctxs)) if not u.get("isDelisted"))
        hip3.append({"dex": d["dex"], "name": name, "index": i, "asset": HIP3_ASSET_OFFSET + d["dex"] * 10_000 + i, "coin": u["name"],
                     "szDecimals": u["szDecimals"], "maxLeverage": u["maxLeverage"], "mid": float(c["markPx"]), "oracle": float(c["oraclePx"]),
                     "dayVolumeUsd": round(volume)})
    snapshot = {"takenAt": time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime()), "hypeUsd": float(mids["HYPE"]), "perps": perps, "spots": spots, "hip3": hip3}
    with open(MARKETS_FILE, "w") as f:
        json.dump(snapshot, f, indent=1)
    print(f"{MARKETS_FILE}: {len(spots)} spot pairs, {len(perps)} perps, HIP-3 {', '.join(h['coin'] for h in hip3)}")


def setup(run: Run) -> None:
    """D1, D2 and R as keystores with a random password beside them; the run file; the budget."""
    if run.local:
        sys.exit("locally local.py makes the wallets: python3 run_v3.py --local run")
    for who in ("D1", "D2", "R"):
        account = new_keystore(RUN_HOME, who.lower())
        run.record.wallets[who] = account.address
    run.connect(need_leader=False)
    run.record.meta.update(leaderKeystore=run.flag("--leader") or os.environ.get("LEADER_KEYSTORE"), factory=run.platform.deployments.factory,
                           startedAt=time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime()))
    run.platform_check()
    do.print_budget(run, do.budget(run, GIVE, SEED, RESERVE_USDC, RESERVE_HYPE, CLOSE_FEE_BPS), GIVE, SEED, RESERVE_USDC, RESERVE_HYPE)
    run.save()
    run.say(f"\nThe wallets are in {RUN_HOME}, the run file is {run.file}.")
    run.say(f"Send W1 {run.leader.address} the USDC and HYPE above on HyperEVM (chain 999), then: python3 run_v3.py run --leader {run.record.meta['leaderKeystore']}")


def main() -> None:
    args = sys.argv[1:]
    command, skip = None, False
    for a in args:
        if skip or a.startswith("-"):
            skip = a in ("--leader", "--password-file", "--skip", "--rpc", "--run", "--deployment")
            continue
        command = a
        break
    if command == "markets":
        return markets_snapshot()
    if command not in ("setup", "budget", "run", "step", "status", "export"):
        sys.exit(__doc__)
    if not os.path.exists(MARKETS_FILE):
        sys.exit(f"{MARKETS_FILE} is missing: python3 run_v3.py markets")
    run = Run(args)
    try:
        if command == "setup":
            run.connect(need_leader=True)
            return setup(run)
        run.connect(need_leader=command in ("run", "step"))
        if command == "budget":
            return do.print_budget(run, do.budget(run, GIVE, SEED, RESERVE_USDC, RESERVE_HYPE, CLOSE_FEE_BPS), GIVE, SEED, RESERVE_USDC, RESERVE_HYPE)
        if command == "status":
            return run.status()
        if command == "export":
            run.export()
            return None
        run.platform_check()
        if command == "run" and Step.FUND.value not in run.record.steps:
            do.print_budget(run, do.budget(run, GIVE, SEED, RESERVE_USDC, RESERVE_HYPE, CLOSE_FEE_BPS), GIVE, SEED, RESERVE_USDC, RESERVE_HYPE)
        scenario(run)
        if command == "run":
            run.say("\nThe run is over. python3 run_v3.py export writes docs/mainnet-runs/<date>.md from the run file.")
    except ChainError as e:
        run.say(f"STOPPED: {e}")
        sys.exit(1)
    return None


if __name__ == "__main__":
    main()
