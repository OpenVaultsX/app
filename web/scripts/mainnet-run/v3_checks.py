"""The scenario's larger moves, each named for what it does: creating a test vault, buying and selling a market back,
stopping a vault with positions and paying everyone, the budget. They act through the participants and record what
they find; the fee and payout rules are in v3_rules.py."""

from __future__ import annotations

import collections
import json
import os
import subprocess
import sys
from dataclasses import dataclass

from openvaults import FRACTION_ONE, MIN_ORDER_USD, ChainError, Fill, Market, MarketKind, Round, Side, Vault, VaultParams
from openvaults.core import HYPE_TOKEN
from openvaults.units import BPS, HYPE, SHARE, U, Hype, Usd, to_hype, to_shares, to_usd, usd

from v3_run import HERE, MARKETS_FILE, Run, VaultRecord

# The site's fit of what creating a vault costs (web/lib/contracts/generated/constants.ts, creationGas), and the most a
# creation may take here: a small block holds 3M and the fit is a fit.
CREATION_GAS = {"vault": 1_095_934, "perp": 39_158, "spot": 89_093, "hip3": 30_123, "dex": 21_542, "referral": 112_632}
CREATION_GAS_MAX = 2_200_000
HEADLINE = "Platform test run: a scripted check of the deployed factory, not a vault to invest in."


def local_model(*args: object) -> None:
    """A command of local.py's HyperCore model (`spread`, `depth`)."""
    subprocess.run([sys.executable, os.path.join(HERE, "local.py"), *map(str, args)], check=True)


# ---------------------------------------------------------------- the queue's cash


def lock_free_cash(run: Run, vault: Vault, token: Market, keep: int) -> int:
    """The leader buys `token` with the vault's free USDC on HyperCore down to about `keep` (6 decimals), so that a
    withdrawal over that is short of cash and needs a closing round (a spot balance is locked whole; a perp at
    HyperCore's leverage locks only its margin). Nothing when the excess is under the exchange minimum. Returns the
    free cash left."""
    leader = run.leader
    free = vault.free_cash()
    excess = free - keep - 2 * U  # the taker fee and the limit's room
    if excess >= usd(11):
        order = leader.order(vault, token, Side.BUY, to_usd(excess), pct=0.5)  # close to the book: little USDC left over
        leader.fund_spot(vault, order.notional + U)
        bought = leader.place(vault, order)
        run.expect(bought.filled, f"{token.name}: bought {Usd(excess)} of it to lock the vault's free cash", f"{vault.position(token)}")
    left = vault.free_cash()
    run.say(f"  free cash {Usd(left)} (HyperEVM {Usd(vault.cash())}, free on HyperCore {Usd(vault.core_free())}); "
            f"HyperCore account {Usd(vault.core_value(run.vault_markets('B')))}")
    return left


@dataclass(frozen=True)
class CloseOrder:
    """One order a strict closing round sends (or does not) on a market, as the harness models it: `lots` and
    `notional` (6 decimals) of the slice, `how` it was sized ('slice': the fraction of the position, at or over the 10
    USD minimum; 'grown': under it, grown to the minimum while the round still had USDC to free; 'dropped': under it
    and dropped, the need covered) and `freed`, the USDC the contract estimates it frees (`CoreOrders._free`)."""

    market: Market
    lots: int
    notional: int
    how: str
    freed: int


