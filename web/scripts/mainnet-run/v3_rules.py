"""The rules the run holds every fill, every withdrawal request and every payout to, checked from the platform's
hooks so the scenario only says what is done: the trading fee of an order, the fixed closing charge of a request per
market (VaultMath.exit with the factory's closing bands), and a withdrawal paid exactly the amount it fixed."""

from __future__ import annotations

from openvaults import ChainError, Fill, Payout, Quote, Request, Slice, Tif, Vault
from openvaults.units import BPS, Shares, Usd

from v3_run import Run


def trading_fee_rule(run: Run) -> None:
    """Installs the three hooks on the run's platform."""
    run.platform.on_fill = lambda vault, fill: check_fill(run, vault, fill)
    run.platform.on_request = lambda vault, request: check_request(run, vault, request)
    run.platform.on_payout = lambda vault, payout, first: check_payout(run, vault, payout, first)


def check_fill(run: Run, vault: Vault, fill: Fill) -> None:
    """The trading-fee rule on one order: an IOC pays min(notional, cap) × rate × the leader's share, in the leader's
    shares at the withdrawal price, to the FeeRouter and the leader referrer (their `tradeBps`); a resting order pays
    nothing; a closing order the leader cannot pay for pays nothing; nobody else's price moves."""
    o, before, fee, name = fill.order, fill.before, fill.fee, fill.order.market.name
    t, trade_bps = run.platform.factory.tunables(), run.platform.factory.referral_shares().trade_bps
    after = vault.holders(run.platform.roles)
    moved = before.holders["W1"] - after["W1"]
    run.say(f"  {o.side.value} {o.lots} lots of {name} at {o.price / 1e8:g} ({Usd(o.notional)}){' reduce-only' if o.reduce_only else ''}"
            f"{' ' + o.tif.name if o.tif is not Tif.IOC else ''}: {fill}")
    if o.tif is not Tif.IOC:
        run.expect(fee is None and moved == 0 and after["FeeRouter"] == before.holders["FeeRouter"], f"{name}: a resting order pays no trading fee")
        return
    expected = min(o.notional, before.cap) * t.platform_trade_fee_bps * before.holders["W1"] // (BPS * before.supply)
    if o.closing and fee is None:
        run.expect(moved == 0 and after["FeeRouter"] == before.holders["FeeRouter"], f"{name}: a closing order the leader cannot pay for pays nothing",
                   f"expected fee {Usd(expected)}")
        return
    binds = o.notional > before.cap
    run.expect(fee is not None and abs(fill.fee_usd - expected) <= (expected // 200 + 1 if binds else 0),
               f"{name}: trading fee = min(notional, cap) × {t.platform_trade_fee_bps} bps × leader share",
               f"{Usd(fill.fee_usd)}, expected {Usd(expected)}{' (cap binds)' if binds else ''}")
    if fee is None:
        return
    run.expect(moved == fee.shares and after["FeeRouter"] - before.holders["FeeRouter"] == fee.platform_shares
               and after["R"] - before.holders["R"] == fee.referral_shares and after["D1"] == before.holders["D1"] and after["D2"] == before.holders["D2"],
               f"{name}: the fee's shares left W1 for the FeeRouter and R only",
               f"W1 -{Shares(moved)}, FeeRouter +{Shares(fee.platform_shares)}, R +{Shares(fee.referral_shares)}")
    want_ref = 0 if before.leader_locked or not before.referrer_active else fee.shares * trade_bps // BPS
    run.expect(fee.referral_shares == want_ref, f"{name}: R's part is {trade_bps} bps of the fee's shares", Shares(fee.referral_shares))
    run.expect(vault.supply() == before.supply, f"{name}: the supply is unchanged")
    worth = fee.shares * before.quote.withdrawal // 10**30
    if before.joins_token:
        # A buy that activates a spot pair makes the token the vault already holds (HYPE kept for HyperCore gas) part
        # of the NAV in the same call: the fee's shares are priced on the NAV before it joined, less what is unsellable
        # of it after (CoreValuation.quoteSkew), so the leader gives a few more shares, and the deposit price moves.
        run.note(f"{name}: the order activated the pair and the vault's own {vault.position(o.market)} ({fill.joined_usd:.4f} USD) joined the NAV; "
                 f"the fee's shares are worth {Usd(worth)} for a fee of {Usd(fill.fee_usd)} (priced on the NAV before it joined, less its unsellable part); "
                 f"the quotes moved with it")
        return
    run.expect(abs(worth - fill.fee_usd) <= max(2, fill.fee_usd // 500), f"{name}: the shares are worth the fee at the withdrawal price",
               f"{Usd(worth)} for {Usd(fill.fee_usd)}")
    prices_unchanged(run, vault, fill.receipt.block, before.quote, name)


def prices_unchanged(run: Run, vault: Vault, block: int, before: Quote, name: str) -> None:
    """The holders' prices the order's block left: read at that block (the fee moved shares, nothing else), with a
    small tolerance when the RPC cannot answer for a past block."""
    try:
        q = vault.quote(hex(block))
        run.expect(q == before, f"{name}: deposit and withdrawal prices unchanged to the unit in the order's block", f"{q.deposit / 1e18:.9f}/{q.withdrawal / 1e18:.9f}")
    except ChainError:
        q = vault.quote()
        run.expect(abs(q.deposit / before.deposit - 1) < 5e-4 and abs(q.withdrawal / before.withdrawal - 1) < 5e-4,
                   f"{name}: deposit and withdrawal prices within 0.05%", f"{q.deposit / 1e18:.9f}/{q.withdrawal / 1e18:.9f} (the RPC gave no past block)")


def request_slices(run: Run, vault: Vault, r: Request) -> tuple[list[Slice], bool]:
    """The request's share of every position and balance as the contract priced it: from the state at the end of the
    block before the request's (what the precompiles showed the call: HyperCore as of the block's start, the supply
    before the burn); when the RPC cannot answer for a past block, from the state now (the positions may have moved
    since: a tolerance applies). (slices, exact)."""
    markets = run.vault_markets(next(part for part, v in run.record.vaults.items() if v.address.lower() == vault.address.lower()))
    try:
        block = hex(r.receipt.block - 1)
        return vault.slices(markets, r.shares, vault.supply(block), block), True
    except ChainError:
        return vault.slices(markets, r.shares, vault.supply() + r.shares), False


def check_request(run: Run, vault: Vault, r: Request) -> None:
    """The fixed closing charge of one request, per market (VaultMath.exit): gross = burned shares × the exit price;
    for every market the vault holds, slice = the share of its position or balance, charge_m = slice × (the market's
    closing band + the taker fee + the close fee) / BPS; closeNotional = Σ slices; charge = min(Σ charge_m, gross);
    owed = gross − charge, and the record holds it. Nothing about the request depends on what any order fills."""
    t, fee = run.platform.factory.tunables(), vault.close_fee_bps()
    slices, exact = request_slices(run, vault, r)
    gross, notional, charge, paid = vault.exit_of(slices, r.shares, r.price)
    run.say(f"  withdrawal {r.id}: {Shares(r.shares)} burned at {r.price / 1e18:.6f} = {Usd(gross)} gross; share of the positions {Usd(r.close_notional)}, "
            f"charge {Usd(r.charge)}, owed {Usd(r.assets)}" + (f"; {len(r.rounds)} closing round sent in the same call" if r.rounds else "")
            + ("; paid in the same call" if r.payment else ""))
    for s in slices:
        run.say(f"    {s.market.name}: slice {Usd(s.notional)} × ({s.band_bps} band + {t.taker_fee_bps} taker + {fee} close fee) bps = {Usd(s.charge(t.taker_fee_bps, fee))}")
    if exact:
        run.expect(r.close_notional == notional and r.charge == charge and r.assets == paid,
                   f"withdrawal {r.id}: the closing charge is fixed at the request, per market, with the factory's bands (VaultMath.exit)",
                   f"charge {Usd(r.charge)} on {Usd(r.close_notional)}, owed {Usd(r.assets)} of {Usd(r.gross)}")
    else:
        room = max(notional // 200, 10)
        run.expect(abs(r.close_notional - notional) <= room and abs(r.charge - charge) <= room * 505 // BPS + 1 and r.assets == r.gross - r.charge,
                   f"withdrawal {r.id}: the closing charge is fixed at the request within 0.5% (the RPC gave no past block)",
                   f"charge {Usd(r.charge)} on {Usd(r.close_notional)} for an expected {Usd(charge)} on {Usd(notional)}")
    run.expect(r.gross == r.shares * r.price // 10**30, f"withdrawal {r.id}: gross = burned shares × the exit price", Usd(r.gross))
    w = vault.withdrawal(r.id)
    run.expect(w.owner.lower() == r.owner.lower() and w.shares == r.shares and w.price == r.price and w.assets == r.assets,
               f"withdrawal {r.id}: the record holds the request's shares, price and amount, final")


def check_payout(run: Run, vault: Vault, payout: Payout, first: int) -> None:
    """A withdrawal is paid exactly the amount its request fixed: `WithdrawalPaid.assets`, the record and what arrived
    on HyperEVM are the same number; the record is paid; nothing is owed on it any more."""
    q, p = payout.request, payout.payment
    record = vault.withdrawal(q.id)
    run.say(f"  withdrawal {q.id}: {payout}; paid in block {p.block}" + (f", {p.block - q.receipt.block} block(s) after the request" if p.block > q.receipt.block else ", in the request's own call"))
    for r in payout.rounds:
        run.say(f"    block {r.block}: {r}")
    run.expect(payout.as_quoted and record.assets == q.assets, f"withdrawal {q.id}: paid exactly the amount fixed at the request",
               f"{Usd(payout.received)} received, {Usd(p.assets)} paid, {Usd(q.assets)} owed")
    run.expect(record.paid, f"withdrawal {q.id}: the record is paid")
    run.expect(p.block >= q.receipt.block, f"withdrawal {q.id}: the payment came in the request's block or later", f"blocks {q.receipt.block} and {p.block}")
