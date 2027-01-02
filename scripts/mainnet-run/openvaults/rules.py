"""The contract's formulas the run holds every order, payment and closing round to, and the tolerances it allows,
as pure functions of the state a call read. `checks.py` reads that state from the chain and calls these."""

from __future__ import annotations

import collections
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, replace

from .model import FRACTION_ONE, MIN_ORDER_USD, ROUND_BUFFER_BPS, Market, MarketKind, Payment, Quote, Withdrawal
from .units import BPS, PRICE_SCALE, SHARE, USDC, ceil_div, lots_value, lots_worth, shares_value, wei_value, wei_worth

# ---------------------------------------------------------------- tolerances

# Read at the latest block (the RPC gives no past block), the order's fill has landed: the holders' prices may move by
# the fill's spread; under this the check passes, over it the move is noted.
PRICE_DRIFT_TOLERANCE = 5e-4
# Read now instead of the block before the request, `Withdrawn.price` is within this of the exit price.
REQUEST_PRICE_TOLERANCE = 5e-3
# USDC asked back from HyperCore can land a unit short (15.999999 for 16): a later call pays the last units' shares.
FLOOR_SECOND_PAYMENT_UNITS = 10
# The taker fee (a few bps) of a part worth less than this (0.01 USDC) rounds to 0 units.
ROUND_FEE_DUST_UNITS = 10_000
# A full exit from a vault with positions is paid within this of the estimate at the request.
FULL_EXIT_WITHIN_PCT = 3


def price_drift(before: Quote, now: Quote) -> float:
    """The larger relative move of the deposit and the withdrawal price."""
    return max(abs(now.deposit / before.deposit - 1), abs(now.withdrawal / before.withdrawal - 1))


def payment_room(expected_assets: int, exact: bool) -> int:
    """How far a payment's assets and fees may be from the formula: nothing when the inputs were read at the block
    before the call, else 0.5% of the gross plus 10 units (read now)."""
    return 0 if exact else expected_assets // 200 + 10


def shares_room(expected_shares: int, exact: bool) -> int:
    return 0 if exact else expected_shares // 200 + 1