def round_orders(run: Run, vault: Vault, markets: list[Market], fraction: int, need: int, block: str, held: dict[str, int] | None = None) -> tuple[list[CloseOrder], int]:
    """What a strict closing round of `fraction` that has `need` USDC to free sends, market by market in the order it
    walks them (`CoreOrders.closeRound`: the active perps, then the tracked tokens), from the chain at `block`:
    `VaultMath.slice` for a perp (the fraction of the size at the raw price its close is banded from, grown to the
    minimum while `need` is not 0, its estimate the notional over the position's leverage), `_sellSpot` for a token
    (whole lots, its estimate the notional); each order's estimate comes off the need (review 14, R14-5). `held` gives
    the positions (lots) when the chain cannot be read as the round's call saw it. Returns (orders, the need left)."""
    core, pricer = run.platform.core, run.platform.pricer
    out = []
    for m in vault.walk_order(markets, block):
        if m.kind is MarketKind.SPOT:
            total = core.spot_balance(vault.address, m.token, block=block)[0] if held is None else held.get(m.name, 0) * m.lot_wei
            if total == 0:
                continue
            px, unit, lot = pricer.prices(m, block)[0], 10 ** (m.wei_decimals + 2), m.lot_wei
            part = min(total * fraction // FRACTION_ONE, total) // lot * lot
            notional, how = part * px // unit, "slice"
            if notional < MIN_ORDER_USD:
                if need:
                    least = -(-MIN_ORDER_USD * unit // px)  # wei worth the minimum, rounded up, then up to whole lots
                    part = min(-(-least // lot) * lot, total // lot * lot)
                    notional, how = part * px // unit, "grown"
                else:
                    part, notional, how = 0, 0, "dropped"
            lots, freed = part // lot, notional
        else:
            if held is None:
                szi = core.position(vault.address, m.perp_index, block=block)
            else:
                now = vault.position(m).lots
                szi = held.get(m.name, 0) * (-1 if now < 0 else 1)
            if szi == 0:
                continue
            oracle, mark = pricer.prices(m, block)
            ref, unit, size = (min(oracle, mark) if szi < 0 else max(oracle, mark)), 10**m.sz_decimals * 100, abs(szi)
            part = min(size * fraction // FRACTION_ONE, size)
            notional, how = part * ref // unit, "slice"
            if notional < MIN_ORDER_USD:
                if need:
                    part = min(-(-MIN_ORDER_USD * unit // ref), size)
                    notional, how = part * ref // unit, "grown"
                else:
                    part, notional, how = 0, 0, "dropped"
            lots, freed = part, notional // max(core.leverage(vault.address, m.perp_index, block), 1)
        if part:
            need -= min(need, freed)
        out.append(CloseOrder(m, lots, notional, how, freed if part else 0))
    return out, need


def round_check(run: Run, vault: Vault, markets: list[Market], rounds: list[Round], before: dict[str, int], fraction_expected: tuple[int, int, int],
                exact: bool) -> None:
    """A closing round against the formula and the positions: its fraction is min(shortfall × 1.005 / (C − free Core
    USDC), 1), the shortfall the queue's need (lockedShares × P_out after the call's own payments) beyond the free
    cash, from the chain's state (`fraction_expected`: fraction, the buffered shortfall, locked), within rounding (or
    within 3% when the state could only be read before the request); each market fell by at most what the round's
    walk sized for it (`round_orders`: the fraction of what it held, a slice under 10 USD grown to the minimum only
    while the orders before it were estimated to free less than the buffered shortfall, dropped once they covered it);
    a dropped slice's market did not move; the notional sent is at most the orders' sum. A second round (after the
    credit window) is allowed the fraction or the minimum on every market, as before."""
    if not rounds:
        run.expect(False, "a closing round went out")
        return
    first = rounds[0]
    want, short, locked = fraction_expected
    room = max(want // 1000, 10**12) if exact else want * 3 // 100 + 10**12
    run.expect(abs(first.fraction - want) <= room, f"the round's fraction is min(shortfall × 1.005 / (C − free Core USDC), 1), the shortfall the need beyond the free cash, "
               f"from the chain's state{'' if exact else ' (within 3%: read before the request)'}",
               f"{first.share * 100:.4f}% against {want / 10**16:.4f}% = {Usd(short)} (buffered) / {Usd(locked)}")
    run.expect(all(r.done for r in rounds), "every round walked the whole active set in one call", f"{len(rounds)} round(s)")
    # The first round as its call saw the chain (the end of the block before it), with the shortfall to free.
    try:
        orders, left = round_orders(run, vault, markets, first.fraction, short, hex(first.block - 1))
    except ChainError:
        orders, left = round_orders(run, vault, markets, first.fraction, short, "latest", before)
        exact = False
    run.say(f"  the round's orders in walk order, need {Usd(short)} (the shortfall with the 0.5% buffer): " + "; ".join(f"{o.market.name} {o.how} {o.lots} lots {Usd(o.notional)} (frees about {Usd(o.freed)})" for o in orders)
            + f"; need left {Usd(left)}")
    sized = {o.market.name: o for o in orders}
    later = sum(r.fraction for r in rounds[1:])  # a second round (after the window) closes its fraction, or the minimum, of every market
    sent, allowed = 0, 0
    for m in markets:
        held = before.get(m.name, 0)
        if not held:
            continue
        now = vault.position(m)
        size_now = abs(now.lots) if m.kind is not MarketKind.SPOT else now.lots
        closed = held - size_now
        lot_usd = run.platform.pricer.lot_value(m)
        o = sized.get(m.name)
        first_lots = o.lots if o else held * first.fraction // FRACTION_ONE
        later_lots = max(held * later // FRACTION_ONE, -(-usd(10) // max(int(lot_usd * U), 1))) if later else 0
        most = min(first_lots + later_lots + (1 if exact else 2), held)
        how = o.how if o else "not walked"
        if o and o.how == "dropped" and not later:
            run.expect(closed == 0, f"{m.name}: its slice under 10 USD was dropped (the need was covered): the position did not move", f"{closed} of {held} lots")
        else:
            run.expect(0 <= closed <= most, f"{m.name}: fell by at most what the round sized for it ({how}{', a later round' if later else ''})",
                       f"{closed} of {held} lots, sized {first_lots}" + (f" + {later_lots} for the later round(s)" if later else ""))
        allowed += most * lot_usd
        sent += closed * lot_usd
    run.expect(sum(r.closed_notional for r in rounds) <= usd(allowed) + usd(0.5), "the notional sent is at most the orders' sum, grown slices included",
               f"{Usd(sum(r.closed_notional for r in rounds))} of at most {allowed:.4f} USD")


# ---------------------------------------------------------------- vaults


def creation_gas(markets: list[Market], referral: bool = True) -> int:
    kinds = collections.Counter(m.kind for m in markets)
    dexes = len({m.dex for m in markets if m.kind is MarketKind.HIP3})
    g = CREATION_GAS
    return (g["vault"] + kinds[MarketKind.PERP] * g["perp"] + kinds[MarketKind.SPOT] * g["spot"] + kinds[MarketKind.HIP3] * g["hip3"]
            + dexes * g["dex"] + (g["referral"] if referral else 0))


def split_markets(markets: dict[str, Market]) -> tuple[list[Market], list[Market]]:
    """The allowlisted markets over the two vaults so that each creation fits a small block by the site's gas fit:
    A takes the HIP-3 perps and as many spot pairs as fit (HYPE/USDC first), B the four perps and the rest."""
    spots = sorted((m for m in markets.values() if m.kind is MarketKind.SPOT), key=lambda m: (m.name != "HYPE/USDC", m.name))
    a = [m for m in markets.values() if m.kind is MarketKind.HIP3]
    while spots and creation_gas(a + spots[:1]) <= CREATION_GAS_MAX:
        a.append(spots.pop(0))
    b = [m for m in markets.values() if m.kind is MarketKind.PERP] + spots
    if creation_gas(b) > CREATION_GAS_MAX:
        raise ChainError(f"vault B's creation would take {creation_gas(b)} gas: too many markets for two vaults")
    return a, b


def create_test_vault(run: Run, part: str, params: VaultParams, seed: int, code: str | None) -> Vault:
    """The leader creates vault `part`, D1 activates it, the leader writes its profile; the referral credits are
    checked. Returns the vault (and records it, so a later run finds it)."""
    p, leader, referrer = run.platform, run.leader, run.referrer
    factory, router, fee_router = p.factory, p.referrals, run.fee_router
    fee, creation_bps = factory.creation_fee(), factory.referral_shares().creation_bps
    r_hype, fr_hype = router.hype_balance(referrer.address), fee_router.hype()
    run.say(f"  {params.name}: {len(params.markets)} markets, estimated creation gas {creation_gas(list(params.markets)):,}")
    vault, receipt = leader.create_vault(params, seed, code)
    run.record.vaults[part] = VaultRecord(params.name, vault.address, [m.name for m in params.markets], receipt.tx, receipt.gas_used)
    run.save()
    run.say(f"  vault {part} {vault.address}, creation gas {receipt.gas_used:,}")
    who, until = vault.leader_referrer()
    run.expect(who.lower() == referrer.address.lower(), "the leader referrer is R")
    run.expect(until == router.referral_of(leader.address)[1] and until > p.chain.time(), "the leader referrer's binding is the router's", until)
    part_hype = fee * creation_bps // BPS
    run.expect(router.hype_balance(referrer.address) - r_hype == part_hype, f"R is credited {creation_bps} bps of the creation fee on the router", Hype(part_hype))
    run.expect(fee_router.hype() - fr_hype == fee - part_hype, "the FeeRouter got the rest of the creation fee")
    run.d1.activate(vault)
    run.expect(vault.dex_value(0) == seed, "the whole seed is perp margin", Usd(vault.dex_value(0)))
    hype_left = p.core.spot_balance(vault.address, HYPE_TOKEN)[0]
    run.expect(hype_left > 10**6, "HYPE left on HyperCore for transfers", f"{hype_left / 1e8:.4f} HYPE")
    run.expect(vault.share_price() == SHARE, "share price 1 at the start", to_shares(vault.share_price()))
    leader.set_profile(vault, {"name": params.name, "headline": HEADLINE})
    run.expect(p.profiles.get(vault.address, "headline") == HEADLINE, "the profile headline is in the VaultProfileRegistry")
    return vault


# ---------------------------------------------------------------- the market loop


def buy_and_sell_back(run: Run, vault: Vault, m: Market, band_edge: bool = False) -> dict:
    """Buys about 11 USD of `m` (12 of a perp), checks the fill and the NAV, sells it back or closes it; HIP-3 with
    the margin moved to the dex and back. Records it all in the run's market table."""
    leader = run.leader
    rec: dict = {"market": m.name, "kind": m.kind.value, "filled": False, "closed": False, "navChange": None, "fills": [], "orders": []}
    nav0 = vault.nav()
    oracle, other = run.platform.pricer.prices(m)
    if m.kind is MarketKind.SPOT:
        order = leader.order(vault, m, Side.BUY, 11)
        if band_edge:
            order = leader.order(vault, m, Side.BUY, 11, price=run.platform.pricer.band_edge(m, Side.BUY, vault.price_band_bps()))
        leader.fund_spot(vault, order.notional + 2 * U)
        bought = leader.place(vault, order)
        rec["orders"].append(order_json(bought))
        rec["filled"], rec["bought"], rec["navAfterBuy"] = bought.filled, vault.position(m).size, to_usd(vault.nav() - nav0)
        run.market_result(bought.filled, f"{m.name}: the buy filled whole", f"{vault.position(m)} for {order.lots} lots")
        if bought.filled:
            lots = vault.position(m).lots
            if lots * run.platform.pricer.lot_value(m) < 10.2:
                run.note(f"{m.name}: the whole lots left ({lots}) are under HyperCore's 10 USD minimum, not sold back")
            else:
                # A balance the vault held already (the token that holds vault B's cash) is sold within the order cap.
                cap_lots = max(1, int(max(vault.nav(), 0) * vault.max_order_notional_bps() // BPS * 0.9 / U / run.platform.pricer.lot_value(m)))
                while lots > 0:
                    sold = leader.place(vault, leader.order(vault, m, Side.SELL, lots=min(lots, cap_lots)))
                    rec["orders"].append(order_json(sold))
                    left = vault.position(m).lots
                    if not sold.filled or left >= lots:
                        break
                    lots = left if left * run.platform.pricer.lot_value(m) >= 10.2 else 0
                rec["closed"], rec["dustLeft"] = vault.position(m).lots < 1, to_usd(vault.token_value(m)[0])
                run.market_result(rec["closed"], f"{m.name}: sold back, under one lot left", f"{rec['dustLeft']:.4f} USD left")
    else:
        if vault.position(m).lots != 0:
            run.note(f"{m.name}: the vault holds a position already (the position step's short): no round trip on top of it")
            rec.update(filled=True, closed=True, skipped=True)
            run.record.markets[m.name] = rec
            return rec
        if m.kind is MarketKind.HIP3:
            run.market_result(leader.fund_dex(vault, m.dex, usd(15)), f"{m.name}: USDC moved to dex {m.dex} ({m.dex_name})", Usd(vault.dex_value(m.dex)))
        opened = leader.trade(vault, m, Side.BUY, 12 if m.kind is MarketKind.PERP else 11)
        rec["orders"].append(order_json(opened))
        rec["filled"], rec["navAfterBuy"] = opened.filled, to_usd(vault.nav() - nav0)
        run.market_result(opened.filled, f"{m.name}: the long filled whole", f"{vault.position(m)} of {opened.order.lots / 10**m.sz_decimals:g}")
        if opened.filled:
            closed = leader.place(vault, leader.order(vault, m, Side.SELL, lots=opened.order.lots, reduce_only=True))
            rec["orders"].append(order_json(closed))
            rec["closed"] = vault.position(m).lots == 0
            run.market_result(rec["closed"], f"{m.name}: closed", f"position {vault.position(m)}")
        if m.kind is MarketKind.HIP3 and rec["closed"]:
            run.market_result(leader.empty_dex(vault, m.dex), f"{m.name}: USDC back from dex {m.dex}", Usd(vault.dex_value(m.dex)))
    rec["navChange"] = to_usd(vault.nav() - nav0)
    fills = run.platform.core.fills(vault.address, m.coin)
    rec["fills"] = [{"px": f.price, "sz": f.size, "side": f.side, "fee": f.fee} for f in fills]
    if fills:
        ref = (other if m.kind is MarketKind.SPOT else oracle) / 1e8
        rec["slippageBps"] = [round((f.price / ref - 1) * BPS, 1) for f in fills]
    run.say(f"  {m.name}: round trip cost {-rec['navChange']:.4f} USD, fills {rec['fills'] or 'not available here'}")
    run.record.markets[m.name] = rec
    run.save()
    return rec


def order_json(fill: Fill) -> dict:
    o, f = fill.order, fill.fee
    return {"market": o.market.name, "side": o.side.value, "lots": o.lots, "px": o.price / 1e8, "notional": to_usd(o.notional), "tif": o.tif.name,
            "reduceOnly": o.reduce_only, "fee": to_usd(f.fee) if f else 0.0, "sharesToFeeRouter": to_shares(f.platform_shares) if f else 0.0,
            "sharesToReferrer": to_shares(f.referral_shares) if f else 0.0, "tx": fill.receipt.tx, "block": fill.receipt.block, "joinedUsd": fill.joined_usd}


def every_market(run: Run, vault: Vault, markets: list[Market], band_edge_on: Market | None = None) -> None:
    """Buys and sells back every market once (`band_edge_on` at the band's edge); misses are noted, not fatal."""
    failed = []
    for m in markets:
        if run.record.markets.get(m.name, {}).get("closed") or m.name in run.skip:
            continue
        run.say(f"  -- {m.name}")
        rec = buy_and_sell_back(run, vault, m, band_edge=m is band_edge_on)
        if not rec["filled"] or not rec["closed"]:
            failed.append(m.name)
    if failed:
        run.note(f"markets that did not fill or close: {', '.join(failed)} (see the market table)")
    else:
        run.expect(True, "every market filled and sold back or closed")


# ---------------------------------------------------------------- the stop


def stop_with_positions_and_distribute(run: Run, part: str, vault: Vault, opens: list[Market]) -> None:
    """Positions on `opens` and a resting buy, then the leader stops the vault; D2 closes the rest and distributes.
    Checks the stop, the closes and that every holder was paid the same per share (less a depositor's performance
    fee)."""
    leader, d2 = run.leader, run.d2
    markets = run.vault_markets(part)
    resting_on = next(m for m in markets if m not in opens and m.kind is MarketKind.SPOT)
    # Spot USDC for every buy at once: a buy's debit lands after its block, so a check per order would read the balance
    # before the last buy took its part.
    spot_buys = [m for m in opens if m.kind is MarketKind.SPOT] + [resting_on]
    leader.fund_spot(vault, sum(leader.order(vault, m, Side.BUY, 11).notional for m in spot_buys) + 3 * U)
    for m in opens:
        if m.kind is MarketKind.HIP3:
            leader.fund_dex(vault, m.dex, usd(15))
        leader.trade(vault, m, Side.BUY, 11 if m.kind is MarketKind.SPOT else 12, wait=False)
    leader.rest(vault, resting_on, Side.BUY, 11, run.next_cloid())
    open_now = [str(p) for p in vault.positions(opens)]
    run.expect(len(open_now) == len(opens), "positions are open before the stop", ", ".join(open_now))
    orders = vault.resting()
    by_coin = {m.coin: m for m in markets}
    run.expect(len(orders) == 1, "one resting order", orders)
    receipt = leader.stop(vault, {by_coin[c]: oid for c, oid in orders.items()})
    run.expect(vault.stopped(), "stopped")
    run.record.vaults[part].extra["stopTx"] = receipt.tx
    rounds = d2.close_everything(vault, markets)
    left = [str(p) for p in vault.positions(markets) if p.market.kind is not MarketKind.SPOT or vault.token_value(p.market)[1] >= usd(10)]
    run.expect(not left, "no positions and no saleable token balance left", f"{rounds} rounds of emergencyClose, left {left}")
    run.expect(not vault.resting(), "no resting orders", vault.resting())
    holders = vault.holders(run.platform.roles)
    paid, fees = d2.distribute_all(vault, leader)
    names = {a.lower(): w for w, a in run.platform.roles.items()}
    if fees:
        run.note("DistributionFeePaid: " + ", ".join(f"{names.get(a.lower(), a)} paid {Usd(to_leader)} to W1 and {Usd(to_platform)} to the platform"
                                                    for a, (to_leader, to_platform) in fees.items()))
    else:
        run.note("no DistributionFeePaid: no holder had a gain on their entry price")
    each = {names.get(a.lower(), a): per_share for a, (per_share, _) in paid.items()}
    room = {names.get(a.lower(), a): 2 * SHARE // sh + 1 for a, (_, sh) in paid.items()}  # one USDC unit over the holder's shares
    perf, base = vault.performance_fee_bps(), each.get("W1", 0)
    run.expect(base > 0 and {"W1", "D2", "R", "FeeRouter"} <= set(each) and abs(each["FeeRouter"] - base) <= room["FeeRouter"]
               and all(base * (BPS - perf) // BPS - room[w] <= x <= base + room[w] for w, x in each.items()),
               "every holder was paid the same per share (less a depositor's performance fee), FeeRouter and R included",
               ", ".join(f"{w} {x / U:.6f}" for w, x in each.items()))
    dust = vault.unsellable(markets)
    run.expect(vault.nav() - dust < U // 5, "nothing but unsellable dust left in the vault", f"{Usd(vault.nav())}, dust {Usd(dust)}")
    run.record.vaults[part].extra.update(dustLeftUsd=to_usd(dust), sharesAtStop={w: to_shares(x) for w, x in holders.items()},
                                         paidPerShare={w: x / U for w, x in each.items()})


# ---------------------------------------------------------------- budget


@dataclass(frozen=True)
class Budget:
    need_usdc: int
    need_hype: int
    hype_usd: float
    spent: tuple[tuple[str, str, float], ...]

    @property
    def total_spent(self) -> float:
        return sum(x for _, _, x in self.spent)

    def to_json(self) -> dict:
        return {"needUsdc": to_usd(self.need_usdc), "needHype": to_hype(self.need_hype), "hypeUsd": self.hype_usd,
                "spent": [{"what": w, "how": h, "usd": round(x, 2)} for w, h, x in self.spent]}


def budget(run: Run, give: dict[str, tuple[int, int]], seed: int, reserve_usdc: int, reserve_hype: int, close_fee_bps: int = 0) -> Budget:
    """What W1 needs on HyperEVM and what the run spends for good, from the live factory and the snapshot's prices;
    `close_fee_bps` is the run's vaults' close fee."""
    with open(MARKETS_FILE) as f:
        snap = json.load(f)
    factory = run.platform.factory
    fee, core_gas, hype_usd = factory.creation_fee(), factory.min_core_gas(), float(snap["hypeUsd"])
    give_usdc, give_hype = sum(u for u, _ in give.values()), sum(h for _, h in give.values())
    creation, gas = 2 * (fee + core_gas), HYPE // 50
    spots = [s for s in snap["spots"] if s["pair"] not in run.skip]
    dust = sum((s["mid"] or s["oracleMid"]) / 10**s["szDecimals"] for s in spots)
    # Orders sent, USD: each spot pair bought and sold back (11 + 11), the three HIP-3 perps the same, BTC, ETH and SOL
    # opened and closed (12 + 12), the dust step's four orders (19 + 10.5 + 11 + 20), vault B's positions (the HYPE
    # short 120, the BTC long 12, about 190 of a spot token so that the withdrawals are short of cash), the closing
    # rounds (what the queue is short of plus 0.5%, about 15 + 40 + 12 + 12 + 8, with slices under 10 USD grown to
    # it: about 140), the leader's own reduce-only order (12) and the 14 USD sale that brings cash for the freeCash
    # step, the stops (A: a HIP-3 long and two tokens, 34; B: three longs, 36, and what is left of B's positions,
    # about 130).
    closes = 140
    turnover = len(spots) * 22 + 3 * 22 + 3 * 24 + 60 + 322 + closes + 12 + 14 + 34 + 34 + 36 + 130
    rows = (("HyperCore's fee for a new account", "two vaults, 1 USD each", 2.0),
            ("HYPE that stays on the vaults' HyperCore accounts", f"2 × ({to_hype(core_gas):g} HYPE less the account fee)", 2 * (to_hype(core_gas) * hype_usd - 1)),
            ("creation fees", f"2 × {to_hype(fee):g} HYPE, 75% to the platform (R's 25% comes back)", 2 * to_hype(fee) * hype_usd * 0.75),
            ("spot dust that cannot be sold back", f"up to one lot of each of {len(spots)} tokens (XMR2, HTAO, HYPE and UBTC are most of it)", dust),
            ("trading fees and spread", f"about {turnover:.0f} USD of orders at about 0.2% (the taker fee is 4.5 bps; the spread and the closing bands the rest)", turnover * 0.002),
            ("platform close fees", f"{close_fee_bps} bps (the run's vaults' closeFeeBps) of the leavers' part of the positions at each payment, about 150 USD of slices, "
             "to the FeeRouter", 150 * close_fee_bps / 10_000),
            ("round fees", f"{run.platform.factory.tunables().taker_fee_bps} bps taker on the slices paid after a closing round, times the stayers' part: a few cents, "
             "kept by the vault, so W1 gets them back at the distribution", 0.0),
            ("platform fees", "entry fees on D1's deposits, the trading fee's platform part", 0.05),
            ("gas", "about 260 transactions, 0.1 gwei (two or three processWithdrawal calls per withdrawal that needs a closing round)", 160e6 * 0.1e-9 * hype_usd),
            ("price moves", "about 320 USD of positions in vault B (190 of a spot token, the HYPE short, the BTC long) open for some ten minutes; the stops' 36 USD for a minute; "
             "a leaver's queued shares bear the moves until paid, as any holder's", 0.0))
    b = Budget(seed + give_usdc + reserve_usdc, creation + give_hype + gas + reserve_hype, hype_usd, rows)
    run.record.meta["budget"] = b.to_json()
    return b


def print_budget(run: Run, b: Budget, give: dict[str, tuple[int, int]], seed: int, reserve_usdc: int, reserve_hype: int) -> None:
    factory = run.platform.factory
    fee, core_gas = factory.creation_fee(), factory.min_core_gas()
    run.say(f"\nW1 needs on HyperEVM: {to_usd(b.need_usdc):.0f} USDC and {to_hype(b.need_hype):.3f} HYPE (about {to_usd(b.need_usdc) + to_hype(b.need_hype) * b.hype_usd:.0f} USD at HYPE {b.hype_usd:.2f}).")
    run.say(f"  seed {to_usd(seed):.0f} (twice, the second time with the first one back), D1 {to_usd(give['D1'][0]):.0f}, D2 {to_usd(give['D2'][0]):.0f}, reserve {to_usd(reserve_usdc):.0f} USDC;")
    run.say(f"  HYPE: creation {to_hype(2 * (fee + core_gas)):.4f} (fee {to_hype(fee):g} + HyperCore gas {to_hype(core_gas):g}, twice), gas for D1, D2, R "
            f"{to_hype(sum(h for _, h in give.values())):.2f}, W1's gas 0.02, reserve {to_hype(reserve_hype):.2f}")
    run.say(f"\nSpent for good, about {b.total_spent:.1f} USD:")
    for what, how, x in b.spent:
        run.say(f"  {x:6.2f}  {what}: {how}")
    run.say("  The rest comes back to W1 at the close-out.")

