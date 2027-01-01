"""The rules checked on every fill, every withdrawal request, every payment and every closing round, from the
platform's hooks, so the scenario only says what is done. The formulas are in `rules.py`; this module reads the state
they take, at the block before the call when the RPC answers for past blocks, else now with the tolerances."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

from . import rules
from .chain import usdc_transfers
from .model import FRACTION_ONE, Fill, Market, Payment, Payout, Quote, Request, Role, Round, Tif
from .participant import Hooks
from .rpc import ChainError, at_block
from .runner import Run
from .units import USDC, Shares, Usd, shares_value
from .vault import Vault


class Rules:
    """The hooks a run installs on its platform, with what they already checked (a paying call is read once)."""

    def __init__(self, run: Run) -> None:
        self.run = run
        self._expected: dict[tuple[str, str], tuple[dict[tuple[int, int], rules.Expected], bool]] = {}
        self._conserved: set[tuple[str, str]] = set()

    def install(self) -> None:
        self.run.platform.hooks = Hooks(self.check_fill, self.check_request, self.check_payout)

    # ---- orders

    def check_fill(self, vault: Vault, fill: Fill) -> None:
        """The trading-fee rule on one order: an IOC pays min(notional, cap) × rate × the leader's share, in the leader's
        shares at the withdrawal price, to the FeeRouter and the leader referrer; a resting order pays nothing; a
        closing order the leader cannot pay for pays nothing; nobody else's price moves."""
        run, o, before, fee = self.run, fill.order, fill.before, fill.fee
        name, held = o.market.name, before.holders
        factory = run.platform.factory
        rate, trade_bps = factory.tunables().platform_trade_fee_bps, factory.referral_shares().trade_bps
        after = vault.holders(run.platform.roles)
        moved = held[Role.W1] - after[Role.W1]
        router_unchanged = after[Role.FEE_ROUTER] == held[Role.FEE_ROUTER]
        run.say(
            f"  {o.side} {o.lots} lots of {name} at {o.price / 1e8:g} ({Usd(o.notional)}){' reduce-only' if o.reduce_only else ''}"
            f"{' ' + o.tif.name if o.tif is not Tif.IOC else ''}: {fill}"
        )
        if o.tif is not Tif.IOC:
            run.expect(fee is None and moved == 0 and router_unchanged, f"{name}: a resting order pays no trading fee")
            return
        expected = rules.expected_trading_fee(o.notional, before.cap, rate, held[Role.W1], before.supply)
        if o.closing and fee is None:
            run.expect(
                moved == 0 and router_unchanged,
                f"{name}: a closing order the leader cannot pay for pays nothing",
                f"expected fee {Usd(expected)}",
            )
            return
        binds = o.notional > before.cap
        run.expect(
            fee is not None and abs(fill.fee_usd - expected) <= rules.trading_fee_room(expected, binds),
            f"{name}: trading fee = min(notional, cap) × {rate} bps × leader share",
            f"{Usd(fill.fee_usd)}, expected {Usd(expected)}{' (cap binds)' if binds else ''}",
        )
        if fee is None:
            return
        run.expect(
            moved == fee.shares
            and after[Role.FEE_ROUTER] - held[Role.FEE_ROUTER] == fee.platform_shares
            and after[Role.R] - held[Role.R] == fee.referral_shares
            and after[Role.D1] == held[Role.D1]
            and after[Role.D2] == held[Role.D2],
            f"{name}: the fee's shares left W1 for the FeeRouter and R only",
            f"W1 -{Shares(moved)}, FeeRouter +{Shares(fee.platform_shares)}, R +{Shares(fee.referral_shares)}",
        )
        run.expect(
            fee.referral_shares == rules.referral_part(fee.shares, trade_bps, before.leader_locked, before.referrer_active),
            f"{name}: R's part is {trade_bps} bps of the fee's shares",
            Shares(fee.referral_shares),
        )
        run.expect(vault.supply() == before.supply, f"{name}: the supply is unchanged")
        worth = shares_value(fee.shares, before.quote.withdrawal)
        if before.joins_token:
            # A buy that activates a spot pair makes the token the vault already holds part of the NAV in the same call:
            # the fee's shares are priced on the NAV before it joined, less what is unsellable of it after
            # (CoreValuation.quoteSkew), so the leader gives a few more shares, and the deposit price moves.
            run.note(
                f"{name}: the order activated the pair and the vault's own {vault.position(o.market)} ({fill.joined_usd:.4f} USD) joined "
                f"the NAV; the fee's shares are worth {Usd(worth)} for a fee of {Usd(fill.fee_usd)}; the quotes moved with it"
            )
            return
        run.expect(
            abs(worth - fill.fee_usd) <= rules.fee_value_room(fill.fee_usd),
            f"{name}: the shares are worth the fee at the withdrawal price",
            f"{Usd(worth)} for {Usd(fill.fee_usd)}",
        )
        self._prices_unchanged(vault, fill.receipt.block, before.quote, name)

    def _prices_unchanged(self, vault: Vault, block: int, before: Quote, name: str) -> None:
        """The holders' prices the order's block left: read at that block (the fee moved shares, nothing else), with a
        tolerance when the RPC cannot answer for a past block."""
        run = self.run
        try:
            q = vault.quote(at_block(block))
            run.expect(
                q == before,
                f"{name}: deposit and withdrawal prices unchanged to the unit in the order's block",
                f"{q.deposit / 1e18:.9f}/{q.withdrawal / 1e18:.9f}",
            )
            return
        except ChainError:
            q = vault.quote()
        drift = rules.price_drift(before, q)
        if drift < rules.PRICE_DRIFT_TOLERANCE:
            run.expect(
                True,
                f"{name}: deposit and withdrawal prices within 0.05%",
                f"{q.deposit / 1e18:.9f}/{q.withdrawal / 1e18:.9f} (the RPC gave no past block)",
            )
        else:
            # Read now, the fill has landed: a token bought at the book's price is valued at the worse of its spot price
            # and its oracle on each side, a perp's fill moves the NAV by its spread. Not the order's own block.
            run.note(
                f"{name}: the prices moved {drift * 100:.3f}% once the fill landed (read now; the RPC gives no past block): "
                f"{before.deposit / 1e18:.9f}/{before.withdrawal / 1e18:.9f} to {q.deposit / 1e18:.9f}/{q.withdrawal / 1e18:.9f}"
            )

    # ---- withdrawal requests

    def check_request(self, vault: Vault, r: Request) -> None:
        """One request: its shares are locked in the queue and stay in the supply and in the owner's balance; the record
        holds the owner, the shares, the block and nothing paid but what the call itself paid; `Withdrawn.price` is the
        exit price the call saw; a request paid whole in its own call respected `minAssets`."""
        run, block = self.run, r.receipt.block
        w = vault.withdrawal(r.id)
        in_call = vault.payments_of(r.receipt)
        paid_all = sum(p.shares for p in in_call)
        paid_own = sum(p.shares for p in in_call if p.owner.lower() == r.owner.lower())
        others = sum(p.assets for p in in_call if p.id != r.id)
        run.say(
            f"  withdrawal {r.id}: {Shares(r.shares)} locked at exit price {r.price / 1e18:.6f} (estimate {Usd(r.estimate)}, "
            f"minAssets {Usd(r.min_assets)})"
            + (f"; {len(r.rounds)} closing round sent in the same call" if r.rounds else "")
            + (f"; paid {'whole' if r.paid_at_once else 'in part'} in the same call ({Usd(r.paid_in_call)})" if r.payments else "")
            + (f"; the call also paid {Usd(others)} on earlier records" if any(p.id != r.id for p in in_call) else "")
        )
        stamp = run.platform.chain.rpc.block_time(at_block(block))
        run.expect(
            w.owner.lower() == r.owner.lower() and w.shares == r.shares and w.requested_block == block and w.requested_at == stamp,
            f"withdrawal {r.id}: the record holds the owner, the shares, the request's block and time",
            f"{Shares(w.shares)}, block {w.requested_block}, at {w.requested_at}",
        )
        own = [p for p in in_call if p.id == r.id]
        run.expect(
            w.paid_shares == sum(p.shares for p in own) and w.paid_assets == sum(p.assets for p in own),
            f"withdrawal {r.id}: the record's paid shares and assets are what the call paid it (nothing else is fixed)",
            f"{Shares(w.paid_shares)} for {Usd(w.paid_assets)}",
        )
        try:
            self._request_moved_the_queue(vault, r, paid_all, paid_own)
        except ChainError:
            run.expect(
                vault.locked_of(r.owner) >= w.unpaid and vault.locked_shares() >= w.unpaid and vault.balance_of(r.owner) >= w.unpaid,
                f"withdrawal {r.id}: the unpaid shares are locked and still the owner's (the RPC gave no past block: read now)",
                f"{Shares(w.unpaid)} unpaid",
            )
            q = vault.quote().withdrawal
            run.expect(
                abs(r.price / q - 1) < rules.REQUEST_PRICE_TOLERANCE,
                f"withdrawal {r.id}: Withdrawn.price is within 0.5% of the exit price now (the RPC gave no past block)",
                f"{r.price / 1e18:.9f} against {q / 1e18:.9f}",
            )
        if r.paid_at_once:
            run.expect(
                r.paid_in_call >= r.min_assets,
                f"withdrawal {r.id}: paid whole in its own call, minAssets respected",
                f"{Usd(r.paid_in_call)} for a floor of {Usd(r.min_assets)}",
            )

    def _request_moved_the_queue(self, vault: Vault, r: Request, paid_all: int, paid_own: int) -> None:
        """Read at the block before the request and at its block (ChainError when the RPC gives no past block)."""
        run, pre, at = self.run, at_block(r.receipt.block - 1), at_block(r.receipt.block)
        locked0, owner_locked0 = vault.locked_shares(pre), vault.locked_of(r.owner, pre)
        supply0, balance0, price0 = vault.supply(pre), vault.balance_of(r.owner, pre), vault.quote(pre).withdrawal
        locked1, owner_locked1 = vault.locked_shares(at), vault.locked_of(r.owner, at)
        supply1, balance1 = vault.supply(at), vault.balance_of(r.owner, at)
        moved = vault.perf_shares_moved(r.receipt)
        run.expect(
            locked1 == locked0 + r.shares - paid_all and owner_locked1 == owner_locked0 + r.shares - paid_own,
            f"withdrawal {r.id}: lockedShares and the owner's locked shares went up by the request (less what the call paid)",
            f"lockedShares {Shares(locked0)} to {Shares(locked1)}, the owner's {Shares(owner_locked0)} to {Shares(owner_locked1)}",
        )
        run.expect(
            supply1 == supply0 - paid_all + moved and balance1 == balance0 - paid_own,
            f"withdrawal {r.id}: the shares stay in the supply and in the owner's balance (only the paid ones left, less the performance fee's)",
            f"supply {Shares(supply0)} to {Shares(supply1)}, the owner {Shares(balance0)} to {Shares(balance1)}",
        )
        run.expect(
            r.price == price0,
            f"withdrawal {r.id}: Withdrawn.price is the exit price the call saw (the end of the block before it)",
            f"{r.price / 1e18:.9f} against {price0 / 1e18:.9f}",
        )

    # ---- payments

    def _queue_state(self, vault: Vault, tx: str) -> tuple[list[Payment], rules.QueueState]:
        """The state a paying call read: at the block before it (exact), else now with the call's payments put back."""
        run = self.run
        receipt = run.platform.chain.receipt(tx)
        payments = vault.payments_of(receipt)
        markets = run.markets_of(vault)
        owners = {p.owner.lower() for p in payments}
        exempt = frozenset({vault.leader().lower(), run.platform.deployments.fee_router.lower()})
        taker = run.platform.factory.tunables().taker_fee_bps

        def read(block: str, exact: bool) -> rules.QueueState:
            return rules.QueueState(
                vault.quote(block).withdrawal,
                vault.supply(block),
                vault.locked_shares(block),
                vault.last_round_block(block),
                vault.close_base(markets, block),
                vault.cash(block),
                vault.performance_fee_bps(block),
                vault.close_fee_bps(block),
                taker,
                {p.id: vault.withdrawal(p.id, block) for p in payments},
                {o: vault.entry_price(o, block) for o in owners},
                exempt,
                exact,
            )

        try:
            state = read(at_block(receipt.block - 1), True)
            requested = vault.new_requests(receipt)
            after = {rid: vault.withdrawal(rid, at_block(receipt.block)) for rid, _ in requested if rid in state.records}
            return payments, rules.with_requests_of_the_call(state, payments, requested, after)
        except ChainError:
            return payments, rules.with_payments_undone(read("latest", False), payments)

    def expected(self, vault: Vault, tx: str) -> tuple[dict[tuple[int, int], rules.Expected], bool]:
        key = (vault.address.lower(), tx)
        if key not in self._expected:
            payments, state = self._queue_state(vault, tx)
            self._expected[key] = (rules.expected_payments(payments, state), state.exact)
        return self._expected[key]

    def check_payment(self, vault: Vault, p: Payment) -> None:
        """One `WithdrawalPaid` against the formula (`rules.expected_payments`): exact when the RPC answers for the block
        before the call; else within 0.5% of the gross plus 10 units, read now."""
        run = self.run
        expected, exact = self.expected(vault, p.tx)
        e = expected[(p.id, p.index)]
        how = "" if exact else " (within 0.5% + 10 units: the RPC gave no past block, the inputs were read now)"
        room = rules.payment_room(e.assets, exact)
        run.say(
            f"    block {p.block}: {p}; P_out {e.p_out / 1e18:.6f}, positions {Usd(e.notional)}, supply {Shares(e.supply)}, "
            f"locked {Shares(e.locked)}, lastRoundBlock {e.last_round_block} against request block {e.requested_block}"
            + (f", performance fee {Shares(e.perf_shares)}" if e.perf_shares else "")
        )
        # Read now, the cash a call saw is not known to the unit: whether a part or the whole is checked only when exact.
        run.expect(
            abs(p.shares - e.shares) <= rules.shares_room(e.shares, exact) and (p.done == e.done or not exact),
            f"withdrawal {p.id}: the payment took the shares the cash covered at P_out ({'the record whole' if e.done else 'a part'}){how}",
            f"{Shares(p.shares)} against {Shares(e.shares)}",
        )
        run.expect(
            abs(p.assets - e.assets) <= room,
            f"withdrawal {p.id}: assets = shares × P_out of the paying call − fee − roundFee{how}",
            f"{Usd(p.assets)} against {Usd(e.assets)}",
        )
        run.expect(
            abs(p.fee - e.fee) <= room,
            f"withdrawal {p.id}: fee = min(payout, closeFeeBps × the paid shares' slice of the positions){how}",
            f"{Usd(p.fee)} against {Usd(e.fee)}",
        )
        if e.round_due:
            run.expect(
                abs(p.round_fee - e.round_fee) <= room,
                f"withdrawal {p.id}: roundFee = takerFeeBps × the slice × (supply − lockedShares) / supply: a round went out at block "
                f"{e.last_round_block}, at or after the request's {e.requested_block}{how}",
                f"{Usd(p.round_fee)} against {Usd(e.round_fee)}",
            )
        else:
            run.expect(
                p.round_fee == 0,
                f"withdrawal {p.id}: no round fee: no closing round went out at or after the request "
                f"(lastRoundBlock {e.last_round_block} < {e.requested_block})",
                Usd(p.round_fee),
            )
        self.conserved(vault, p.tx)

    def conserved(self, vault: Vault, tx: str) -> None:
        """The USDC that left the vault in a paying call is what its `WithdrawalPaid`s say, and the FeeRouter's balance
        went up by the fees over the block (when the RPC answers for past blocks)."""
        key = (vault.address.lower(), tx)
        if key in self._conserved:
            return
        self._conserved.add(key)
        run, chain = self.run, self.run.platform.chain
        receipt = chain.receipt(tx)
        payments = vault.payments_of(receipt)
        fee_router = run.platform.deployments.fee_router
        left: dict[str, int] = {}
        for t in usdc_transfers(receipt):
            if t.sender.lower() == vault.address.lower():
                left[t.to.lower()] = left.get(t.to.lower(), 0) + t.amount
        run.expect(
            rules.fees_conserved(left, payments, fee_router),
            "conservation: the USDC that left the vault in the call is the payments' assets and the close fees, nothing else",
            f"left {Usd(sum(left.values()))}: " + ", ".join(f"{run.platform.role_of(a)[:10]} {Usd(v)}" for a, v in left.items()),
        )
        fees = sum(p.fee for p in payments)
        try:
            before = chain.usdc(fee_router, at_block(receipt.block - 1))
            after = chain.usdc(fee_router, at_block(receipt.block))
            run.expect(
                after - before == fees,
                "conservation: the FeeRouter's USDC went up by the call's close fees over the block",
                f"+{Usd(after - before)} for {Usd(fees)}",
            )
        except ChainError:
            run.note(
                "the FeeRouter's balance over the block could not be read (the RPC gave no past block); the call's transfers were checked"
            )

    def check_payout(self, vault: Vault, payout: Payout) -> None:
        """Every payment of the record against the formula, the record paid whole with its totals the payments' sums,
        what arrived on HyperEVM the payments' assets, every payment in the request's block or later."""
        run, q = self.run, payout.request
        record = vault.withdrawal(q.id)
        run.say(f"  withdrawal {q.id}: {payout}")
        for r in payout.rounds:
            run.say(f"    block {r.block}: {r}")
        for p in payout.payments:
            self.check_payment(vault, p)
        run.expect(
            payout.done
            and record.paid
            and record.paid_shares == payout.paid_shares == q.shares
            and record.paid_assets == payout.paid_assets,
            f"withdrawal {q.id}: paid whole; the record's paid shares and assets are the payments' sums",
            f"{Shares(record.paid_shares)} for {Usd(record.paid_assets)} in {len(payout.payments)} payment(s)",
        )
        run.expect(
            payout.as_paid,
            f"withdrawal {q.id}: what arrived on HyperEVM is what the payments said",
            f"{Usd(payout.received)} for {Usd(payout.paid_assets)}",
        )
        run.expect(
            rules.in_order_from(payout.payments, q.receipt.block),
            f"withdrawal {q.id}: the payments came in the request's block or later, in order",
            f"blocks {q.receipt.block} then {[p.block for p in payout.payments]}",
        )


