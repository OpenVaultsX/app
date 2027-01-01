"""The scenario's larger moves, each named for what it does: creating a test vault, a market's round trip, locking a
vault's free cash in a token, selling every token back, stopping a vault with positions and paying everyone."""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import replace

from . import dust, rules
from .model import HYPE_TOKEN, Distribution, Fill, Market, MarketKind, Role, Side, VaultParams
from .record import FillRecord, MarketRecord, OrderRecord, VaultRecord
from .rpc import ChainError
from .rules import CREATION_GAS_MAX, MAX_TRACKED_SPOTS, PRUNE_FLOOR_BLOCKS, SMALL_BLOCK_GAS, DraftPlan, creation_gas, listing_gas
from .runner import Run
from .units import BPS, SHARE, USDC, Hype, Usd, coins, to_shares, to_usd, usd
from .vault import Vault

HEADLINE = "Platform test run: a scripted check of the deployed factory, not a vault to invest in."


def split_markets(markets: Iterable[Market]) -> tuple[list[Market], list[Market]]:
    """The allowlisted markets over the two vaults so that each list fits one creation in a small block by the site's
    gas fit: A takes the HIP-3 perps and as many spot pairs as fit (HYPE/USDC first), B the four perps and the rest.
    (Vault A lists part of its list with `listMarkets` all the same: the draft flow is a step of the run.)"""
    markets = list(markets)
    spots = sorted((m for m in markets if m.is_spot), key=lambda m: (m.name != "HYPE/USDC", m.name))
    a = [m for m in markets if m.kind is MarketKind.HIP3]
    while spots and creation_gas(a + spots[:1]) <= CREATION_GAS_MAX:
        a.append(spots.pop(0))
    b = [m for m in markets if m.kind is MarketKind.PERP] + spots
    if creation_gas(b) > CREATION_GAS_MAX:
        raise ChainError(f"vault B's creation would take {creation_gas(b)} gas: too many markets for two vaults")
    return a, b


def test_tokens(run: Run, markets: Iterable[Market]) -> list[Market]:
    """The spot pairs of `markets` the run may trade: one lot worth under the dust rule's limit at the live price, and
    never the HYPE pair (the vault's HYPE is its HyperCore gas; bought, it would join the NAV)."""
    return [
        m
        for m in markets
        if m.is_spot
        and m.token != HYPE_TOKEN
        and m.name not in run.settings.skip
        and dust.is_test_token(run.platform.pricer.lot_value(m), run.settings.max_lot_usd)
    ]


