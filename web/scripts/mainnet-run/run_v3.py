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

The leader keystore name also comes from LEADER_KEYSTORE. Nothing of the leader is written anywhere; D1, D2 and R are
fresh wallets whose keystores stay in ~/.openvaults-run-v3 (RUN_V3_HOME). The run's record is runs/<file>.json beside
this script (git-ignored). Everything printed also goes to run_v3.log.
"""
from __future__ import annotations

import json
import os
import secrets
import sys
import time
from typing import Any

sys.path.insert(0, os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")))

from openvaults import ChainError, Market, MarketKind, Mode, Side, VaultParams, hype, usd  # noqa: E402
from openvaults.core import MAINNET_INFO  # noqa: E402
from openvaults.units import Percent, Shares, Usd  # noqa: E402
from openvaults.wallets import new_keystore  # noqa: E402

import v3_checks as do  # noqa: E402
from v3_rules import trading_fee_rule  # noqa: E402
from v3_run import MARKETS_FILE, RUN_HOME, Run, Step  # noqa: E402

# Naming: every vault the run creates is a test vault, told apart by this prefix (docs/MAINNET_RUN.md 10.1).
TECH_PREFIX = "_"
SEED = usd(100)  # the factory's minimum
# What W1 gives the others (USDC, HYPE for gas) up front; the scenario puts D1 30 then 100 in, D2 about 37 then 30.
GIVE = {"D1": (usd(100), hype(0.01)), "D2": (usd(40), hype(0.01)), "R": (0, hype(0.01))}
RESERVE_USDC, RESERVE_HYPE = usd(10), hype(0.03)
MIN_LEADER_A, LOCKUP_B = 6000, 90  # vault A keeps W1 at 60% of the vault at least; B has a 90-second lock-up
ATTACK_SIZE = 2.0  # a reduce-only order worth this many NAVs, with no position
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
        expect(a.balance_of(d1.address) == 0 and abs(payout.received - worth) <= worth // 500 + 1, "D1 left whole, paid what the price said",
               f"{Usd(payout.received)} of {Usd(worth)}")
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
        "D1 deposits 100 and D2 30 into B: the lock-up and the wait after a deposit; D2 takes 10 out once unlocked"
        b, chain = vaults.b, run.platform.chain
        leader.fund(d1, usd(100), 0)  # vault A paid D1 and D2 back a little less than they put in (fees, the dust left out)
        leader.fund(d2, usd(30), 0)
        platform_usdc = fee_router.usdc()
        d1.deposit(b, usd(100))
        locked = b.locked_until(d1.address) - chain.time()
        expect(0 < locked <= LOCKUP_B, f"D1's shares are locked for {LOCKUP_B} s from the deposit", f"{locked} s left")
        expect("SharesLocked" in d1.withdraw_refused(b, usd(10)), "a withdrawal within the lock-up reverts SharesLocked")
        expect(fee_router.usdc() - platform_usdc == usd(100) * b.platform_entry_fee_ppm() // 10**6, "the platform got D1's entry fee")
        d2.deposit(b, usd(30))
        expect(router.referrer_of(d2.address).lower() == referrer.address.lower(), "D2 is still referred by R (no code needed)")
        chain.wait_blocks(run.platform.factory.tunables().core_credit_blocks + 1)
        expect("SharesLocked" in d2.withdraw_refused(b, usd(10)), "after coreCreditBlocks the lock-up still holds")
        b.wait_for_unlock(d2.address)
        payout = d2.withdraw(b, usd(10), settled_by=referrer)
        expect(abs(payout.received - usd(10)) < usd(0.01), "after the lock-up D2 takes 10 USDC out", Usd(payout.received))

    @run.step(Step.POSITION)
    def position() -> None:
        "The leader shorts 80 USD of the HYPE perp"
        fill = leader.trade(vaults.b, HYPE, Side.SELL, 80)
        expect(fill.filled and vaults.b.position(HYPE).size == -fill.size, "the short filled whole", vaults.b.position(HYPE))

    @run.step(Step.WITHDRAW_CLOSE)
    def withdraw_close() -> None:
        "D1 withdraws 40: its share of the short is closed; paid in full even when the close fills in part"
        b = vaults.b
        if not run.local and (left := 60 - time.gmtime().tm_min) <= 4:
            run.say(f"  {left} min to the full hour: a closing cost is measured within one hour, waiting")
            time.sleep(left * 60 + 10)
        short = abs(b.position(HYPE).size)
        share = short * 40 / (b.nav() / 1e6)
        if run.local:
            do.local_model("depth", HYPE.perp_index, 10)  # the model fills 10 lots per order
        payout = d1.withdraw(b, usd(40), settled_by=referrer)
        if run.local:
            do.local_model("depth", HYPE.perp_index, 0)
        closed = short - abs(b.position(HYPE).size)
        # Retry rounds (round > 1) come only when free USDC is short of the payout, which a 3x-capped vault of this
        # size never is; locally the model fills 10 lots of the close and D1 is still paid in full.
        expect(abs(closed - share) <= max(0.02, abs(share) * 0.1) or (run.local and abs(closed - 0.1) < 1e-9),
               "its share of the short was closed (as far as the book filled)", f"{closed:g} of about {share:.3f} HYPE")
        expect(abs(payout.received - usd(40)) < usd(0.5), "about 40 USDC received", Usd(payout.received))
        note(f"{payout.rounds} closing round(s), {payout.calls} processWithdrawal calls, measured cost {None if payout.cost is None else Usd(payout.cost)}"
             + (" (the close filled 10 lots only: the payout did not wait for the rest)" if run.local else ""))
        run.record.vaults["B"].extra["withdrawClose"] = {"rounds": payout.rounds, "calls": payout.calls, "cost": payout.cost, "held": payout.held}

    @run.step(Step.FULL_EXIT)
    def full_exit() -> None:
        "D1 withdraws everything"
        b = vaults.b
        if b.balance_of(d1.address) == 0:
            note("D1 left vault B in an earlier attempt of this step (see run_v3.log for its checks); nothing to do again")
            return
        short, worth = abs(b.position(HYPE).size), b.balance_of(d1.address) * b.quote().withdrawal // 10**30
        share_usd = short * HYPE_USDC_PRICE(run) * worth / (b.nav() or 1)
        payout = d1.withdraw(b, shares=b.balance_of(d1.address), settled_by=referrer)
        expect(b.balance_of(d1.address) == 0, "D1 has no shares left")
        expect(worth * 995 // 1000 <= payout.received <= worth * 1005 // 1000, "paid its shares' value less at most 0.5%", f"{Usd(payout.received)} of {Usd(worth)}")
        if share_usd >= 10:
            expect(abs(b.position(HYPE).size) < short, "its share of the short was closed", f"{b.position(HYPE)} after {short:g}")
        else:
            note(f"D1's share of the short was worth {share_usd:.2f} USD, under HyperCore's 10 USD minimum: the first round skips it and the payout "
                 f"comes from free margin (position {b.position(HYPE)} after {short:g})")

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
            skip = a in ("--leader", "--password-file", "--skip", "--rpc", "--run")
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
