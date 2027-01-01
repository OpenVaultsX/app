"""The fixed choices and the structures the harness passes around, so a call reads `Side.BUY` and `Tif.IOC`, never a
bare 3 or "buy"."""

from __future__ import annotations

from dataclasses import dataclass
from enum import IntEnum, StrEnum

from .rpc import Receipt
from .units import SHARE, USDC, notional, pow10, shares_value

ZERO_ADDRESS = "0x" + "0" * 40
SPOT_ASSET_OFFSET = 10_000
HIP3_ASSET_OFFSET = 100_000
# HyperCore's token index of HYPE and of USDC.
HYPE_TOKEN = 150
USDC_TOKEN = 0

# Constants.sol: a round's slice under HyperCore's 10 USD minimum is grown to it (MIN_ORDER_USD); a closing round closes
# ROUND_BUFFER_BPS beyond the queue's shortfall; FRACTION_ONE is "all of every position".
MIN_ORDER_USD = 10 * USDC
ROUND_BUFFER_BPS = 50
FRACTION_ONE = 10**18


class Side(StrEnum):
    BUY = "buy"
    SELL = "sell"

    @property
    def sign(self) -> int:
        return 1 if self is Side.BUY else -1


class Tif(IntEnum):
    """HyperCore's time in force, as the contracts encode it."""

    ALO = 1
    GTC = 2
    IOC = 3


class Mode(IntEnum):
    """A vault's trading mode (`TradingMode`): API (Agent) or public (Strict)."""

    API = 0
    PUBLIC = 1


class MarketKind(StrEnum):
    PERP = "perp"
    SPOT = "spot"
    HIP3 = "hip3"


class Role(StrEnum):
    """Who is who in a run: the leader W1 (the owner's keystore), the depositors D1 and D2, the referrer R, and the
    FeeRouter, which holds shares of the platform's trading fees."""

    W1 = "W1"
    D1 = "D1"
    D2 = "D2"
    R = "R"
    FEE_ROUTER = "FeeRouter"


PEOPLE = (Role.W1, Role.D1, Role.D2, Role.R)
HELPERS = (Role.D1, Role.D2, Role.R)  # the run's own wallets, made by `setup`


@dataclass(frozen=True)
class Market:
    """A market a public vault may list: a validator perp, a spot pair or a HIP-3 perp.

    `asset` is the order asset id (perps < 10000, spot 10000 + index, HIP-3 100000 + dex × 10000 + index); one lot is
    10^-sz_decimals of the coin; a spot pair carries its token, the token's wei decimals and the perp whose oracle
    bands and values it."""

    name: str
    kind: MarketKind
    asset: int
    sz_decimals: int
    oracle_perp: int = 0
    oracle_sz_decimals: int = 0
    token: int = 0
    wei_decimals: int = 0
    dex: int = 0
    dex_name: str = ""

    @property
    def is_spot(self) -> bool:
        return self.kind is MarketKind.SPOT

    @property
    def perp_index(self) -> int:
        """The index the precompiles know the perp by (HIP-3: the asset id less 100000)."""
        return self.asset - HIP3_ASSET_OFFSET if self.asset >= HIP3_ASSET_OFFSET else self.asset

    @property
    def spot_index(self) -> int:
        return self.asset - SPOT_ASSET_OFFSET

    @property
    def coin(self) -> str:
        """The name the info API uses: `@index` for a spot pair, the coin for a perp."""
        return f"@{self.spot_index}" if self.is_spot else self.name

    @property
    def symbol(self) -> str:
        return self.name.split("/")[0]

    @property
    def max_price_decimals(self) -> int:
        return (8 if self.is_spot else 6) - self.sz_decimals

    @property
    def lot_e8(self) -> int:
        """One lot in HyperCore's 1e8 size unit."""
        return pow10(8 - self.sz_decimals)

    @property
    def lot_wei(self) -> int:
        """One lot of a spot token in its wei units."""
        return pow10(self.wei_decimals - self.sz_decimals)


@dataclass(frozen=True)
class VaultParams:
    """What `VaultFactory.createVault` takes (`VaultParams`), in the contract's units (bps, seconds)."""

    name: str
    symbol: str
    mode: Mode
    markets: tuple[Market, ...]
    performance_fee_bps: int = 1000
    entry_fee_bps: int = 0
    close_fee_bps: int = 0
    min_leader_share_bps: int = 0
    max_drawdown_bps: int = 10_000  # 100%: the drawdown stop off
    price_band_bps: int = 200
    max_order_notional_bps: int = 10_000
    initial_agent: str = ZERO_ADDRESS
    lockup_seconds: int = 0
    liquidity_buffer_bps: int = 0
    max_exposure_bps: int = 30_000

    def as_tuple(self) -> str:
        """The tuple as `cast calldata` takes it."""
        markets = "[" + ",".join(str(m.asset) for m in self.markets) + "]"
        return (
            f"({self.name},{self.symbol},{self.mode.value},{self.performance_fee_bps},{self.entry_fee_bps},"
            f"{self.close_fee_bps},{self.min_leader_share_bps},{self.max_drawdown_bps},{self.price_band_bps},"
            f"{self.max_order_notional_bps},{self.initial_agent},{markets},{self.lockup_seconds},"
            f"{self.liquidity_buffer_bps},{self.max_exposure_bps})"
        )