def create_test_vault(run: Run, part: str, params: VaultParams, seed: int, code: str | None, plan: DraftPlan) -> Vault:
    """The leader creates vault `part` as a draft with `plan.create` (sending the creation fee and exactly the factory's
    minimum HyperCore gas), lists the rest in `plan.batches` and starts it (`start_draft`), then writes its profile;
    the referral credits are checked. Recorded at once, so a later attempt finds it: a draft left by an earlier attempt
    is completed and started instead of creating another vault (its seed is stuck until the start)."""
    p, leader, referrer = run.platform, run.leader, run.referrer
    factory, router, fee_router = p.factory, p.referrals, run.fee_router
    if tuple(params.markets) != plan.markets:
        raise ChainError(f"vault {part}: the draft plan lists other markets than the vault's")
    earlier = run.record.vaults.get(part)
    if earlier and p.vault(earlier.address).draft():
        vault = p.vault(earlier.address)
        run.note(f"vault {part} {vault.address} is a draft from an earlier attempt: its list is completed and it is started")
    else:
        fee, creation_bps = factory.creation_fee(), factory.referral_shares().creation_bps
        r_hype, fr_hype = router.hype_balance(referrer.address), fee_router.hype()
        run.say(
            f"  {params.name}: {len(params.markets)} markets, {len(plan.create)} with the creation (estimated gas "
            f"{creation_gas(plan.create, code is not None):,}), {len(plan.batches)} listMarkets call(s) after it"
        )
        vault, receipt = leader.create_vault(replace(params, markets=plan.create), seed, code)
        run.record.vaults[part] = VaultRecord(params.name, vault.address, [m.name for m in params.markets], receipt.tx, receipt.gas_used)
        run.save()
        run.say(f"  vault {part} {vault.address}, creation gas {receipt.gas_used:,}")
        run.expect(receipt.gas_used < SMALL_BLOCK_GAS, "the creation fits a small block", f"gas {receipt.gas_used:,}")
        who, until = vault.leader_referrer()
        run.expect(who.lower() == referrer.address.lower(), "the leader referrer is R")
        run.expect(
            until == router.binding_ends(leader.address) and until > p.chain.time(), "the leader referrer's binding is the router's", until
        )
        part_hype = fee * creation_bps // BPS
        run.expect(
            router.hype_balance(referrer.address) - r_hype == part_hype,
            f"R is credited {creation_bps} bps of the creation fee on the router",
            Hype(part_hype),
        )
        run.expect(fee_router.hype() - fr_hype == fee - part_hype, "the FeeRouter got the rest of the creation fee")
    start_draft(run, part, vault, plan)
    run.expect(vault.dex_value(0) == seed, "the whole seed is perp margin", Usd(vault.dex_value(0)))
    hype_left = p.core.spot_balance(vault.address, HYPE_TOKEN).total
    run.expect(hype_left > 10**6, "HYPE left on HyperCore for transfers", f"{hype_left / 1e8:.4f} HYPE")
    run.expect(vault.share_price() == SHARE, "share price 1 at the start", to_shares(vault.share_price()))
    leader.set_profile(vault, {"name": params.name, "headline": HEADLINE})
    run.expect(p.profiles.get(vault.address, "headline") == HEADLINE, "the profile headline is in the VaultProfileRegistry")
    return vault


def start_draft(run: Run, part: str, vault: Vault, plan: DraftPlan) -> None:
    """The draft flow: a deposit reverts `NotStarted` while the vault is a draft; the leader lists the plan's batches
    (each call under a small block's gas), the list is checked against the plan and the leader starts the vault; after
    that `listMarkets` reverts `AlreadyStarted`."""
    leader, record = run.leader, run.vault_record(part)
    intended = [m.asset for m in plan.markets]
    run.expect(vault.draft(), "the new public vault is a draft")
    refused = run.d1.deposit_refused(vault, usd(10))
    run.expect("NotStarted" in refused, "a deposit into the draft reverts NotStarted", refused[:60])
    for i, batch in enumerate(plan.batches, 1):
        listed = set(vault.lists().markets)
        todo = [m for m in batch if m.asset not in listed]
        if not todo:
            continue
        receipt = leader.list_markets(vault, todo)
        record.list_gas.append(receipt.gas_used)
        run.save()
        run.expect(
            receipt.gas_used < SMALL_BLOCK_GAS,
            f"listMarkets call {i} of {len(plan.batches)} ({', '.join(m.name for m in todo)}) fits a small block",
            f"gas {receipt.gas_used:,}, the site's fit {listing_gas(todo):,}",
        )
    listed_now = list(vault.lists().markets)
    run.expect(listed_now == intended, f"the draft lists the intended {len(intended)} markets, in order", f"{len(listed_now)} listed")
    refused = run.d1.deposit_refused(vault, usd(10))
    run.expect(vault.draft() and "NotStarted" in refused, "still a draft until the leader starts it", refused[:60])
    receipt = leader.start(vault)
    record.start_tx = receipt.tx
    run.save()
    run.expect(not vault.draft(), "started: no longer a draft", f"start gas {receipt.gas_used:,}")
    run.expect(list(vault.lists().markets) == intended, "the list is the same after the start")
    refused = vault.list_markets_refusal(leader.account, plan.markets[:1])
    run.expect("AlreadyStarted" in refused, "listMarkets after the start reverts AlreadyStarted", refused[:60])


# ---------------------------------------------------------------- the queue's cash


