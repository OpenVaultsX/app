"""The fixed choices and the structures the package passes around, so a call reads `Side.BUY` and `Tif.IOC`, never a
bare 3 or "buy"."""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum, IntEnum

SPOT_ASSET_OFFSET = 10_000
HIP3_ASSET_OFFSET = 100_000
HIP3_DEX_ASSETS = 10_000

# The bounds of a market's closing band (Constants.sol MIN_CLOSE_BPS, MAX_CLOSE_BPS: `VaultFactory.closeBps(asset)` is
# within them), the most perp markets an Agent-mode withdrawal may list (MAX_WITHDRAW_MARKETS), and one as the fraction
# of every position a closing round closes (FRACTION_ONE).
MIN_CLOSE_BPS = 10
MAX_CLOSE_BPS = 500
MAX_WITHDRAW_MARKETS = 10
FRACTION_ONE = 10**18
# HyperCore refuses orders under 10 USD; a round's slice under it is grown to it (MIN_ORDER_USD).
MIN_ORDER_USD = 10 * 10**6
# What a closing round closes beyond the queue's shortfall (bps of it; ROUND_BUFFER_BPS), and the USDC HyperEVM keeps
# while shares wait in the queue (MIN_FUNDS_REQUEST_USD).
ROUND_BUFFER_BPS = 50
MIN_FUNDS_REQUEST_USD = 10**6
# Records a call pays at most: a deposit on the side (DEPOSIT_SIDE), a withdrawal or a `processWithdrawal` that sends a
# closing round (ON_THE_SIDE; a strict withdrawal whose active set fits one call pays one), `processWithdrawal` alone
# (MAX_PER_CALL).
DEPOSIT_SIDE = 2
ON_THE_SIDE = 3
MAX_PER_CALL = 10


class Side(Enum):
    BUY = "buy"
    SELL = "sell"

    @property
    def is_buy(self) -> bool:
        return self is Side.BUY

    @property
    def other(self) -> "Side":
        return Side.SELL if self is Side.BUY else Side.BUY


class Tif(IntEnum):
    """HyperCore's time in force, as the contracts encode it."""

    ALO = 1
    GTC = 2
    IOC = 3


class Mode(IntEnum):
    """A vault's trading mode (`TradingMode`): API (Agent) or public (Strict)."""

    API = 0
    PUBLIC = 1


class FeeKind(IntEnum):
    """Which platform fee a referral share came from (`FeeKind`)."""

    CREATION = 0
    ENTRY = 1
    PERFORMANCE = 2


class MarketKind(Enum):
    PERP = "perp"
    SPOT = "spot"
    HIP3 = "hip3"


@dataclass(frozen=True)
class Market:
    """A market a public vault may list: a validator perp, a spot pair or a HIP-3 perp.

    `asset` is the order asset id (perps < 10000, spot 10000 + index, HIP-3 100000 + dex × 10000 + index);
    `sz_decimals` the coin's size decimals (one lot is 10^-sz_decimals); spot pairs carry their token and its wei
    decimals and the perp whose oracle bands and values them."""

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
    def perp_index(self) -> int:
        """The index the precompiles know the perp by (HIP-3: the asset id less 100000)."""
        return self.asset - HIP3_ASSET_OFFSET if self.asset >= HIP3_ASSET_OFFSET else self.asset

    @property
    def spot_index(self) -> int:
        return self.asset - SPOT_ASSET_OFFSET

    @property
    def coin(self) -> str:
        """The name the info API uses: `@index` for a spot pair, the coin for a perp."""
        return f"@{self.spot_index}" if self.kind is MarketKind.SPOT else self.name

    @property
    def max_price_decimals(self) -> int:
        return (8 if self.kind is MarketKind.SPOT else 6) - self.sz_decimals

    @property
    def lot_e8(self) -> int:
        """One lot in HyperCore's 1e8 size unit."""
        return 10 ** (8 - self.sz_decimals)

    @property
    def lot_wei(self) -> int:
        """One lot of a spot token in its wei units."""
        return 10 ** (self.wei_decimals - self.sz_decimals)