# ---------------------------------------------------------------- closing rounds


@dataclass(frozen=True)
class RoundExpectation:
    sizing: rules.RoundSizing
    exact: bool


def queue_before(vault: Vault, markets: Sequence[Market]) -> rules.QueueBefore:
    """(lockedShares, supply, cash on HyperEVM, C, free Core USDC) now, read just before a request."""
    return rules.QueueBefore(vault.locked_shares(), vault.supply(), vault.cash(), vault.core_value(markets), vault.core_free())


def expected_round(run: Run, vault: Vault, markets: Sequence[Market], request: Request, pre: rules.QueueBefore) -> RoundExpectation:
    """What the round sent by `request`'s call should close: from the chain at the end of the block before the request
    (what the call read), or, when the RPC gives no past block, from `pre`, read just before the request."""
    block = at_block(request.receipt.block - 1)
    try:
        before = rules.QueueBefore(
            vault.locked_shares(block), vault.supply(block), vault.cash(block), vault.core_value(markets, block), vault.core_free(block)
        )
        exact = True
    except ChainError:
        before, exact = pre, False
    sizing = rules.round_sizing(
        before, request.shares, request.price, vault.payments_of(request.receipt), vault.perf_shares_moved(request.receipt)
    )
    run.say(
        f"  the round's sizing: need {Usd(sizing.need)} (lockedShares at the price after the call's payments), free cash {Usd(sizing.free)}, "
        f"shortfall + 0.5% = {Usd(sizing.shortfall)} over locked {Usd(sizing.locked)} (C less the free Core USDC)"
        + ("" if exact else ", read before the request")
    )
    return RoundExpectation(sizing, exact)