def lock_free_cash(run: Run, vault: Vault, token: Market, keep: int) -> int:
    """The leader buys `token` with the vault's free USDC down to about `keep`, so that a withdrawal over that is short
    of cash and needs a closing round (a spot balance is locked whole; a perp locks only its margin). Nothing when the
    excess is under the exchange minimum. Returns the free cash left."""
    leader = run.leader
    excess = vault.free_cash() - keep - 2 * USDC  # the taker fee and the limit's room
    if excess >= usd(11):
        order = leader.order(vault, token, Side.BUY, to_usd(excess), pct=0.5)  # close to the book: little USDC left over
        leader.fund_spot(vault, order.notional + USDC)
        bought = leader.place(vault, order)
        run.expect(bought.filled, f"{token.name}: bought {Usd(excess)} of it to lock the vault's free cash", f"{vault.position(token)}")
    left = vault.free_cash()
    run.say(
        f"  free cash {Usd(left)} (HyperEVM {Usd(vault.cash())}, free on HyperCore {Usd(vault.core_free())}); "
        f"HyperCore account {Usd(vault.core_value(run.vault_markets('B')))}"
    )
    return left


# ---------------------------------------------------------------- spot balances


def make_room(run: Run, vault: Vault, buying: Sequence[Market]) -> None:
    """Before buys of `buying`: when the tokens tracked then would pass MAX_TRACKED_SPOTS (a buy would revert
    `TooMany`), prunes tracked tokens the vault holds no whole lot of (sold before) and is not about to buy, each once
    its prune window has passed. Too few of them stops the run: sell before buying the next."""
    markets = run.markets_of(vault)
    tracked = vault.tracked_markets(markets)
    need = rules.tokens_to_prune([t.token for t in tracked], [m.token for m in buying])
    if not need:
        return
    wanted = {m.token for m in buying}
    sold = [t for t in tracked if t.token not in wanted and vault.position(t).lots == 0 and vault.active_market(t).resting == 0]
    if len(sold) < need:
        raise ChainError(
            f"the vault tracks {len(tracked)} tokens (at most {MAX_TRACKED_SPOTS}) and holds whole lots of too many to buy "
            f"{', '.join(m.name for m in buying)}: sell before buying the next"
        )
    chain, window = run.platform.chain, max(run.platform.factory.tunables().core_credit_blocks, PRUNE_FLOOR_BLOCKS)
    for t in sold[:need]:
        chain.wait_blocks(window + 1, vault.active_market(t).last_block)
        vault.prune(run.leader.account, t)
    left = [x.token for x in vault.tracked_markets(markets)]
    run.expect(
        rules.tokens_to_prune(left, wanted) == 0,
        f"{', '.join(t.name for t in sold[:need])} (sold) pruned: room for {', '.join(m.name for m in buying)} among the "
        f"{MAX_TRACKED_SPOTS} tracked tokens",
        f"{len(left)} tracked",
    )


def sell_back(run: Run, vault: Vault, m: Market) -> list[Fill]:
    """Sells the vault's whole lots of `m` within the order cap. Whole lots under the sale minimum are first bought up
    to a saleable size (the dust rule: nothing the run bought stays behind but a remainder under one lot)."""
    leader, pricer = run.leader, run.platform.pricer
    lot_usd = pricer.lot_value(m)
    lots = vault.position(m).lots
    if 0 < lots * lot_usd < dust.SELLABLE_USD:
        leader.fund_spot(vault, usd(dust.MIN_SALE_USD + 3))
        leader.trade(vault, m, Side.BUY, dust.MIN_SALE_USD)
        lots = vault.position(m).lots
    cap_lots = max(1, int(vault.order_cap() * 0.9 / USDC / lot_usd))
    fills = []
    while lots > 0:
        sold = leader.sell_lots(vault, m, min(lots, cap_lots))
        fills.append(sold)
        left = vault.position(m).lots
        if not sold.filled or left >= lots:
            break
        lots = left if left * lot_usd >= dust.SELLABLE_USD else 0
    return fills