@dataclass(frozen=True)
class VaultParams:
    """What `VaultFactory.createVault` takes (`VaultParams`), in the contract's units (bps, seconds). `close_fee_bps`
    is the platform's close fee a payment of queued shares pays on their part of the positions, sent to the
    FeeRouter (`VaultMath.closeFee`)."""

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
    initial_agent: str = "0x" + "0" * 40
    lockup_seconds: int = 0
    liquidity_buffer_bps: int = 0
    max_exposure_bps: int = 30_000

    def as_tuple(self) -> str:
        """The tuple as `cast calldata` takes it."""
        markets = "[" + ",".join(str(m.asset) for m in self.markets) + "]"
        return (f"({self.name},{self.symbol},{self.mode.value},{self.performance_fee_bps},{self.entry_fee_bps},"
                f"{self.close_fee_bps},{self.min_leader_share_bps},{self.max_drawdown_bps},{self.price_band_bps},"
                f"{self.max_order_notional_bps},{self.initial_agent},{markets},{self.lockup_seconds},"
                f"{self.liquidity_buffer_bps},{self.max_exposure_bps})")


@dataclass(frozen=True)
class Order:
    """An order on a public vault: `lots` of `market` at `price` (1e8), `tif`, reduce-only or not, with a client id for
    a resting order."""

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
        return self.size_e8 * self.price // 10**10

    @property
    def closing(self) -> bool:
        """Whether the vault treats it as a closing order (a reduce-only perp order, a spot sell)."""
        return self.reduce_only if self.market.kind is not MarketKind.SPOT else self.side is Side.SELL


@dataclass(frozen=True)
class Quote:
    """`quotePrices`: what a deposit and a withdrawal are priced at (1e18 per USDC)."""

    deposit: int
    withdrawal: int


@dataclass(frozen=True)
class Position:
    """A vault's holding on one market: signed lots of a perp, or a spot token's balance in wei units. `size` is the
    same in coins."""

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
        if self.market.kind is MarketKind.SPOT:
            return self.wei / 10**self.market.wei_decimals
        return self.lots / 10**self.market.sz_decimals

    def __str__(self) -> str:
        return f"{self.size:g} {self.market.name.split('/')[0]}"


@dataclass(frozen=True)
class Withdrawal:
    """A withdrawal record (`withdrawal(id)`): `shares` of `owner` locked in the queue in block `requested_block`,
    paid in request order at the exit price of the moment each part is paid (nothing is fixed at the request);
    `paid_shares` of them have been paid (and burned) for `paid_assets` USDC so far."""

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
        """Done: none of its shares are left in the queue."""
        return self.paid_shares == self.shares


@dataclass(frozen=True)
class Round:
    """`ClosingRound`: the queue's closing round that went out in a call: reduce-only IOCs for `fraction`
    (FRACTION_ONE = all) of every position and balance, the queue's shortfall over what closing everything would free,
    `closed_notional` of them in this call (`done` once the whole active set was walked; a strict round over several
    calls has one event per call)."""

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
        return f"round for {self.share * 100:.3f}% of every position, {self.closed_notional / 10**6:.4f} USD sent{'' if self.done else ' (more to walk)'}"


@dataclass(frozen=True)
class Payment:
    """`WithdrawalPaid`: `shares` of withdrawal `id` paid in `block` (`index` is the log's place in it: payments of
    one call go out in request order): `assets` USDC sent to the owner, the shares at the paying call's exit price
    after the performance fee on them, less `fee` (the platform's close fee, to the FeeRouter) and `round_fee` (kept
    by the vault once a closing round went out for the request); `done` once none of the record's shares are left."""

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
    def gross(self) -> int:
        """What the paid shares were worth before the two fees."""
        return self.assets + self.fee + self.round_fee

    def __str__(self) -> str:
        return (f"{self.shares / 10**18:.9f} shares for {self.assets / 10**6:.6f} USDC (fee {self.fee / 10**6:.6f}, round fee "
                f"{self.round_fee / 10**6:.6f}){' done' if self.done else ''} in block {self.block}")


