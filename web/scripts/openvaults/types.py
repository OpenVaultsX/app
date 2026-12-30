"""The fixed choices and the structures the package passes around, so a call reads `Side.BUY` and `Tif.IOC`, never a
bare 3 or "buy"."""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum, IntEnum

SPOT_ASSET_OFFSET = 10_000
HIP3_ASSET_OFFSET = 100_000
HIP3_DEX_ASSETS = 10_000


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
    close_slippage_bps: int = 100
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
                f"{self.close_fee_bps},{self.min_leader_share_bps},{self.max_drawdown_bps},{self.close_slippage_bps},"
                f"{self.price_band_bps},{self.max_order_notional_bps},{self.initial_agent},{markets},{self.lockup_seconds},"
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
    """A withdrawal record (`withdrawal(id)`)."""

    id: int
    owner: str
    paid: bool
    tried: bool
    shares: int
    price: int
    assets: int
    cum_assets: int
    round: int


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
class Payout:
    """A withdrawal settled: what the withdrawer received, how many closing rounds and `processWithdrawal` calls it
    took, the measured closing cost (None when none was held back) and what was held back."""

    id: int
    received: int
    rounds: int
    calls: int
    cost: int | None
    held: int


@dataclass(frozen=True)
class Tunables:
    """`VaultFactory.tunables()`."""

    min_withdrawal: int
    taker_fee_bps: int
    close_slippage_cap_bps: int
    close_retry_delay: int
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