def spot_holdings(vault: Vault, markets: Sequence[Market]) -> list[dust.SpotHolding]:
    """Every spot token of `markets` the vault holds, valued at its oracle. The HYPE HyperCore gas is left out while
    its pair is not traded: the NAV does not count it."""
    tracked = {m.token for m in vault.tracked_markets(markets)}
    return [vault.holding(m) for m in markets if m.is_spot and (m.token != HYPE_TOKEN or m.token in tracked) and vault.position(m).wei > 0]


def sell_every_token(run: Run, vault: Vault, markets: Sequence[Market]) -> None:
    """Sells every spot token the vault holds back to USDC, before a stop."""
    for h in spot_holdings(vault, markets):
        m = next(x for x in markets if x.name == h.name)
        if h.whole_lots_value > 0:
            run.say(f"  {m.name}: {h.lots} lots ({Usd(h.value)}) sold back before the stop")
            sell_back(run, vault, m)


def require_clean_spot(run: Run, vault: Vault, markets: Sequence[Market]) -> None:
    """Stops the run before the stop when the vault's HyperCore spot balances would leave dust: every balance must be
    zero, or a remainder worth under one test-token lot."""
    holdings = spot_holdings(vault, markets)
    blockers = dust.stop_blockers(holdings, run.settings.max_lot_usd)
    run.say("  spot balances before the stop: " + (", ".join(f"{h.name} {h.lots} lots {Usd(h.value)}" for h in holdings) or "none"))
    if blockers:
        raise ChainError(
            "the vault's spot balances would leave unsellable dust after the stop: "
            + ", ".join(f"{h.name} {Usd(h.unsellable)} of {Usd(h.value)}" for h in blockers)
            + "; the vault was not stopped"
        )
    run.expect(
        True, f"no spot balance would leave dust worth {run.settings.max_lot_usd} USD or more", f"{len(holdings)} token(s) with a remainder"
    )


# ---------------------------------------------------------------- the market loop


def order_record(fill: Fill) -> OrderRecord:
    o, f = fill.order, fill.fee
    return OrderRecord(
        o.market.name,
        o.side.value,
        o.lots,
        o.price / 1e8,
        to_usd(o.notional),
        o.tif.name,
        o.reduce_only,
        to_usd(f.fee) if f else 0.0,
        to_shares(f.platform_shares) if f else 0.0,
        to_shares(f.referral_shares) if f else 0.0,
        fill.receipt.tx,
        fill.receipt.block,
        fill.joined_usd,
    )


def _spot_round_trip(run: Run, vault: Vault, m: Market, rec: MarketRecord, nav0: int, band_edge: bool) -> None:
    leader, pricer = run.leader, run.platform.pricer
    price = pricer.band_edge(m, Side.BUY, vault.price_band_bps()) if band_edge else None
    make_room(run, vault, [m])
    order = leader.order(vault, m, Side.BUY, 11, price=price)
    leader.fund_spot(vault, order.notional + 2 * USDC)
    bought = leader.place(vault, order)
    rec.orders.append(order_record(bought))
    rec.filled, rec.bought, rec.nav_after_buy = bought.filled, vault.position(m).size, to_usd(vault.nav() - nav0)
    run.market_result(bought.filled, f"{m.name}: the buy filled whole", f"{vault.position(m)} for {order.lots} lots")
    if not bought.filled:
        return
    rec.orders.extend(order_record(f) for f in sell_back(run, vault, m))
    rec.closed, rec.dust_left = vault.position(m).lots < 1, to_usd(vault.token_value(m))
    run.market_result(rec.closed, f"{m.name}: sold back, under one lot left", f"{rec.dust_left:.4f} USD left")


