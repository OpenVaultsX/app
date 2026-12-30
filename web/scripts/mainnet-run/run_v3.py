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
file alone; the script refuses a platform that is not the vault model it is written for (Model A, docs/SECURITY_REVIEW.md).
"""
from __future__ import annotations

import json
import os
import secrets
import sys
import time
from typing import Any

sys.path.insert(0, os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")))

from openvaults import MIN_ORDER_USD, Band, ChainError, Market, MarketKind, Mode, Payout, Resolved, Side, Vault, VaultParams, hype, usd  # noqa: E402
from openvaults.core import MAINNET_INFO  # noqa: E402
from openvaults.units import Percent, Shares, Usd  # noqa: E402
from openvaults.wallets import new_keystore  # noqa: E402

import v3_checks as do  # noqa: E402
from v3_rules import trading_fee_rule  # noqa: E402
from v3_run import MARKETS_FILE, RUN_HOME, Run, Step  # noqa: E402

# Naming: every vault the run creates is a test vault, told apart by this prefix (docs/MAINNET_RUN.md 10.1).
TECH_PREFIX = "_"
SEED = usd(100)  # the factory's minimum
# What W1 gives the others (USDC, HYPE for gas) up front; the scenario puts D1 30 then 100 in, D2 about 37 then 40.
GIVE = {"D1": (usd(100), hype(0.01)), "D2": (usd(40), hype(0.01)), "R": (0, hype(0.01))}
RESERVE_USDC, RESERVE_HYPE = usd(10), hype(0.03)
MIN_LEADER_A, LOCKUP_B = 6000, 90  # vault A keeps W1 at 60% of the vault at least; B has a 90-second lock-up
ATTACK_SIZE = 2.0  # a reduce-only order worth this many NAVs, with no position
# Vault B's positions: the HYPE short every withdrawal closes its share of, sized so that each leaver's slice stays
# above HyperCore's 10 USD minimum (D1 40 of about 230: 21 USD; D1 25 and D2 20 of about 190: 13 and 12; D1 25 of
# about 145: 13), and a small BTC long whose slice (about 2 USD) is charged but never sent.
SHORT_USD, BTC_LONG_USD = 120, 12
D1_CLOSE, D1_LEAVE, D2_LEAVE = usd(40), usd(25), usd(20)
LOCAL_SPREAD_BPS, LOCAL_DEPTH_LOTS = 50, 10  # the model's book for the 10-bps request, and for the partial fill
MARKETS = __import__("openvaults").load_markets(MARKETS_FILE) if os.path.exists(MARKETS_FILE) else {}
BTC, ETH, SOL, HYPE = (MARKETS.get(c) for c in ("BTC", "ETH", "SOL", "HYPE"))
HYPE_USDC = MARKETS.get("HYPE/USDC")


def HYPE_USDC_PRICE(run: Run) -> float:  # noqa: N802
    """HYPE's oracle price in USD."""
    assert HYPE
    return run.platform.pricer.prices(HYPE)[0] / 1e8