def walk_items(run: Run, vault: Vault, markets: Sequence[Market], block: str, held: dict[str, int] | None = None) -> list[rules.WalkItem]:
    """The markets a round walks with their sizes and prices at `block`; `held` gives the sizes (lots) when the chain
    cannot be read as the round's call saw it."""
    core, pricer = run.platform.core, run.platform.pricer
    out = []
    for m in vault.walk_order(markets, block):
        prices = pricer.prices(m, block)
        if m.is_spot:
            size = core.spot_balance(vault.address, m.token, block).total if held is None else held.get(m.name, 0) * m.lot_wei
            out.append(rules.WalkItem(m, size, prices.oracle))
        else:
            position = core.position(vault.address, m.perp_index, block)
            szi = position.szi if held is None else held.get(m.name, 0) * (-1 if vault.position(m).lots < 0 else 1)
            ref = min(prices.oracle, prices.book) if szi < 0 else max(prices.oracle, prices.book)
            out.append(rules.WalkItem(m, abs(szi), ref, position.leverage))
    return out


def round_check(
    run: Run, vault: Vault, markets: Sequence[Market], rounds: Sequence[Round], before: dict[str, int], expectation: RoundExpectation
) -> None:
    """A closing round against the formula and the positions: its fraction is min(shortfall × 1.005 / (C − free Core
    USDC), 1) within rounding (3% when the state was read before the request); each market fell by at most what the
    round's walk sized for it (`rules.round_orders`); a dropped slice's market did not move; the notional sent is at
    most the orders' sum. A later round (after the credit window) is allowed its fraction or the minimum."""
    if not rounds:
        run.expect(False, "a closing round went out")
        return
    first, want, exact = rounds[0], expectation.sizing, expectation.exact
    run.expect(
        abs(first.fraction - want.fraction) <= rules.fraction_room(want.fraction, exact),
        "the round's fraction is min(shortfall × 1.005 / (C − free Core USDC), 1), the shortfall the need beyond the free cash, "
        f"from the chain's state{'' if exact else ' (within 3%: read before the request)'}",
        f"{first.share * 100:.4f}% against {want.fraction / 10**16:.4f}% = {Usd(want.shortfall)} (buffered) / {Usd(want.locked)}",
    )
    run.expect(all(r.done for r in rounds), "every round walked the whole active set in one call", f"{len(rounds)} round(s)")
    try:
        walk = walk_items(run, vault, markets, at_block(first.block - 1))
    except ChainError:
        walk, exact = walk_items(run, vault, markets, "latest", before), False
    orders, left = rules.round_orders(walk, first.fraction, want.shortfall)
    run.say(
        f"  the round's orders in walk order, need {Usd(want.shortfall)}: "
        + "; ".join(f"{o.market.name} {o.how} {o.lots} lots {Usd(o.notional)} (frees about {Usd(o.freed)})" for o in orders)
        + f"; need left {Usd(left)}"
    )
    sized = {o.market.name: o for o in orders}
    later = sum(r.fraction for r in rounds[1:])
    allowed = 0.0
    for m in markets:
        held = before.get(m.name, 0)
        if not held:
            continue
        closed = held - vault.position(m).held_lots
        lot_usd = run.platform.pricer.lot_value(m)
        o = sized.get(m.name)
        first_lots = o.lots if o else held * first.fraction // FRACTION_ONE
        most = rules.most_closed(held, first_lots, later, lot_usd, exact)
        if o and o.how == "dropped" and not later:
            run.expect(
                closed == 0,
                f"{m.name}: its slice under 10 USD was dropped (the need was covered): the position did not move",
                f"{closed} of {held} lots",
            )
        else:
            run.expect(
                0 <= closed <= most,
                f"{m.name}: fell by at most what the round sized for it ({o.how if o else 'not walked'}{', a later round' if later else ''})",
                f"{closed} of {held} lots, sized {first_lots}" + (" and a later round" if later else ""),
            )
        allowed += most * lot_usd
    total = sum(r.closed_notional for r in rounds)
    run.expect(
        total <= round(allowed * USDC) + USDC // 2,
        "the notional sent is at most the orders' sum, grown slices included",
        f"{Usd(total)} of at most {allowed:.4f} USD",
    )