def _perp_round_trip(run: Run, vault: Vault, m: Market, rec: MarketRecord, nav0: int) -> None:
    leader = run.leader
    if m.kind is MarketKind.HIP3:
        run.market_result(
            leader.fund_dex(vault, m.dex, usd(15)), f"{m.name}: USDC moved to dex {m.dex} ({m.dex_name})", Usd(vault.dex_value(m.dex))
        )
    opened = leader.trade(vault, m, Side.BUY, 12 if m.kind is MarketKind.PERP else 11)
    rec.orders.append(order_record(opened))
    rec.filled, rec.nav_after_buy = opened.filled, to_usd(vault.nav() - nav0)
    run.market_result(
        opened.filled, f"{m.name}: the long filled whole", f"{vault.position(m)} of {coins(opened.order.lots, m.sz_decimals):g}"
    )
    if opened.filled:
        closed = leader.place(vault, leader.order(vault, m, Side.SELL, lots=opened.order.lots, reduce_only=True))
        rec.orders.append(order_record(closed))
        rec.closed = vault.position(m).lots == 0
        run.market_result(rec.closed, f"{m.name}: closed", f"position {vault.position(m)}")
    if m.kind is MarketKind.HIP3 and rec.closed:
        run.market_result(leader.empty_dex(vault, m.dex), f"{m.name}: USDC back from dex {m.dex}", Usd(vault.dex_value(m.dex)))


def round_trip(run: Run, vault: Vault, m: Market, band_edge: bool = False) -> MarketRecord:
    """Buys about 11 USD of `m` (12 of a perp), checks the fill and the NAV, sells it back or closes it; a HIP-3 perp
    with its margin moved to the dex and back. Records it in the run's market table."""
    rec = MarketRecord(m.name, m.kind.value)
    if not m.is_spot and vault.position(m).lots != 0:
        run.note(f"{m.name}: the vault holds a position already (the position step's short): no round trip on top of it")
        rec.filled = rec.closed = rec.skipped = True
        run.record.markets[m.name] = rec
        return rec
    nav0, prices = vault.nav(), run.platform.pricer.prices(m)
    if m.is_spot:
        _spot_round_trip(run, vault, m, rec, nav0, band_edge)
    else:
        _perp_round_trip(run, vault, m, rec, nav0)
    rec.nav_change = to_usd(vault.nav() - nav0)
    fills = run.platform.info.fills(vault.address, m.coin)
    rec.fills = [FillRecord(f.price, f.size, f.side.value, f.fee) for f in fills]
    if fills:
        ref = (prices.book if m.is_spot else prices.oracle) / 1e8
        rec.slippage_bps = [round((f.price / ref - 1) * BPS, 1) for f in fills]
    run.say(f"  {m.name}: round trip cost {-rec.nav_change:.4f} USD, fills {[f.to_json() for f in rec.fills] or 'not available here'}")
    run.record.markets[m.name] = rec
    run.save()
    return rec


def every_market(run: Run, vault: Vault, markets: Sequence[Market], band_edge_on: Market | None = None) -> None:
    """A round trip on every perp and every test token of `markets` (`band_edge_on` at the band's edge); a spot pair
    whose one lot is worth the dust rule's limit or more is left out; misses are noted, not fatal."""
    tokens = test_tokens(run, markets)
    coarse = [m.name for m in markets if m.is_spot and m not in tokens and m.name not in run.settings.skip]
    if coarse:
        run.note(
            f"not traded, one lot is worth {run.settings.max_lot_usd} USD or more (its fee's remainder could not be sold): {', '.join(coarse)}"
        )
    failed = []
    for m in markets:
        if run.record.market_done(m.name) or m.name in run.settings.skip or (m.is_spot and m not in tokens):
            continue
        run.say(f"  -- {m.name}")
        rec = round_trip(run, vault, m, band_edge=m is band_edge_on)
        if not rec.filled or not rec.closed:
            failed.append(m.name)
    if failed:
        run.note(f"markets that did not fill or close: {', '.join(failed)} (see the market table)")
    else:
        run.expect(True, "every market traded filled and sold back or closed")


# ---------------------------------------------------------------- the stop