@dataclass(frozen=True)
class Order:
    """`lots` of `market` at `price` (1e8), `tif`, reduce-only or not, with a client id for a resting order."""

    market: Market
    side: Side
    lots: int
    price: int
    tif: Tif = Tif.IOC
    reduce_only: bool = False
    cloid: int = 0

    @property
    def size_e8(self) -> int:
        return self.lots * self.market.lot_e8

    @property
    def notional(self) -> int:
        """USDC (6 decimals) the order is worth at its limit."""
        return notional(self.size_e8, self.price)

    @property
    def closing(self) -> bool:
        """Whether the vault treats it as a closing order (a reduce-only perp order, a spot sell)."""
        return self.side is Side.SELL if self.market.is_spot else self.reduce_only


@dataclass(frozen=True)
class Quote:
    """`quotePrices`: what a deposit and a withdrawal are priced at (1e18 per USDC)."""

    deposit: int
    withdrawal: int


@dataclass(frozen=True)
class Position:
    """A vault's holding on one market: signed lots of a perp, or a spot token's whole lots and its balance in wei."""

    market: Market
    lots: int
    wei: int = 0
    hold: int = 0

    @property
    def is_open(self) -> bool:
        return self.lots != 0 or self.wei != 0

    @property
    def size(self) -> float:
        """Coins held: a perp's signed size, a spot token's whole balance."""
        if self.market.is_spot:
            return self.wei / pow10(self.market.wei_decimals)
        return self.lots / pow10(self.market.sz_decimals)

    @property
    def held_lots(self) -> int:
        """Lots held whatever the side (a token's whole lots)."""
        return abs(self.lots)

    def __str__(self) -> str:
        return f"{self.size:g} {self.market.symbol}"


@dataclass(frozen=True)
class Withdrawal:
    """A withdrawal record (`withdrawal(id)`): `shares` of `owner` locked in the queue in block `requested_block`;
    `paid_shares` of them paid (and burned) for `paid_assets` USDC so far."""

    id: int
    owner: str
    requested_at: int
    requested_block: int
    shares: int
    paid_shares: int
    paid_assets: int

    @property
    def unpaid(self) -> int:
        return self.shares - self.paid_shares

    @property
    def paid(self) -> bool:
        return self.paid_shares == self.shares


@dataclass(frozen=True)
class Round:
    """`ClosingRound`: reduce-only IOCs for `fraction` (FRACTION_ONE = all) of every position and balance,
    `closed_notional` of them sent in this call (`done` once the whole active set was walked)."""

    caller: str
    fraction: int
    closed_notional: int
    done: bool
    block: int
    tx: str

    @property
    def share(self) -> float:
        return self.fraction / FRACTION_ONE

    def __str__(self) -> str:
        more = "" if self.done else " (more to walk)"
        return f"round for {self.share * 100:.3f}% of every position, {self.closed_notional / USDC:.4f} USD sent{more}"


@dataclass(frozen=True)
class Payment:
    """`WithdrawalPaid`: `shares` of withdrawal `id` paid in `block` (`index`: the log's place in it): `assets` USDC to
    the owner, less `fee` (the platform's close fee, to the FeeRouter) and `round_fee` (kept by the vault once a closing
    round went out for the request); `done` once none of the record's shares are left."""

    id: int
    owner: str
    shares: int
    assets: int
    fee: int
    round_fee: int
    done: bool
    block: int
    tx: str
    index: int

    @property
    def order_key(self) -> tuple[int, int]:
        return self.block, self.index

    def __str__(self) -> str:
        return (
            f"{self.shares / SHARE:.9f} shares for {self.assets / USDC:.6f} USDC (fee {self.fee / USDC:.6f}, round fee "
            f"{self.round_fee / USDC:.6f}){' done' if self.done else ''} in block {self.block}"
        )


@dataclass(frozen=True)
class Request:
    """What `withdraw` did (`Withdrawn`): `shares` locked as record `id` at the call's exit price `price` (an estimate:
    what waits is paid at the price of the moment it is paid), the floor `min_assets`, the round and the payments the
    same call made, and the owner's USDC on HyperEVM before the request."""

    id: int
    owner: str
    shares: int
    price: int
    min_assets: int
    receipt: Receipt
    rounds: tuple[Round, ...] = ()
    payments: tuple[Payment, ...] = ()
    usdc_before: int = 0

    @property
    def estimate(self) -> int:
        return shares_value(self.shares, self.price)

    @property
    def sent_round(self) -> bool:
        return bool(self.rounds)

    @property
    def paid_at_once(self) -> bool:
        return any(p.done for p in self.payments)

    @property
    def paid_in_call(self) -> int:
        return sum(p.assets for p in self.payments)