def test_vault(name: str, symbol: str, markets: list[Market], min_leader_bps: int = 0, lockup: int = 0) -> VaultParams:
    """A public vault with a 10% performance fee, no entry or close fee, the drawdown stop off, a 1% close band, the
    widest price band (2%), an order up to the whole NAV (so the order cap never binds the fee) and a 3x exposure cap."""
    return VaultParams(TECH_PREFIX + name, TECH_PREFIX + symbol, Mode.PUBLIC, tuple(markets), min_leader_share_bps=min_leader_bps, lockup_seconds=lockup)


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
        b = do.budget(run, GIVE, SEED, RESERVE_USDC, RESERVE_HYPE)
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
        expect(abs(payout.received - usd(16)) < usd(0.01), "D2 received 16 USDC from a vault without positions", Usd(payout.received))
        expect(payout.request.charge == 0 and payout.as_quoted, "nothing to close: no closing charge, resolved in the request's call, paid as quoted",
               f"{payout.resolution}, {payout.calls} processWithdrawal call(s) until the USDC asked from HyperCore landed")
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
        # D1's share of the dust is under 10 USD: charged (band + fees on a few cents) but not sent, so nothing waits.
        expect(a.balance_of(d1.address) == 0 and payout.as_quoted and abs(payout.received - worth) <= worth // 500 + 1,
               "D1 left whole, paid what the price said less the charge on its share of the dust",
               f"{Usd(payout.received)} of {Usd(worth)}, charge {Usd(payout.request.charge)} on {Usd(payout.request.close_notional)}")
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
        refused = d2.withdraw_refused(b, usd(10), band=5)
        expect("SlippageOutOfBounds" in refused or "SharesLocked" in refused, "a band under 10 bps reverts SlippageOutOfBounds (once the lock-up is over)", refused[:60])
        b.wait_for_unlock(d2.address)
        refused = d2.withdraw_refused(b, usd(10), band=5)
        expect("SlippageOutOfBounds" in refused, "a band under 10 bps reverts SlippageOutOfBounds", refused[:60])
        refused = d2.withdraw_refused(b, usd(10), band=501)
        expect("SlippageOutOfBounds" in refused, "a band over 500 bps reverts SlippageOutOfBounds", refused[:60])
        payout = d2.withdraw(b, usd(10), settled_by=referrer)
        expect(abs(payout.received - usd(10)) < usd(0.01) and payout.as_quoted, "after the lock-up D2 takes 10 USDC out, no closing charge without positions",
               f"{Usd(payout.received)}, {payout.resolution}")

    @run.step(Step.POSITION)
    def position() -> None:
        "The leader shorts 120 USD of the HYPE perp and longs 12 USD of BTC"
        b = vaults.b
        fill = leader.trade(b, HYPE, Side.SELL, SHORT_USD)
        expect(fill.filled and b.position(HYPE).size == -fill.size, "the short filled whole", b.position(HYPE))
        fill = leader.trade(b, BTC, Side.BUY, BTC_LONG_USD)
        expect(fill.filled and b.position(BTC).size == fill.size, "the BTC long filled whole", b.position(BTC))

    def share_of_short(vault: Vault, amount: int) -> tuple[float, int]:
        """(HYPE of the short a withdrawal of `amount` closes, the USD of that slice) at the live prices, before fees."""
        short = abs(vault.position(HYPE).size)
        part = short * amount / vault.nav()
        return part, usd(part * HYPE_USDC_PRICE(run))

    def record_payout(name: str, payout: Payout) -> None:
        r = payout.resolution
        run.record.vaults["B"].extra[name] = {"id": payout.id, "band": payout.request.band_bps, "charge": payout.request.charge, "owed": payout.request.assets,
                                              "closeNotional": payout.request.close_notional, "filledBps": r.filled_bps, "paid": r.assets,
                                              "sharesReturned": r.shares_returned, "reason": r.reason.name, "received": payout.received, "calls": payout.calls}

    @run.step(Step.WITHDRAW_CLOSE)
    def withdraw_close() -> None:
        "D1 withdraws 40 at the Auto band: its share of the short is closed and paid as quoted; while the close settles, W1's reduce-only order goes through"
        b = vaults.b
        short_before = abs(b.position(HYPE).size)
        share, slice_usd = share_of_short(b, D1_CLOSE)
        btc_slice = usd(abs(b.position(BTC).size) * run.platform.pricer.prices(BTC)[1] / 1e8 * D1_CLOSE / b.nav())
        expect(slice_usd >= MIN_ORDER_USD > btc_slice, "D1's slice of the short reaches the 10 USD minimum, its slice of the BTC long does not",
               f"{Usd(slice_usd)} and {Usd(btc_slice)}")
        request = d1.request_withdrawal(b, D1_CLOSE, band=Band.AUTO)
        expect(request.sent and MIN_ORDER_USD <= request.closed_notional < request.close_notional,
               "the request sent its one closing round in the same call: the HYPE slice, not the BTC slice (charged all the same)",
               f"sent {Usd(request.closed_notional)} of {Usd(request.close_notional)} charged")
        expect(b.pending_burned() == request.shares and b.total_owed() == request.assets, "pendingBurned and totalOwed hold the request",
               f"{Shares(b.pending_burned())}, {Usd(b.total_owed())}")
        # The leader keeps trading while the leaver's close settles: a reduce-only order is never refused for the
        # queue's USDC (QueueOwed), and a closing order on the very market the close is out on goes through, its fill
        # attributed to the leaver first. (The review-11 build refused orders on that market with MarketBusy; the
        # platform that does is noted and the reduce-only order goes out on BTC instead.)
        cut = leader.order(b, HYPE, Side.BUY, 12, reduce_only=True)
        refused = leader.order_refused(b, cut)
        leader_closed = 0.0
        if "MarketBusy" in refused:
            note("this platform refuses the leader's orders on a market whose close is out and unread (review 11, MarketBusy); the reduce-only order goes out on BTC")
        else:
            expect(refused == "", "a reduce-only order on HYPE is accepted while D1's close settles on it", refused[:60] or "accepted")
            fill = leader.place(b, cut)
            expect(fill.filled, "the reduce-only order on HYPE went through and filled", fill)
            leader_closed = fill.size
        refused = leader.order_refused(b, leader.order(b, ETH, Side.BUY, 12))
        expect(refused == "" or "QueueOwed" in refused, "an opening order on another market passes (or QueueOwed while the queue's USDC is on its way)", refused[:60] or "passes")
        closed = leader.close(b, BTC)
        expect(closed.filled and b.position(BTC).lots == 0, "a reduce-only order on BTC goes through while D1's close settles", closed)
        payout = d1.settle(b, [request], settled_by=referrer)[0]
        r = payout.resolution
        expect(payout.received == r.assets, f"D1 paid for the part of its close that filled: {r}", f"{Usd(payout.received)} of {Usd(request.assets)} owed")
        if r.filled:
            expect(payout.as_quoted, "the close filled within the Auto band: paid as quoted, no shares back", Usd(payout.received))
        else:
            note(f"the close {r}: the leaver's resolution depends on the live book and on what the leader's own order took of it; "
                 f"{Shares(r.shares_returned)} went back to D1")
        closed_hype = short_before - abs(b.position(HYPE).size)
        want = share * r.filled_bps / 10_000 + leader_closed
        expect(abs(closed_hype - want) <= 1.5 / 10**HYPE.sz_decimals, "the short fell by the filled part of D1's share plus the leader's own close, to the lot",
               f"{closed_hype:g} of about {want:.3f} HYPE")
        expect(b.pending_burned() == 0 and b.total_owed() == 0, "pendingBurned and totalOwed are back to 0")
        record_payout("withdrawClose", payout)

    @run.step(Step.TWO_LEAVERS)
    def two_leavers() -> None:
        "D1 (25) and D2 (20) withdraw back to back: D2's closes wait for D1's to resolve, then go out; each paid as quoted"
        b, chain = vaults.b, run.platform.chain
        for who, amount in ((d1, D1_LEAVE), (d2, D2_LEAVE)):
            expect(share_of_short(b, amount)[1] >= MIN_ORDER_USD, f"{who.name}'s slice of the short reaches the 10 USD minimum", Usd(share_of_short(b, amount)[1]))
        # D2's band and shares are read before D1's request, so that D2's request is mined within coreCreditBlocks of
        # D1's closes (the Auto band reads every market's position) and the queue can be seen waiting.
        band2, shares2 = d2.band_bps(b, (), Band.AUTO), b.shares_for(D2_LEAVE)
        first = d1.request_withdrawal(b, D1_LEAVE, band=Band.AUTO)
        second = d2.request_withdrawal(b, shares=shares2, band=band2)
        w1, w2 = b.withdrawal(first.id), b.withdrawal(second.id)
        if w2.waiting and not w1.resolved:
            expect(not second.sent and w2.closes, "D2's request was accepted at once (shares burned, charge fixed) but its closes wait for D1's to resolve",
                   f"D1 sent {Usd(first.closed_notional)}, D2 sent nothing yet")
            refused = leader.order_refused(b, leader.order(b, HYPE, Side.SELL, 12))
            note("an opening order on HYPE meanwhile: " + (f"refused ({refused[:40]})" if refused else "accepted: the leader keeps trading while the closes settle"))
        else:
            note(f"D1's closes had landed before D2's request was mined ({chain.block_number() - first.receipt.block} blocks later): D2's call resolved D1 "
                 f"and sent its own round at once; the queue was not seen waiting")
        payouts = d1.settle(b, [first, second], settled_by=referrer)
        p1, p2 = payouts
        expect(p1.as_quoted and p2.as_quoted, "both paid as quoted", f"D1 {p1.resolution}, {Usd(p1.received)}; D2 {p2.resolution}, {Usd(p2.received)}")
        expect(p2.resolution.block > p1.resolution.block, "D2 resolved after D1, in request order", f"blocks {p1.resolution.block} then {p2.resolution.block}")
        expect(b.withdrawal(second.id).sent_block > first.receipt.block, "D2's closes went out after D1's request", f"block {b.withdrawal(second.id).sent_block}")
        expect(b.pending_burned() == 0 and b.total_owed() == 0, "nothing pending, nothing owed")
        record_payout("twoLeavers.D1", p1)
        record_payout("twoLeavers.D2", p2)

    @run.step(Step.NARROW_BAND)
    def narrow_band() -> None:
        "D1 withdraws 25 with the narrowest band (10 bps): cancelled with the shares back when the book is further than that, else filled"
        b = vaults.b
        before = b.balance_of(d1.address)
        expect(share_of_short(b, D1_LEAVE)[1] >= MIN_ORDER_USD, "D1's slice of the short reaches the 10 USD minimum", Usd(share_of_short(b, D1_LEAVE)[1]))
        if run.local:
            do.local_model("spread", HYPE.perp_index, LOCAL_SPREAD_BPS)  # the model's book 50 bps either side: a 10-bps close cannot cross it
        try:
            payout = d1.withdraw(b, D1_LEAVE, band=Band.NARROWEST, settled_by=referrer)
        finally:
            if run.local:
                do.local_model("spread", HYPE.perp_index, 3)
        r = payout.resolution
        expect(payout.request.band_bps == 10 and payout.request.sent, "the request went out at 10 bps with its close", f"band {payout.request.band_bps} bps")
        if r.cancelled:
            expect(r.assets == 0 and payout.received == 0 and b.balance_of(d1.address) == before
                   and r.shares_returned == payout.request.shares + b.withdrawal(payout.id).fee_shares,
                   "the close did not fill within 10 bps: cancelled, every share (burned and fee) back, nothing paid and nothing charged",
                   f"{Shares(r.shares_returned)} back, D1 holds {Shares(b.balance_of(d1.address))} as before")
            note("on mainnet this outcome depends on the live book: the close is a reduce-only IOC at min(mark, oracle) + 10 bps for a short; it is cancelled "
                 "when the ask sits further than that, filled when it does not. Locally the model's book was set 50 bps away, so the cancel is certain")
        elif r.filled:
            expect(payout.as_quoted and b.balance_of(d1.address) < before, "the close filled within 10 bps: paid as quoted", Usd(payout.received))
            note("the live book was within 10 bps of the reference at the fill: the narrow band filled. The cancelled path is covered by the local run")
        else:
            expect(b.balance_of(d1.address) == before - payout.request.shares + r.shares_returned, "a partial fill: paid for the part that filled, the rest of the shares back",
                   f"{r}, {Usd(payout.received)}")
        record_payout("narrowBand", payout)

    @run.step(Step.PARTIAL_CLOSE)
    def partial_close() -> None:
        "Locally: the book fills 10 lots of D1's 25 USD close; paid for that part, the rest of the shares back. On mainnet this cannot be forced: not run"
        b = vaults.b
        if not run.local:
            note("a partly filled close cannot be produced on mainnet without taking the other side of the book: covered by the local run only "
                 "(local.py depth); the resolution arithmetic is checked on every withdrawal all the same (v3_rules.check_payout)")
            return
        before, short = b.balance_of(d1.address), abs(b.position(HYPE).size)
        share, slice_usd = share_of_short(b, D1_LEAVE)
        expect(slice_usd >= MIN_ORDER_USD and share * 10**HYPE.sz_decimals > LOCAL_DEPTH_LOTS, "the slice is above the minimum and more than the book's depth",
               f"{share:.3f} HYPE against {LOCAL_DEPTH_LOTS} lots")
        do.local_model("depth", HYPE.perp_index, LOCAL_DEPTH_LOTS)
        try:
            payout = d1.withdraw(b, D1_LEAVE, band=Band.AUTO, settled_by=referrer)
        finally:
            do.local_model("depth", HYPE.perp_index, 0)
        r = payout.resolution
        expect(r.partial and r.reason is Resolved.UNFILLED, "the close filled in part", str(r))
        expect(abs(short - abs(b.position(HYPE).size) - LOCAL_DEPTH_LOTS / 10**HYPE.sz_decimals) < 1e-9, "the short fell by the 10 lots the book filled", b.position(HYPE))
        expect(b.balance_of(d1.address) == before - payout.request.shares + r.shares_returned and payout.received == r.assets,
               "D1 got the unfilled part's shares back and the filled part's USDC", f"{Shares(r.shares_returned)} back, {Usd(payout.received)} of {Usd(payout.request.assets)}")
        record_payout("partialClose", payout)

    @run.step(Step.FULL_EXIT)
    def full_exit() -> None:
        "D1 withdraws everything at the Auto band"
        b = vaults.b
        if b.balance_of(d1.address) == 0:
            note("D1 left vault B in an earlier attempt of this step (see run_v3.log for its checks); nothing to do again")
            return
        short, worth = abs(b.position(HYPE).size), b.balance_of(d1.address) * b.quote().withdrawal // 10**30
        _, slice_usd = share_of_short(b, worth)
        payout = d1.withdraw(b, shares=b.balance_of(d1.address), settled_by=referrer)
        r = payout.resolution
        expect(b.balance_of(d1.address) == r.shares_returned, "D1 has no shares left but what a cancelled part returned", Shares(b.balance_of(d1.address)))
        expect(payout.received == r.assets and payout.received <= worth and (not r.filled or payout.received >= worth * 94 // 100),
               "paid its shares' value less the fixed charge, for the filled part", f"{Usd(payout.received)} of {Usd(worth)}, {r}")
        if slice_usd >= MIN_ORDER_USD:
            expect(payout.request.sent and (abs(b.position(HYPE).size) < short or r.cancelled), "its share of the short was closed (or the close cancelled)",
                   f"{b.position(HYPE)} after {short:g}")
        else:
            note(f"D1's share of the short was worth {Usd(slice_usd)}, under HyperCore's 10 USD minimum: charged, not sent, resolved at once "
                 f"(position {b.position(HYPE)} after {short:g})")
        record_payout("fullExit", payout)

    @run.step(Step.MARKETS_B)
    def markets_b_loop() -> None:
        "Every perp and the rest of the spot pairs on vault B: open about 12 USD, check, close"
        do.every_market(run, vaults.b, markets_b)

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
    do.print_budget(run, do.budget(run, GIVE, SEED, RESERVE_USDC, RESERVE_HYPE), GIVE, SEED, RESERVE_USDC, RESERVE_HYPE)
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
            return do.print_budget(run, do.budget(run, GIVE, SEED, RESERVE_USDC, RESERVE_HYPE), GIVE, SEED, RESERVE_USDC, RESERVE_HYPE)
        if command == "status":
            return run.status()
        if command == "export":
            run.export()
            return None
        run.platform_check()
        if command == "run" and Step.FUND.value not in run.record.steps:
            do.print_budget(run, do.budget(run, GIVE, SEED, RESERVE_USDC, RESERVE_HYPE), GIVE, SEED, RESERVE_USDC, RESERVE_HYPE)
        scenario(run)
        if command == "run":
            run.say("\nThe run is over. python3 run_v3.py export writes docs/mainnet-runs/<date>.md from the run file.")
    except ChainError as e:
        run.say(f"STOPPED: {e}")
        sys.exit(1)
    return None


if __name__ == "__main__":
    main()