@dataclass(frozen=True)
class Request:
    """What `withdraw` did, from its `Withdrawn` event: `shares` locked in the queue as record `id` (they stay in the
    supply and in the owner's balance), `price` the exit price of the call (an estimate of what they will get: what
    waits is paid at the price of the moment it is paid), `min_assets` the floor the call was given (it applies when
    the request is paid whole in this call); the closing round the same call sent, if the queue was short (`rounds`),
    and the payments the call made for this record (`payments`: whole from the free cash, or a part)."""

    id: int
    owner: str
    shares: int
    price: int
    min_assets: int
    receipt: Receipt
    rounds: tuple[Round, ...] = ()
    payments: tuple[Payment, ...] = ()
    usdc_before: int = 0  # the owner's USDC on HyperEVM before the request

    @property
    def estimate(self) -> int:
        """The shares at the exit price of the request: what they would get if paid whole now."""
        return self.shares * self.price // 10**30

    @property
    def sent(self) -> bool:
        """Whether the request's own call sent a closing round."""
        return bool(self.rounds)

    @property
    def paid_at_once(self) -> bool:
        """Whether the request was paid whole in its own call (from the vault's free USDC on HyperEVM)."""
        return any(p.done for p in self.payments)

    @property
    def paid_in_call(self) -> int:
        return sum(p.assets for p in self.payments)


@dataclass(frozen=True)
class Payout:
    """A withdrawal from the request to its last payment: the request, what the owner received on HyperEVM, every
    `WithdrawalPaid` of the record in order (one when the cash covered it, several when it was paid in parts as the
    cash came), every closing round seen on the way (the request's own and those of the `processWithdrawal` calls)
    and how many `processWithdrawal` calls it took (0: paid in the request's own call)."""

    request: Request
    received: int
    payments: tuple[Payment, ...]
    rounds: tuple[Round, ...]
    calls: int

    @property
    def id(self) -> int:
        return self.request.id

    @property
    def payment(self) -> Payment:
        """The last payment (the one with `done`)."""
        return self.payments[-1]

    @property
    def paid_assets(self) -> int:
        return sum(p.assets for p in self.payments)

    @property
    def paid_shares(self) -> int:
        return sum(p.shares for p in self.payments)

    @property
    def fees(self) -> int:
        """The platform's close fees over the payments."""
        return sum(p.fee for p in self.payments)

    @property
    def round_fees(self) -> int:
        return sum(p.round_fee for p in self.payments)

    @property
    def done(self) -> bool:
        return bool(self.payments) and self.payments[-1].done and self.paid_shares == self.request.shares

    @property
    def as_paid(self) -> bool:
        """What arrived is what the payments said."""
        return self.received == self.paid_assets

    def __str__(self) -> str:
        return (f"{self.received / 10**6:.6f} USDC received in {len(self.payments)} payment(s) for {self.request.shares / 10**18:.9f} shares "
                f"(estimate at the request {self.request.estimate / 10**6:.6f}; fees {self.fees / 10**6:.6f}, round fees {self.round_fees / 10**6:.6f}), "
                f"{len(self.rounds)} closing round(s), {self.calls} call(s)")


@dataclass(frozen=True)
class ApiFill:
    """A fill from the info API."""

    coin: str
    side: str
    price: float
    size: float
    fee: float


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
    """What the vault looked like right before an order: the holders' shares by role, the supply, the NAV, the
    quotes, the order cap, whether the leader's shares are locked and the leader referrer active, and whether the
    order activates a spot pair whose token the vault already holds (then that balance joins the NAV)."""

    holders: dict[str, int]
    supply: int
    nav: int
    quote: Quote
    cap: int
    leader_locked: bool
    referrer_active: bool
    joins_token: bool


@dataclass(frozen=True)
class Fill:
    """What an order did: the order, its receipt, the trading fee it paid (None for none), whether and how much of it
    filled (`size` in coins), the state before it, and the value of a token balance that joined the NAV with it."""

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
        return f"{self.size:g} {self.order.market.name.split('/')[0]} {'filled' if self.filled else 'not filled'}"


@dataclass(frozen=True)
class Tunables:
    """`VaultFactory.tunables()` (`PlatformTunables`)."""

    min_withdrawal: int
    taker_fee_bps: int
    max_trader_ttl: int
    core_credit_blocks: int
    platform_trade_fee_bps: int
    close_bps: int  # the closing rounds' price band on a market the owner has not set one for (`VaultFactory.closeBps`)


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


@dataclass
class Receipt:
    """A mined transaction: its hash, block, gas and logs."""

    tx: str
    block: int
    gas_used: int
    status: bool
    logs: list = field(default_factory=list)