@dataclass(frozen=True)
class Payout:
    """A withdrawal from the request to its last payment: what the owner received on HyperEVM, every payment of the
    record in order, every closing round seen on the way and the `processWithdrawal` calls it took."""

    request: Request
    received: int
    payments: tuple[Payment, ...]
    rounds: tuple[Round, ...]
    calls: int

    @property
    def id(self) -> int:
        return self.request.id

    @property
    def last(self) -> Payment:
        return self.payments[-1]

    @property
    def paid_assets(self) -> int:
        return sum(p.assets for p in self.payments)

    @property
    def paid_shares(self) -> int:
        return sum(p.shares for p in self.payments)

    @property
    def fees(self) -> int:
        return sum(p.fee for p in self.payments)

    @property
    def round_fees(self) -> int:
        return sum(p.round_fee for p in self.payments)

    @property
    def done(self) -> bool:
        return bool(self.payments) and self.last.done and self.paid_shares == self.request.shares

    @property
    def as_paid(self) -> bool:
        return self.received == self.paid_assets

    def __str__(self) -> str:
        return (
            f"{self.received / USDC:.6f} USDC received in {len(self.payments)} payment(s) for "
            f"{self.request.shares / SHARE:.9f} shares (estimate at the request {self.request.estimate / USDC:.6f}; "
            f"fees {self.fees / USDC:.6f}, round fees {self.round_fees / USDC:.6f}), {len(self.rounds)} closing "
            f"round(s), {self.calls} call(s)"
        )


@dataclass(frozen=True)
class TradeFee:
    """What `PlatformTradeFeePaid` and `ReferralSharesPaid` said an order moved."""

    fee: int
    platform_shares: int
    referral_shares: int

    @property
    def shares(self) -> int:
        return self.platform_shares + self.referral_shares


@dataclass(frozen=True)
class OrderContext:
    """The vault right before an order: the shares by role, the supply, the NAV, the quotes, the order cap, whether the
    leader's shares are locked and the leader referrer active, and whether the order activates a spot pair whose token
    the vault already holds (then that balance joins the NAV)."""

    holders: dict[Role, int]
    supply: int
    nav: int
    quote: Quote
    cap: int
    leader_locked: bool
    referrer_active: bool
    joins_token: bool


@dataclass(frozen=True)
class Fill:
    """What an order did: its receipt, the trading fee (None for none), whether and how much of it filled (`size` in
    coins), the state before it, and the value of a token balance that joined the NAV with it."""

    order: Order
    receipt: Receipt
    fee: TradeFee | None
    filled: bool
    size: float
    before: OrderContext
    joined_usd: float = 0.0

    @property
    def fee_usd(self) -> int:
        return self.fee.fee if self.fee else 0

    def __str__(self) -> str:
        return f"{self.size:g} {self.order.market.symbol} {'filled' if self.filled else 'not filled'}"


@dataclass(frozen=True)
class Tunables:
    """`VaultFactory.tunables()` (`PlatformTunables`); `close_bps` is the rounds' band on a market the owner has not
    set one for."""

    min_withdrawal: int
    taker_fee_bps: int
    max_trader_ttl: int
    core_credit_blocks: int
    platform_trade_fee_bps: int
    close_bps: int


@dataclass(frozen=True)
class ReferralShares:
    """`VaultFactory.referralShares()`: the referrers' parts of each platform fee, bps."""

    creation_bps: int
    entry_bps: int
    perf_bps: int
    trade_bps: int


@dataclass(frozen=True)
class Balances:
    """USDC and HYPE of an address on HyperEVM."""

    usdc: int
    hype: int


@dataclass(frozen=True)
class TrackedSpot:
    """A spot token the NAV counts and the closing rounds sell (`lists()`'s third array)."""

    token: int
    spot_index: int
    oracle_perp_plus_one: int
    sz_decimals: int
    wei_decimals: int


@dataclass(frozen=True)
class VaultLists:
    """`lists()`: the market list, the perp dexes the NAV counts, the tracked tokens, the HyperCore vaults."""

    markets: tuple[int, ...]
    perp_dexes: tuple[int, ...]
    tracked: tuple[TrackedSpot, ...]
    core_vaults: tuple[int, ...]


@dataclass(frozen=True)
class ActiveMarket:
    """`activeMarkets(asset)`: whether the vault trades it, the resting orders counted, the block of the last order."""

    active: bool
    resting: int
    last_block: int


@dataclass(frozen=True)
class Distribution:
    """What `distribute` paid one holder: USDC per share over its payouts (1e18 scaled), its shares, and the
    performance fee paid on them (to the leader, to the platform)."""

    per_share: int
    shares: int
    fee_to_leader: int = 0
    fee_to_platform: int = 0