def fraction_room(want: int, exact: bool) -> int:
    """How far a round's fraction may be from the formula: rounding when exact, 3% when the state was read before the
    request."""
    return max(want // 1000, 10**12) if exact else want * 3 // 100 + 10**12


def fee_value_room(fee: int) -> int:
    """How far the fee's shares at the withdrawal price may be from the fee."""
    return max(2, fee // 500)


# ---------------------------------------------------------------- the trading fee


def expected_trading_fee(notional: int, cap: int, rate_bps: int, leader_shares: int, supply: int) -> int:
    """min(notional, cap) × rate × the leader's share of the supply."""
    return min(notional, cap) * rate_bps * leader_shares // (BPS * supply)


def trading_fee_room(expected: int, cap_binds: bool) -> int:
    return expected // 200 + 1 if cap_binds else 0


def referral_part(fee_shares: int, trade_bps: int, leader_locked: bool, referrer_active: bool) -> int:
    """R's part of the fee's shares: its `tradeBps`, unless the leader's shares are locked or the binding lapsed."""
    return 0 if leader_locked or not referrer_active else fee_shares * trade_bps // BPS


# ---------------------------------------------------------------- payments


@dataclass(frozen=True)
class QueueState:
    """What a paying call read: the exit price, the supply, the locked shares, the last round's block, the notional the
    fees are on, the cash on HyperEVM, the fee rates, the records it paid and their owners' entry prices; `exact` when
    read at the block before the call."""

    p_out: int
    supply: int
    locked: int
    last_round_block: int
    notional: int
    cash: int
    perf_bps: int
    close_bps: int
    taker_bps: int
    records: Mapping[int, Withdrawal]
    entries: Mapping[str, int]
    exempt: frozenset[str]
    exact: bool


@dataclass(frozen=True)
class Expected:
    """What one `WithdrawalPaid` should say, with the inputs its formula took."""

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


def with_requests_of_the_call(
    state: QueueState, payments: Sequence[Payment], requested: Sequence[tuple[int, int]], records_after: Mapping[int, Withdrawal]
) -> QueueState:
    """A request made by the paying call itself locks its shares and opens its record before the call pays the queue:
    the payments see those shares locked, and the new record (absent at the block before) as the call left it plus
    what the call paid it."""
    records = dict(state.records)
    for rid, _ in requested:
        if rid in records:
            after = records_after[rid]
            records[rid] = replace(after, paid_shares=after.paid_shares - sum(p.shares for p in payments if p.id == rid))
    return replace(state, locked=state.locked + sum(s for _, s in requested), records=records)


def with_payments_undone(state: QueueState, payments: Sequence[Payment]) -> QueueState:
    """Read now, the state shows the call's payments done: put them back for the walk."""
    paid = sum(p.shares for p in payments)
    return replace(state, supply=state.supply + paid, locked=state.locked + paid, cash=state.cash + sum(p.assets + p.fee for p in payments))


def performance_shares(p: Payment, state: QueueState) -> int:
    """The performance fee's shares on a payment: on the gain above the owner's entry price, never the leader's or the
    FeeRouter's."""
    entry = state.entries[p.owner.lower()]
    if p.owner.lower() in state.exempt or state.perf_bps == 0 or state.p_out <= entry:
        return 0
    return p.shares * (state.p_out - entry) * state.perf_bps // (state.p_out * BPS)


def expected_payments(payments: Sequence[Payment], state: QueueState) -> dict[tuple[int, int], Expected]:
    """Every `WithdrawalPaid` of a call against the contract's formulas, walked in the order the call paid them (each
    payment lowers the cash, the supply and the locked shares for the next). Keyed by (id, log index):

    shares = what the cash covered at P_out (the record whole when it fits); assets = (shares − performance fee shares)
    × P_out − fee − roundFee; fee = min(payout, closeFeeBps × notional × shares / supply); roundFee = min(payout − fee,
    takerFeeBps × notional × shares / supply × (supply − lockedShares) / supply), only once a round went out at or after
    the request (lastRoundBlock ≥ requestedBlock)."""
    cash, supply, locked = state.cash, state.supply, state.locked
    out: dict[tuple[int, int], Expected] = {}
    for p in payments:
        record = state.records[p.id]
        unpaid = record.unpaid if state.exact else record.unpaid + p.shares
        payable = unpaid if shares_value(unpaid, state.p_out) <= cash else cash * PRICE_SCALE // state.p_out
        perf = performance_shares(p, state)
        gross = shares_value(p.shares - perf, state.p_out)
        fee = (
            0
            if not (state.notional and state.close_bps and supply)
            else min(gross, state.notional * state.close_bps // BPS * p.shares // supply)
        )
        due = state.last_round_block >= record.requested_block
        round_fee = 0
        if due and state.notional and state.taker_bps and supply and locked < supply:
            round_fee = min(gross - fee, state.notional * state.taker_bps // BPS * p.shares // supply * (supply - locked) // supply)
        out[(p.id, p.index)] = Expected(
            payable,
            gross - fee - round_fee,
            fee,
            round_fee,
            p.shares == unpaid,
            state.p_out,
            state.notional,
            supply,
            locked,
            due,
            state.last_round_block,
            record.requested_block,
            perf,
        )
        cash -= gross - round_fee  # the owner's assets and the close fee leave; the round fee stays
        supply -= p.shares - perf
        locked -= p.shares
    return out


def fees_conserved(left_vault: Mapping[str, int], payments: Sequence[Payment], fee_router: str) -> bool:
    """The USDC that left the vault in a paying call is the payments' assets to each owner and the close fees to the
    FeeRouter, nothing else (`left_vault`: lower-case address to amount)."""
    want: dict[str, int] = {}
    for p in payments:
        want[p.owner.lower()] = want.get(p.owner.lower(), 0) + p.assets
    fees = sum(p.fee for p in payments)
    if fees:
        want[fee_router.lower()] = want.get(fee_router.lower(), 0) + fees
    return dict(left_vault) == {k: v for k, v in want.items() if v}


# ---------------------------------------------------------------- closing rounds


@dataclass(frozen=True)
class RoundSizing:
    """A closing round as the contract sizes it (`_settleQueue`, `_sendRound`): the queue's need after the call's own
    payments, the free cash, the buffered shortfall, what closing everything would free, and the fraction."""

    need: int
    free: int
    shortfall: int
    locked: int
    fraction: int


def buffered(shortfall: int) -> int:
    return shortfall * (BPS + ROUND_BUFFER_BPS) // BPS


def round_fraction(shortfall: int, locked: int) -> int:
    """`VaultMath.roundFraction`: min(shortfall / locked, 1)."""
    return min(shortfall * FRACTION_ONE // locked, FRACTION_ONE) if locked > 0 else 0


@dataclass(frozen=True)
class QueueBefore:
    """(lockedShares, supply, cash on HyperEVM, C, free Core USDC) before a request's call."""

    locked_shares: int
    supply: int
    cash: int
    core_value: int
    core_free: int


def round_sizing(before: QueueBefore, request_shares: int, request_price: int, paid: Sequence[Payment], perf_moved: int) -> RoundSizing:
    """need = lockedShares × P_out' with P_out' = (supply × P_out − what the payments took) / the supply left; shortfall
    = (need − free cash) × 1.005, free cash the HyperEVM cash after the payments plus the free Core USDC; fraction =
    min(shortfall / (C − free Core USDC), 1)."""
    out, paid_shares = sum(p.assets + p.fee for p in paid), sum(p.shares for p in paid)
    exit0 = shares_value(before.supply, request_price)
    supply1, locked1 = before.supply - paid_shares + perf_moved, before.locked_shares + request_shares - paid_shares
    need = shares_value(locked1, max(exit0 - out, 0) * PRICE_SCALE // supply1) if supply1 else 0
    free = before.cash - out + before.core_free
    short = buffered(max(need - free, 0))
    locked = before.core_value - before.core_free
    return RoundSizing(need, free, short, locked, round_fraction(short, locked))


@dataclass(frozen=True)
class WalkItem:
    """A market a round walks, as its call saw it: the size (a token's wei, a perp's absolute lots), the price its close
    is banded from (1e8) and, for a perp, the leverage HyperCore margins it at."""

    market: Market
    size: int
    price: int
    leverage: int = 1


@dataclass(frozen=True)
class CloseOrder:
    """One order a closing round sends (or does not) on a market: `lots` and `notional` of the slice, `how` it was sized
    ('slice': the fraction, at or over the 10 USD minimum; 'grown': under it, grown to it while the round still had
    USDC to free; 'dropped': under it with the need covered) and `freed`, what the contract estimates it frees."""

    market: Market
    lots: int
    notional: int
    how: str
    freed: int


def _spot_slice(item: WalkItem, fraction: int, need: int) -> CloseOrder:
    m, lot = item.market, item.market.lot_wei
    part = min(item.size * fraction // FRACTION_ONE, item.size) // lot * lot
    notional, how = wei_value(part, item.price, m.wei_decimals), "slice"
    if notional < MIN_ORDER_USD:
        if need:
            least = wei_worth(MIN_ORDER_USD, item.price, m.wei_decimals)
            part = min(ceil_div(least, lot) * lot, item.size // lot * lot)  # up to whole lots
            notional, how = wei_value(part, item.price, m.wei_decimals), "grown"
        else:
            part, notional, how = 0, 0, "dropped"
    return CloseOrder(m, part // lot, notional, how, notional if part else 0)


def _perp_slice(item: WalkItem, fraction: int, need: int) -> CloseOrder:
    m = item.market
    part = min(item.size * fraction // FRACTION_ONE, item.size)
    notional, how = lots_value(part, item.price, m.sz_decimals), "slice"
    if notional < MIN_ORDER_USD:
        if need:
            part = min(lots_worth(MIN_ORDER_USD, item.price, m.sz_decimals), item.size)
            notional, how = lots_value(part, item.price, m.sz_decimals), "grown"
        else:
            part, notional, how = 0, 0, "dropped"
    return CloseOrder(m, part, notional, how, notional // max(item.leverage, 1) if part else 0)


def round_orders(walk: Sequence[WalkItem], fraction: int, need: int) -> tuple[list[CloseOrder], int]:
    """What a strict closing round of `fraction` with `need` USDC to free sends, market by market in walk order
    (`VaultMath.slice` for a perp, `_sellSpot` for a token); each order's estimate comes off the need (review 14,
    R14-5). Returns (orders, the need left)."""
    out = []
    for item in walk:
        if item.size == 0:
            continue
        order = _spot_slice(item, fraction, need) if item.market.is_spot else _perp_slice(item, fraction, need)
        need -= min(need, order.freed)
        out.append(order)
    return out, need


def most_closed(held: int, first_lots: int, later_fraction: int, lot_usd: float, exact: bool) -> int:
    """The most lots a market may fall by over the rounds: the first round's slice, a later round's fraction or the 10
    USD minimum, one lot of rounding (two when the state was read late)."""
    later = max(held * later_fraction // FRACTION_ONE, ceil_div(10 * USDC, max(int(lot_usd * USDC), 1))) if later_fraction else 0
    return min(first_lots + later + (1 if exact else 2), held)


# ---------------------------------------------------------------- what a step expects of a payout


def paid_whole_with_units_late(payments: Sequence[Payment]) -> bool:
    """One payment, or a first one and later ones of at most a few units (USDC asked back from HyperCore that landed a
    unit short)."""
    return len(payments) == 1 or sum(p.assets for p in payments[1:]) <= FLOOR_SECOND_PAYMENT_UNITS


def round_fee_after_round_only(payments: Sequence[Payment], request_block: int, in_request_call: Sequence[Payment]) -> bool:
    """Every part paid after the request's block pays the round fee; a part paid in the request's own call pays none. A
    part worth under ROUND_FEE_DUST_UNITS (the last shares' remainder) owes a fee that rounds to 0 units."""
    later = [p for p in payments if p.block > request_block and p.assets >= ROUND_FEE_DUST_UNITS]
    return all(p.round_fee > 0 for p in later) and all(p.round_fee == 0 for p in in_request_call)


def first_in_first_out(earlier: Sequence[Payment], later: Sequence[Payment]) -> bool:
    """The earlier request's last payment came before the later one's first."""
    return earlier[-1].order_key < later[0].order_key


def in_order_from(payments: Sequence[Payment], request_block: int) -> bool:
    """Every payment in the request's block or later, each after the one before."""
    return all(p.block >= request_block for p in payments) and all(
        a.order_key < b.order_key for a, b in zip(payments, payments[1:], strict=False)
    )


def full_exit_paid(received: int, worth: int) -> bool:
    """At most the estimate at the request, and within FULL_EXIT_WITHIN_PCT of it."""
    return worth * (100 - FULL_EXIT_WITHIN_PCT) // 100 <= received <= worth


def paid_alike(per_share: Mapping[str, int], shares: Mapping[str, int], perf_bps: int, required: frozenset[str]) -> bool:
    """Every holder of a stopped vault was paid the same USDC per share (1e18 scaled) as the leader W1, less a
    depositor's performance fee; the FeeRouter pays none. Each is allowed one USDC unit over its shares; every
    holder of `required` must have been paid."""
    base = per_share.get("W1", 0)
    room = {who: 2 * SHARE // n + 1 for who, n in shares.items()}
    return (
        base > 0
        and required <= set(per_share)
        and abs(per_share["FeeRouter"] - base) <= room["FeeRouter"]
        and all(base * (BPS - perf_bps) // BPS - room[w] <= x <= base + room[w] for w, x in per_share.items())
    )


# ---------------------------------------------------------------- a draft's market list (docs/SECURITY_REVIEW.md "Draft public vaults")

# The site's fit of what creating a vault costs (web/lib/contracts/generated/constants.ts, creationGas), and the most a
# creation may take here: a small block holds 3M and the fit is a fit.
CREATION_GAS = {"vault": 1_099_245, "perp": 38_971, "spot": 87_096, "hip3": 29_757, "dex": 21_612, "referral": 113_090}
CREATION_GAS_MAX = 2_200_000
SMALL_BLOCK_GAS = 3_000_000
# A `listMarkets` call besides its markets, and the margin the site adds to an estimate (web/lib/create/draftPlan.ts).
LIST_CALL_GAS = 80_000
GAS_MARGIN_PCT = 130
# Spot tokens a vault's NAV tracks at once (OpenVaultBase.MAX_TRACKED_SPOTS): one more reverts `TooMany`; only
# `prune` of a sold token makes room.
MAX_TRACKED_SPOTS = 8
PRUNE_FLOOR_BLOCKS = 30  # a market is pruned at the earliest this many blocks after its last order (or coreCreditBlocks)
EMERGENCY_LEADER = 1  # `EmergencyTriggered.reason` of the leader's stop (the site's "Retire")


def markets_gas(markets: Iterable[Market]) -> int:
    """What listing `markets` costs by the site's fit (the same in `createVault` and `listMarkets`)."""
    markets = list(markets)
    kinds = collections.Counter(m.kind for m in markets)
    dexes = len({m.dex for m in markets if m.kind is MarketKind.HIP3})
    g = CREATION_GAS
    return kinds[MarketKind.PERP] * g["perp"] + kinds[MarketKind.SPOT] * g["spot"] + kinds[MarketKind.HIP3] * g["hip3"] + dexes * g["dex"]


def creation_gas(markets: Iterable[Market], referral: bool = True) -> int:
    return CREATION_GAS["vault"] + markets_gas(markets) + (CREATION_GAS["referral"] if referral else 0)


def listing_gas(markets: Iterable[Market]) -> int:
    """A `listMarkets` call of `markets`, as estimated (before the margin)."""
    return LIST_CALL_GAS + markets_gas(markets)


def fits_small_block(estimate: int) -> bool:
    return estimate * GAS_MARGIN_PCT // 100 <= SMALL_BLOCK_GAS


@dataclass(frozen=True)
class DraftPlan:
    """A draft's list: the markets `createVault` lists, then each `listMarkets` call's, in order."""

    create: tuple[Market, ...]
    batches: tuple[tuple[Market, ...], ...]

    @property
    def markets(self) -> tuple[Market, ...]:
        return self.create + tuple(m for b in self.batches for m in b)


def draft_plan(markets: Sequence[Market], create: int, per_batch: int, referral: bool = True) -> DraftPlan:
    """The first `create` markets with the creation, the rest in `listMarkets` calls of at most `per_batch` markets,
    each the most that fits a small block with the site's margin (at least one market). ValueError when the creation
    would take more than CREATION_GAS_MAX or a single market does not fit."""
    if per_batch < 1 or not 0 < create <= len(markets):
        raise ValueError(f"a draft of {len(markets)} markets cannot list {create} at creation and {per_batch} per call")
    first = tuple(markets[:create])
    if creation_gas(first, referral) > CREATION_GAS_MAX:
        raise ValueError(f"the creation would take {creation_gas(first, referral)} gas by the site's fit")
    rest, batches = list(markets[create:]), list[tuple[Market, ...]]()
    while rest:
        n = 1
        while n < min(per_batch, len(rest)) and fits_small_block(listing_gas(rest[: n + 1])):
            n += 1
        if not fits_small_block(listing_gas(rest[:n])):
            raise ValueError(f"{rest[0].name} alone does not fit a small block")
        batches.append(tuple(rest[:n]))
        rest = rest[n:]
    return DraftPlan(first, tuple(batches))


def tokens_to_prune(tracked_tokens: Sequence[int], buying: Iterable[int], cap: int = MAX_TRACKED_SPOTS) -> int:
    """How many tracked tokens must be pruned before buys of `buying`, one after the other, so that none reverts
    `TooMany`: every token tracked then, the new ones included, at most `cap`."""
    return max(0, len(set(tracked_tokens) | set(buying)) - cap)


def leader_stop(reasons: Sequence[int]) -> bool:
    """A stop by the leader: exactly one `EmergencyTriggered` in the receipt, with reason 1 (EMERGENCY_LEADER)."""
    return list(reasons) == [EMERGENCY_LEADER]


# The stop sells a token at no less than its oracle less the stop's band, 50 bps at first and 50 more an hour
# (contracts/src/types/Constants.sol, EMERGENCY_BAND_START_BPS); a token held at a stop has its book at most this far
# from the oracle, which leaves room for the spread and a move while the stop runs.
STOP_TOKEN_OFF_ORACLE_BPS = 15


def stop_closes(book: int, oracle: int, most_bps: int = STOP_TOKEN_OFF_ORACLE_BPS) -> bool:
    """Whether the stop's closes can sell a token: its book within `most_bps` of the oracle perp's oracle, which
    prices the stop's sale (a pair trading further off, as HXMR under XMR, is not sold until the band widens)."""
    return oracle > 0 and abs(book - oracle) * BPS <= oracle * most_bps
