"""The rules the run holds every fill, every withdrawal request and every payment to, checked from the platform's
hooks so the scenario only says what is done: the trading fee of an order; a request that locks its shares in the
queue (nothing fixed); every `WithdrawalPaid` at the paying call's exit price less the platform's close fee and the
round fee, each against its formula (VaultMath.closeFee, VaultMath.roundFee), with the USDC that left the vault
matching the events."""

from __future__ import annotations

from dataclasses import dataclass, replace

from openvaults import ChainError, Fill, Market, Payment, Payout, Quote, Request, Tif, Vault, events, transfers
from openvaults.chain import USDC
from openvaults.units import BPS, Shares, Usd

from v3_run import Run

PRICE_SCALE = 10**30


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
    worth = fee.shares * before.quote.withdrawal // PRICE_SCALE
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


# ---------------------------------------------------------------- withdrawals


def vault_markets_of(run: Run, vault: Vault) -> list[Market]:
    return run.vault_markets(next(part for part, v in run.record.vaults.items() if v.address.lower() == vault.address.lower()))


def perf_shares_moved(vault: Vault, receipt) -> int:
    """The performance-fee shares a call moved out of withdrawers' balances (not burned): `PerformanceFeeTaken`'s
    leader and platform parts and the referrers' `ReferralSharesPaid` on them."""
    moved = sum(int(e["leaderShares"]) + int(e["platformShares"]) for e in events(receipt, "OpenVault", "PerformanceFeeTaken", vault.address))
    payers = {str(e["user"]).lower() for e in events(receipt, "OpenVault", "PerformanceFeeTaken", vault.address)}
    moved += sum(int(e["shares"]) for e in events(receipt, "OpenVault", "ReferralSharesPaid", vault.address) if str(e["user"]).lower() in payers)
    return moved


def check_request(run: Run, vault: Vault, r: Request) -> None:
    """One request: its shares are locked in the queue and stay in the supply and in the owner's balance; the record
    holds the owner, the shares, the block and nothing paid but what the call itself paid; `Withdrawn.price` is the
    exit price the call saw; when the call paid the request whole, `minAssets` was respected. The call's payments (its
    own or an earlier record's) are checked by `check_payout` with the rest of each record's payments."""
    block, receipt = r.receipt.block, r.receipt
    w = vault.withdrawal(r.id)
    calls_payments = vault.payments_of(receipt)
    paid_all = sum(p.shares for p in calls_payments)
    paid_own = sum(p.shares for p in calls_payments if p.owner.lower() == r.owner.lower())
    run.say(f"  withdrawal {r.id}: {Shares(r.shares)} locked at exit price {r.price / 1e18:.6f} (estimate {Usd(r.estimate)}, minAssets {Usd(r.min_assets)})"
            + (f"; {len(r.rounds)} closing round sent in the same call" if r.rounds else "")
            + (f"; paid {'whole' if r.paid_at_once else 'in part'} in the same call ({Usd(r.paid_in_call)})" if r.payments else "")
            + (f"; the call also paid {Usd(sum(p.assets for p in calls_payments if p.id != r.id))} on earlier records" if any(p.id != r.id for p in calls_payments) else ""))
    stamp = int(run.platform.chain.rpc("eth_getBlockByNumber", hex(block), False)["timestamp"], 16)  # type: ignore[index]
    run.expect(w.owner.lower() == r.owner.lower() and w.shares == r.shares and w.requested_block == block and w.requested_at == stamp,
               f"withdrawal {r.id}: the record holds the owner, the shares, the request's block and time",
               f"{Shares(w.shares)}, block {w.requested_block}, at {w.requested_at}")
    own = [p for p in calls_payments if p.id == r.id]
    run.expect(w.paid_shares == sum(p.shares for p in own) and w.paid_assets == sum(p.assets for p in own),
               f"withdrawal {r.id}: the record's paid shares and assets are what the call paid it (nothing else is fixed)",
               f"{Shares(w.paid_shares)} for {Usd(w.paid_assets)}")
    try:
        pre = hex(block - 1)
        locked0, owner_locked0 = vault.locked_shares(pre), vault.locked_of(r.owner, pre)
        supply0, balance0, price0 = vault.supply(pre), vault.balance_of(r.owner, pre), vault.quote(pre).withdrawal
        at = hex(block)
        locked1, owner_locked1, supply1, balance1 = vault.locked_shares(at), vault.locked_of(r.owner, at), vault.supply(at), vault.balance_of(r.owner, at)
        moved = perf_shares_moved(vault, receipt)
        run.expect(locked1 == locked0 + r.shares - paid_all and owner_locked1 == owner_locked0 + r.shares - paid_own,
                   f"withdrawal {r.id}: lockedShares and the owner's locked shares went up by the request (less what the call paid)",
                   f"lockedShares {Shares(locked0)} to {Shares(locked1)}, the owner's {Shares(owner_locked0)} to {Shares(owner_locked1)}")
        run.expect(supply1 == supply0 - paid_all + moved and balance1 == balance0 - paid_own,
                   f"withdrawal {r.id}: the shares stay in the supply and in the owner's balance (only the paid ones left, less the performance fee's)",
                   f"supply {Shares(supply0)} to {Shares(supply1)}, the owner {Shares(balance0)} to {Shares(balance1)}")
        run.expect(r.price == price0, f"withdrawal {r.id}: Withdrawn.price is the exit price the call saw (the end of the block before it)",
                   f"{r.price / 1e18:.9f} against {price0 / 1e18:.9f}")
    except ChainError:
        run.expect(vault.locked_of(r.owner) >= w.unpaid and vault.locked_shares() >= w.unpaid and vault.balance_of(r.owner) >= w.unpaid,
                   f"withdrawal {r.id}: the unpaid shares are locked and still the owner's (the RPC gave no past block: read now)",
                   f"{Shares(w.unpaid)} unpaid")
        q = vault.quote().withdrawal
        run.expect(abs(r.price / q - 1) < 5e-3, f"withdrawal {r.id}: Withdrawn.price is within 0.5% of the exit price now (the RPC gave no past block)",
                   f"{r.price / 1e18:.9f} against {q / 1e18:.9f}")
    if r.paid_at_once:
        run.expect(r.paid_in_call >= r.min_assets, f"withdrawal {r.id}: paid whole in its own call, minAssets respected",
                   f"{Usd(r.paid_in_call)} for a floor of {Usd(r.min_assets)}")


