"""The rules the run holds every fill, every withdrawal request and every payout to, checked from the platform's
hooks so the scenario only says what is done: the trading fee of an order, the fixed closing charge of a request, and
a withdrawal paid for exactly the part of its closes that filled."""

from __future__ import annotations

from openvaults import ChainError, Fill, Payout, Quote, Request, Resolved, Tif, Vault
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


def check_request(run: Run, vault: Vault, r: Request) -> None:
    """The fixed closing charge of one request (VaultMath.exit): gross = burned shares × the exit price; charge =
    min(closeNotional × (band + taker fee + close fee) / BPS, gross); owed = gross − charge. The band is the one the
    withdrawer chose, read back from the record."""
    rate = vault.charge_bps(r.band_bps)
    gross = r.shares * r.price // 10**30
    charge = min(r.close_notional * rate // BPS, gross)
    run.say(f"  withdrawal {r.id}: {Shares(r.shares)} burned at {r.price / 1e18:.6f}, share of the positions {Usd(r.close_notional)}, band {r.band_bps} bps"
            + (f", closes for {Usd(r.closed_notional)} sent in the same call" if r.sent else ", no closes sent in the request's call"))
    run.expect(r.charge == charge and r.assets == gross - charge,
               f"withdrawal {r.id}: the closing charge is fixed at the request: {rate} bps ({r.band_bps} band + fees) of the share of the positions",
               f"charge {Usd(r.charge)} of {Usd(gross)}, owed {Usd(r.assets)}")
    w = vault.withdrawal(r.id)
    run.expect(w.max_slippage_bps == r.band_bps and w.shares == r.shares and w.assets == r.assets, f"withdrawal {r.id}: the record holds the request's band, shares and amount")


def check_payout(run: Run, vault: Vault, payout: Payout, first: int) -> None:
    """A withdrawal is paid for exactly the part of its closes that filled (VaultMath.resolve): every record paid;
    the resolution keeps paid × f and burned × f and returns the rest of the shares (burned and fee) uncharged; what
    arrived is what the record says; the reason names the outcome."""
    r, q = payout.resolution, payout.request
    records = vault.withdrawals()
    run.say(f"  withdrawal {q.id} resolved: {r}; {Usd(r.assets)} paid, {Shares(r.shares_returned)} back, {payout.calls} processWithdrawal call(s)")
    run.expect(all(w.paid for w in records), f"withdrawal {q.id}: every withdrawal record paid", f"{len(records)} records")
    kept = q.assets * r.filled_bps // BPS
    record = vault.withdrawal(q.id)  # after the resolution: the shares and the amount kept
    burned_kept = q.shares * r.filled_bps // BPS
    slack = q.assets // BPS + 2  # filledBps is rounded to a bp; the contract keeps paid × filled / sent exactly
    run.expect(abs(r.assets - kept) <= slack and record.assets == r.assets, f"withdrawal {q.id}: paid the filled part of what the request fixed",
               f"{Usd(r.assets)} of {Usd(q.assets)} at {r.filled_bps} bps")
    run.expect(abs(record.shares - burned_kept) <= q.shares // BPS + 2 and (r.filled_bps < BPS) == (r.shares_returned > 0),
               f"withdrawal {q.id}: the burned shares kept are the filled part, the rest returned", f"kept {Shares(record.shares)}, back {Shares(r.shares_returned)}")
    run.expect(r.reason is (Resolved.FULL if r.filled else Resolved.UNFILLED) or vault.stopped(), f"withdrawal {q.id}: the reason names the outcome", r.reason.name)
    run.expect(payout.received == r.assets == sum(w.assets for w in records if w.id == q.id), f"withdrawal {q.id}: received exactly what the record owes",
               Usd(payout.received))