def stop_with_positions_and_distribute(run: Run, part: str, vault: Vault, opens: Sequence[Market]) -> None:
    """Sells every token back and checks that no spot balance would leave dust; then positions on `opens` and a resting
    buy, and the leader stops the vault; D2 closes the rest and distributes. Checks the stop, the closes, that every
    holder was paid the same per share (less a depositor's performance fee) and that only dust under one lot per token
    is left."""
    leader, d2 = run.leader, run.d2
    markets = run.vault_markets(part)
    sell_every_token(run, vault, markets)
    require_clean_spot(run, vault, markets)
    resting_on = next(m for m in test_tokens(run, markets) if m not in opens)
    # Spot USDC for every buy at once: a buy's debit lands after its block, so a check per order would read the balance
    # before the last buy took its part.
    spot_buys = [m for m in opens if m.is_spot] + [resting_on]
    for m in spot_buys:
        make_room(run, vault, [m])
    leader.fund_spot(vault, sum(leader.order(vault, m, Side.BUY, 11).notional for m in spot_buys) + 3 * USDC)
    for m in opens:
        if m.kind is MarketKind.HIP3:
            leader.fund_dex(vault, m.dex, usd(15))
        leader.trade(vault, m, Side.BUY, 11 if m.is_spot else 12, wait=False)
    leader.rest(vault, resting_on, Side.BUY, 11, run.next_cloid())
    open_now = [str(p) for p in vault.positions(opens)]
    run.expect(len(open_now) == len(opens), "positions are open before the stop", ", ".join(open_now))
    orders = vault.resting()
    by_coin = {m.coin: m for m in markets}
    run.expect(len(orders) == 1, "one resting order", orders)
    receipt = leader.stop(vault, {by_coin[c]: oid for c, oid in orders.items()})
    run.expect(vault.stopped(), "stopped")
    record = run.vault_record(part)
    record.stop_tx = receipt.tx
    reasons = vault.emergency_reasons(receipt)
    record.stop_reason = reasons[0] if reasons else None
    run.save()
    run.expect(rules.leader_stop(reasons), "the leader's stop (the site's Retire): EmergencyTriggered with reason 1", reasons)
    rounds = d2.close_everything(vault, markets)
    left = [str(p) for p in vault.positions(markets) if not p.market.is_spot or vault.holding(p.market).whole_lots_value >= usd(10)]
    run.expect(not left, "no positions and no saleable token balance left", f"{rounds} rounds of emergencyClose, left {left}")
    run.expect(not vault.resting(), "no resting orders", vault.resting())
    holders = vault.holders(run.platform.roles)
    paid = d2.distribute_all(vault, leader)
    _check_distribution(run, vault, paid)
    remainder = vault.unsellable(markets)
    tokens = len(vault.tracked_markets(markets))
    run.expect(
        vault.nav() - remainder < USDC // 5, "nothing but unsellable dust left in the vault", f"{Usd(vault.nav())}, dust {Usd(remainder)}"
    )
    run.expect(
        remainder < max(tokens, 1) * usd(run.settings.max_lot_usd),
        f"the dust left is under one lot of each of the {tokens} token(s) the vault traded",
        Usd(remainder),
    )
    record.dust_left_usd = to_usd(remainder)
    record.shares_at_stop = {r.value: to_shares(x) for r, x in holders.items()}
    record.paid_per_share = {run.platform.role_of(a): d.per_share / USDC for a, d in paid.items()}


def _check_distribution(run: Run, vault: Vault, paid: dict[str, Distribution]) -> None:
    fees = {a: d for a, d in paid.items() if d.fee_to_leader or d.fee_to_platform}
    if fees:
        run.note(
            "DistributionFeePaid: "
            + ", ".join(
                f"{run.platform.role_of(a)} paid {Usd(d.fee_to_leader)} to W1 and {Usd(d.fee_to_platform)} to the platform"
                for a, d in fees.items()
            )
        )
    else:
        run.note("no DistributionFeePaid: no holder had a gain on their entry price")
    per_share = {run.platform.role_of(a): d.per_share for a, d in paid.items()}
    shares = {run.platform.role_of(a): d.shares for a, d in paid.items()}
    required = frozenset({Role.W1.value, Role.D2.value, Role.R.value, Role.FEE_ROUTER.value})
    run.expect(
        rules.paid_alike(per_share, shares, vault.performance_fee_bps(), required),
        "every holder was paid the same per share (less a depositor's performance fee), FeeRouter and R included",
        ", ".join(f"{w} {x / USDC:.6f}" for w, x in per_share.items()),
    )