@dataclass(frozen=True)
class Expected:
    """What one `WithdrawalPaid` should say, from the state its call read: the shares the cash covered, the payout
    and the two fees, and the inputs (the exit price, the notional the fees are on, the supply and the locked shares
    before the record's burn, whether a round went out at or after the request)."""

    shares: int
    assets: int
    fee: int
    round_fee: int
    done: bool
    p_out: int
    notional: int
    supply: int
    locked: int
    round_due: bool
    last_round_block: int
    requested_block: int
    perf_shares: int


_expected_cache: dict[tuple[str, str], tuple[dict[tuple[int, int], Expected], bool]] = {}
_conserved: set[tuple[str, str]] = set()


def expected_payments(run: Run, vault: Vault, tx: str) -> tuple[dict[tuple[int, int], Expected], bool]:
    """Every `WithdrawalPaid` of a mined call against the contract's formulas, from the state the call read (the end
    of the block before it: P_out = quotePrices' exit price, the supply, lockedShares, lastRoundBlock, the records,
    the owners' entry prices, the cash on HyperEVM and the notional of the positions and tracked balances), walked in
    the order the call paid them (each payment lowers the cash, the supply and the locked shares for the next). When
    the RPC gives no past block, the same inputs are read now and a tolerance applies (`exact` False). Keyed by
    (id, log index)."""
    key = (vault.address.lower(), tx)
    if key in _expected_cache:
        return _expected_cache[key]
    receipt = run.platform.chain.receipt(tx)
    payments = vault.payments_of(receipt)
    markets = vault_markets_of(run, vault)
    owners = {p.owner.lower() for p in payments}
    try:
        at = hex(receipt.block - 1)
        p_out, supply, locked, last_round = vault.quote(at).withdrawal, vault.supply(at), vault.locked_shares(at), vault.last_round_block(at)
        notional, cash = vault.close_base(markets, at), vault.cash(at)
        records = {p.id: vault.withdrawal(p.id, at) for p in payments}
        entries = {o: vault.entry_price(o, at) for o in owners}
        perf_bps, close_bps = vault.performance_fee_bps(at), vault.close_fee_bps(at)
        # A request made by this call locks its shares and opens its record before the call pays the queue: the
        # payments see those shares locked, and the new record (absent at the block before) as the call left it
        # plus what the call paid it, requested in this block.
        for w in events(receipt, "OpenVault", "Withdrawn", vault.address):
            locked += int(w["shares"])
            rid = int(w["id"])
            if rid in records:
                after = vault.withdrawal(rid, hex(receipt.block))
                records[rid] = replace(after, paid_shares=after.paid_shares - sum(p.shares for p in payments if p.id == rid))
        exact = True
    except ChainError:
        p_out, supply, locked, last_round = vault.quote().withdrawal, vault.supply(), vault.locked_shares(), vault.last_round_block()
        notional, cash = vault.close_base(markets), vault.cash()
        records = {p.id: vault.withdrawal(p.id) for p in payments}
        entries = {o: vault.entry_price(o) for o in owners}
        perf_bps, close_bps = vault.performance_fee_bps(), vault.close_fee_bps()
        # The records show the payments done: put them back for the walk; the supply and the locked shares the same.
        supply += sum(p.shares for p in payments)
        locked += sum(p.shares for p in payments)
        cash += sum(p.assets + p.fee for p in payments)
        exact = False
    taker = run.platform.factory.tunables().taker_fee_bps
    exempt = {vault.leader().lower(), run.platform.deployments.fee_router.lower()}
    out: dict[tuple[int, int], Expected] = {}
    for p in payments:
        rec = records[p.id]
        unpaid = rec.unpaid if exact else rec.unpaid + p.shares
        payable = unpaid if unpaid * p_out // PRICE_SCALE <= cash else cash * PRICE_SCALE // p_out
        entry = entries[p.owner.lower()]
        perf = 0 if p.owner.lower() in exempt or perf_bps == 0 or p_out <= entry else p.shares * (p_out - entry) * perf_bps // (p_out * BPS)
        gross = (p.shares - perf) * p_out // PRICE_SCALE
        fee = 0 if notional == 0 or close_bps == 0 or supply == 0 else min(gross, notional * close_bps // BPS * p.shares // supply)
        due = last_round >= rec.requested_block
        round_fee = 0
        if due and notional and taker and supply and locked < supply:
            round_fee = min(gross - fee, notional * taker // BPS * p.shares // supply * (supply - locked) // supply)
        out[(p.id, p.index)] = Expected(payable, gross - fee - round_fee, fee, round_fee, p.shares == unpaid, p_out, notional, supply, locked, due,
                                        last_round, rec.requested_block, perf)
        cash -= (gross - fee - round_fee) + fee
        supply -= p.shares - perf
        locked -= p.shares
    _expected_cache[key] = (out, exact)
    return out, exact


def check_payment(run: Run, vault: Vault, p: Payment) -> None:
    """One `WithdrawalPaid` against the formula: shares = what the cash covered at P_out (the record whole when it
    fits); assets = (shares − performance fee shares) × P_out − fee − roundFee; fee = min(payout, closeFeeBps × notional
    × shares / supply); roundFee = min(payout − fee, takerFeeBps × notional × shares / supply × (supply − lockedShares)
    / supply) only once a round went out at or after the request (lastRoundBlock >= requestedBlock), else 0. Exact
    when the RPC answers for the block before the call; else within 0.5% of the gross plus 10 units, read now."""
    expected, exact = expected_payments(run, vault, p.tx)
    e = expected[(p.id, p.index)]
    how = "" if exact else " (within 0.5% + 10 units: the RPC gave no past block, the inputs were read now)"
    room = 0 if exact else e.assets // 200 + 10
    run.say(f"    block {p.block}: {p}; P_out {e.p_out / 1e18:.6f}, positions {Usd(e.notional)}, supply {Shares(e.supply)}, locked {Shares(e.locked)}, "
            f"lastRoundBlock {e.last_round_block} against request block {e.requested_block}" + (f", performance fee {Shares(e.perf_shares)}" if e.perf_shares else ""))
    run.expect(abs(p.shares - e.shares) <= (0 if exact else e.shares // 200 + 1) and p.done == e.done,
               f"withdrawal {p.id}: the payment took the shares the cash covered at P_out ({'the record whole' if e.done else 'a part'}){how}",
               f"{Shares(p.shares)} against {Shares(e.shares)}")
    run.expect(abs(p.assets - e.assets) <= room, f"withdrawal {p.id}: assets = shares × P_out of the paying call − fee − roundFee{how}",
               f"{Usd(p.assets)} against {Usd(e.assets)}")
    run.expect(abs(p.fee - e.fee) <= room, f"withdrawal {p.id}: fee = min(payout, closeFeeBps × the paid shares' slice of the positions){how}",
               f"{Usd(p.fee)} against {Usd(e.fee)}")
    if e.round_due:
        run.expect(abs(p.round_fee - e.round_fee) <= room,
                   f"withdrawal {p.id}: roundFee = takerFeeBps × the slice × (supply − lockedShares) / supply: a round went out at block {e.last_round_block}, "
                   f"at or after the request's {e.requested_block}{how}", f"{Usd(p.round_fee)} against {Usd(e.round_fee)}")
    else:
        run.expect(p.round_fee == 0, f"withdrawal {p.id}: no round fee: no closing round went out at or after the request (lastRoundBlock {e.last_round_block} < {e.requested_block})",
                   Usd(p.round_fee))
    conserved(run, vault, p.tx)


def conserved(run: Run, vault: Vault, tx: str) -> None:
    """The USDC that left the vault in a paying call is what its `WithdrawalPaid`s say: a transfer to each owner of
    what they were paid, one to the FeeRouter of the call's close fees, nothing else; and the FeeRouter's balance
    went up by the fees over the block (when the RPC answers for past blocks)."""
    key = (vault.address.lower(), tx)
    if key in _conserved:
        return
    _conserved.add(key)
    receipt = run.platform.chain.receipt(tx)
    payments = vault.payments_of(receipt)
    fee_router = run.platform.deployments.fee_router.lower()
    out: dict[str, int] = {}
    for sender, to, amount in transfers(receipt):
        if sender.lower() == vault.address.lower():
            out[to.lower()] = out.get(to.lower(), 0) + amount
    want: dict[str, int] = {}
    for p in payments:
        want[p.owner.lower()] = want.get(p.owner.lower(), 0) + p.assets
    fees = sum(p.fee for p in payments)
    if fees:
        want[fee_router] = want.get(fee_router, 0) + fees
    names = {a.lower(): w for w, a in run.platform.roles.items()}
    run.expect(out == {k: v for k, v in want.items() if v}, "conservation: the USDC that left the vault in the call is the payments' assets and the close fees, nothing else",
               f"left {Usd(sum(out.values()))}: " + ", ".join(f"{names.get(a, a[:10])} {Usd(v)}" for a, v in out.items()))
    try:
        before = run.platform.chain.get(USDC, "balanceOf(address)", fee_router, block=hex(receipt.block - 1))
        after = run.platform.chain.get(USDC, "balanceOf(address)", fee_router, block=hex(receipt.block))
        run.expect(after - before == fees, "conservation: the FeeRouter's USDC went up by the call's close fees over the block", f"+{Usd(after - before)} for {Usd(fees)}")
    except ChainError:
        run.note("the FeeRouter's balance over the block could not be read (the RPC gave no past block); the call's transfers were checked")


def check_payout(run: Run, vault: Vault, payout: Payout, first: int) -> None:
    """A withdrawal from the request to its last payment: every `WithdrawalPaid` of the record against the formula
    (`check_payment`), the record paid whole and its totals the payments' sums, what arrived on HyperEVM the payments'
    assets, every payment in the request's block or later."""
    q = payout.request
    record = vault.withdrawal(q.id)
    run.say(f"  withdrawal {q.id}: {payout}")
    for r in payout.rounds:
        run.say(f"    block {r.block}: {r}")
    for p in payout.payments:
        check_payment(run, vault, p)
    run.expect(payout.done and record.paid and record.paid_shares == payout.paid_shares == q.shares and record.paid_assets == payout.paid_assets,
               f"withdrawal {q.id}: paid whole; the record's paid shares and assets are the payments' sums",
               f"{Shares(record.paid_shares)} for {Usd(record.paid_assets)} in {len(payout.payments)} payment(s)")
    run.expect(payout.as_paid, f"withdrawal {q.id}: what arrived on HyperEVM is what the payments said", f"{Usd(payout.received)} for {Usd(payout.paid_assets)}")
    run.expect(all(p.block >= q.receipt.block for p in payout.payments) and all(a.block < b.block or (a.block == b.block and a.index < b.index)
                                                                                  for a, b in zip(payout.payments, payout.payments[1:])),
               f"withdrawal {q.id}: the payments came in the request's block or later, in order",
               f"blocks {q.receipt.block} then {[p.block for p in payout.payments]}")
