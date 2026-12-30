"""The fixed choices and the structures the package passes around, so a call reads `Side.BUY` and `Tif.IOC`, never a
bare 3 or "buy"."""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum, IntEnum

SPOT_ASSET_OFFSET = 10_000
HIP3_ASSET_OFFSET = 100_000
HIP3_DEX_ASSETS = 10_000

# The withdrawal band's bounds (Constants.sol MIN_WITHDRAW_SLIPPAGE_BPS, EMERGENCY_PRICE_BAND_BPS) and the most perp
# markets an Agent-mode withdrawal may list (MAX_WITHDRAW_MARKETS).
MIN_BAND_BPS = 10
MAX_BAND_BPS = 500
MAX_WITHDRAW_MARKETS = 10
# HyperCore refuses orders under 10 USD; a withdrawal's slice under it is charged but not sent (MIN_ORDER_USD).
MIN_ORDER_USD = 10 * 10**6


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


class Band(Enum):
    """How a withdrawer picks the band of their closes (`withdraw`'s `maxSlippageBps`): the site's Auto (what the
    books would cost now, with room on top), the narrowest the contract takes (10 bps) or the widest (5%). A number
    of bps does as well wherever a `Band` is taken."""

    AUTO = "auto"
    NARROWEST = "narrowest"
    WIDEST = "widest"


class Resolved(IntEnum):
    """Why a withdrawal resolved as it did (`WithdrawalResolved.reason`): its closes filled in full, they did not fill
    within its band (the unfilled part is cancelled), or the vault stopped before they landed."""

    FULL = 0
    UNFILLED = 1
    STOPPED = 2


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
    is the vault's part of the fixed closing charge a withdrawer pays (the band and the taker fee are the rest)."""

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
    """A withdrawal record (`withdrawal(id)`): its amount is fixed at the request (shares burned at the exit price
    less the fixed closing charge), its one closing round goes out at `max_slippage_bps`, and the next call once the
    closes have landed resolves it (`resolved`): paid for the part that filled, the rest cancelled. `shares` and
    `assets` are the request's until then, the kept part after."""

    id: int
    owner: str
    requested_at: int
    paid: bool
    resolved: bool
    tried: bool
    max_slippage_bps: int
    sent_block: int
    shares: int
    price: int
    assets: int
    cum_assets: int
    fee_shares: int
    close_num: int
    close_den: int

    @property
    def closes(self) -> bool:
        """Whether it has a closing round at all (a slice of its share reached the exchange minimum)."""
        return self.close_den != 0

    @property
    def waiting(self) -> bool:
        """Whether its round has not gone out yet: it waits for an earlier withdrawal to resolve."""
        return self.closes and not self.resolved and self.sent_block == 0


@dataclass(frozen=True)
class Request:
    """What `withdraw` fixed, from its `Withdrawn` event: the shares burned (after the performance fee), what they
    were worth at the exit price (`gross`), the notional of the withdrawer's share of every position (`close_notional`,
    slices under 10 USD included), the fixed closing charge on it and what is owed (`assets` = gross − charge); and
    what its closing round sent in the same call (`PositionsReduced`: `closed_notional`, `done`)."""

    id: int
    owner: str
    shares: int
    assets: int
    close_notional: int
    charge: int
    price: int
    band_bps: int
    receipt: Receipt
    closed_notional: int = 0
    done: bool = False
    usdc_before: int = 0  # the owner's USDC on HyperEVM before the request (a request may be paid in its own call)

    @property
    def gross(self) -> int:
        return self.assets + self.charge

    @property
    def sent(self) -> bool:
        """Whether its closes went out in the request's own call."""
        return self.done


@dataclass(frozen=True)
class Resolution:
    """`WithdrawalResolved`: `filled_bps` of what the closes sent filled; `assets` is paid for that part, the rest is
    cancelled and `shares_returned` (burned and fee shares) go back to the owner, uncharged."""

    id: int
    owner: str
    filled_bps: int
    assets: int
    shares_returned: int
    reason: Resolved
    block: int
    tx: str

    @property
    def filled(self) -> bool:
        return self.filled_bps == 10_000

    @property
    def cancelled(self) -> bool:
        return self.filled_bps == 0

    @property
    def partial(self) -> bool:
        return 0 < self.filled_bps < 10_000

    def __str__(self) -> str:
        what = "filled in full" if self.filled else "cancelled, shares back" if self.cancelled else f"filled {self.filled_bps / 100:.2f}%"
        return f"{what} ({self.reason.name.lower()})"


@dataclass(frozen=True)
class Payout:
    """A withdrawal from the request to the payment: what was fixed, how it resolved, what the withdrawer received on
    HyperEVM and how many `processWithdrawal` calls it took (0: paid in the request's own call)."""

    request: Request
    resolution: Resolution
    received: int
    calls: int

    @property
    def id(self) -> int:
        return self.request.id

    @property
    def as_quoted(self) -> bool:
        """Paid exactly what the request fixed: the closes filled in full."""
        return self.resolution.filled and self.received == self.request.assets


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
