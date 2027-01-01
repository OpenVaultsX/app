"""HyperCore as the harness sees it: the read precompiles through HyperEVM, and the public info API with its answers
parsed into typed values."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from enum import IntEnum, StrEnum

from . import parse
from .chain import Chain, signed, word
from .rpc import LATEST, BlockTag, ChainError, post_json

HIP3_PERP_FROM = 10_000  # dex × 10000 + index: HIP-3 perps need the uint32 position precompile


class Precompile(IntEnum):
    POSITION = 0x800
    SPOT_BALANCE = 0x801
    WITHDRAWABLE = 0x803
    MARK_PX = 0x806
    ORACLE_PX = 0x807
    SPOT_PX = 0x808
    ACCOUNT_MARGIN_SUMMARY = 0x80F
    # The position precompile with a uint32 perp index (HIP-3: dex × 10000 + index), as the contracts read it: 0x800
    # takes a uint16, so HIP-3 perps from dex 7 on (index > 65535) need this one.
    POSITION2 = 0x813

    @property
    def address(self) -> str:
        return f"0x{self.value:040x}"


@dataclass(frozen=True)
class PerpPosition:
    """The position precompile's answer: the signed size in lots and the leverage HyperCore margins it at."""

    szi: int
    leverage: int


@dataclass(frozen=True)
class SpotBalance:
    """A spot balance in the token's wei units (USDC: 8 decimals); `hold` is what resting orders hold."""

    total: int
    hold: int

    @property
    def free(self) -> int:
        return max(self.total - self.hold, 0)


@dataclass(frozen=True)
class MarginSummary:
    """A perp dex's account: value, margin used, notional (USDC, 6 decimals)."""

    account_value: int
    margin_used: int
    notional: int


class Core:
    """HyperCore reads for one chain. Prices come raw as the precompiles give them."""

    def __init__(self, chain: Chain) -> None:
        self.chain = chain

    def _read(self, precompile: Precompile, *args: int | str, block: BlockTag = LATEST) -> list[int]:
        got = self.chain.read([(precompile.address, "".join(word(a) for a in args))], block)[0]
        if got is None:
            raise ChainError(f"precompile {precompile.name} failed for {args}")
        return got

    def mark_px(self, perp: int, block: BlockTag = LATEST) -> int:
        return self._read(Precompile.MARK_PX, perp, block=block)[0]

    def oracle_px(self, perp: int, block: BlockTag = LATEST) -> int:
        return self._read(Precompile.ORACLE_PX, perp, block=block)[0]

    def spot_px(self, pair: int, block: BlockTag = LATEST) -> int:
        return self._read(Precompile.SPOT_PX, pair, block=block)[0]

    def position(self, user: str, perp: int, block: BlockTag = LATEST) -> PerpPosition:
        precompile = Precompile.POSITION2 if perp >= HIP3_PERP_FROM else Precompile.POSITION
        w = self._read(precompile, user, perp, block=block)
        return PerpPosition(signed(w[0]), w[3])

    def spot_balance(self, user: str, token: int, block: BlockTag = LATEST) -> SpotBalance:
        w = self._read(Precompile.SPOT_BALANCE, user, token, block=block)
        return SpotBalance(w[0], w[1])

    def withdrawable(self, user: str, block: BlockTag = LATEST) -> int:
        """USDC (6 decimals) the perp account can send away now."""
        return self._read(Precompile.WITHDRAWABLE, user, block=block)[0]

    def margin_summary(self, dex: int, user: str, block: BlockTag = LATEST) -> MarginSummary:
        w = self._read(Precompile.ACCOUNT_MARGIN_SUMMARY, dex, user, block=block)
        return MarginSummary(signed(w[0]), w[1], w[2])


# ---------------------------------------------------------------- the info API


class InfoType(StrEnum):
    """The info API requests the harness sends."""

    OPEN_ORDERS = "openOrders"
    USER_FILLS = "userFills"
    SPOT_META = "spotMeta"
    META = "meta"
    ALL_MIDS = "allMids"
    PERP_DEXS = "perpDexs"
    META_AND_ASSET_CTXS = "metaAndAssetCtxs"


class FillSide(StrEnum):
    """A fill's side as `userFills` writes it."""

    BID = "B"
    ASK = "A"


@dataclass(frozen=True)
class OpenOrder:
    coin: str
    oid: int

    @classmethod
    def parse(cls, value: object) -> OpenOrder:
        m = parse.obj(value, "open order")
        return cls(parse.text(m, "coin"), parse.integer(m, "oid"))


@dataclass(frozen=True)
class UserFill:
    coin: str
    side: FillSide
    price: float
    size: float
    fee: float

    @classmethod
    def parse(cls, value: object) -> UserFill:
        m = parse.obj(value, "fill")
        return cls(
            parse.text(m, "coin"),
            FillSide(parse.text(m, "side")),
            parse.number(m, "px"),
            parse.number(m, "sz"),
            parse.number_or(m, "fee", 0.0),
        )


@dataclass(frozen=True)
class SpotToken:
    index: int
    name: str
    sz_decimals: int
    wei_decimals: int


@dataclass(frozen=True)
class SpotPair:
    index: int
    name: str
    tokens: tuple[int, ...]


@dataclass(frozen=True)
class SpotMeta:
    tokens: dict[int, SpotToken]
    pairs: dict[int, SpotPair]

    @classmethod
    def parse(cls, value: object) -> SpotMeta:
        m = parse.obj(value, "spotMeta")
        tokens = {}
        for t in parse.items(m.get("tokens"), "tokens"):
            tm = parse.obj(t)
            tokens[parse.integer(tm, "index")] = SpotToken(
                parse.integer(tm, "index"), parse.text(tm, "name"), parse.integer(tm, "szDecimals"), parse.integer(tm, "weiDecimals")
            )
        pairs = {}
        for u in parse.items(m.get("universe"), "universe"):
            um = parse.obj(u)
            pairs[parse.integer(um, "index")] = SpotPair(
                parse.integer(um, "index"),
                parse.text(um, "name"),
                tuple(int(x) for x in parse.items(um.get("tokens"), "tokens") if isinstance(x, int)),
            )
        return cls(tokens, pairs)


@dataclass(frozen=True)
class PerpInfo:
    """A perp of a dex's universe, with its context when the answer carried one."""

    index: int
    name: str
    sz_decimals: int
    max_leverage: int
    delisted: bool
    day_volume_usd: float = 0.0
    mark: float = 0.0
    oracle: float = 0.0


def parse_universe(value: object) -> list[PerpInfo]:
    m = parse.obj(value, "meta")
    out = []
    for i, u in enumerate(parse.items(m.get("universe"), "universe")):
        um = parse.obj(u)
        out.append(
            PerpInfo(
                i,
                parse.text(um, "name"),
                parse.integer(um, "szDecimals"),
                parse.integer_or(um, "maxLeverage", 1),
                parse.flag(um, "isDelisted"),
            )
        )
    return out


def parse_meta_and_contexts(value: object) -> list[PerpInfo]:
    universe, contexts = parse.items(value, "metaAndAssetCtxs")[:2]
    out = []
    for perp, ctx in zip(parse_universe(universe), parse.items(contexts, "asset contexts"), strict=False):
        c = parse.obj(ctx)
        out.append(
            PerpInfo(
                perp.index,
                perp.name,
                perp.sz_decimals,
                perp.max_leverage,
                perp.delisted,
                parse.number(c, "dayNtlVlm"),
                parse.number(c, "markPx"),
                parse.number(c, "oraclePx"),
            )
        )
    return out


def parse_dex_names(value: object) -> dict[int, str]:
    """`perpDexs`: the dexes by index (the first, the main dex, is null)."""
    return {i: parse.text(parse.obj(d), "name") for i, d in enumerate(parse.items(value, "perpDexs")) if d is not None}


class InfoClient:
    """The public info API."""

    def __init__(self, url: str, transport: Callable[[str, Mapping[str, object]], object] = post_json) -> None:
        self.url, self._transport = url, transport

    def ask(self, kind: InfoType, **fields: object) -> object:
        return self._transport(self.url, {"type": kind.value, **fields})

    def open_orders(self, user: str) -> tuple[OpenOrder, ...]:
        return tuple(OpenOrder.parse(o) for o in parse.items(self.ask(InfoType.OPEN_ORDERS, user=user), "openOrders"))

    def fills(self, user: str, coin: str, n: int = 2) -> list[UserFill]:
        """The latest fills on `coin`; empty where the API has none (the local model)."""
        try:
            got = [UserFill.parse(f) for f in parse.items(self.ask(InfoType.USER_FILLS, user=user), "userFills")]
        except (OSError, ValueError):
            return []
        return [f for f in got if f.coin == coin][:n]

    def spot_meta(self) -> SpotMeta:
        return SpotMeta.parse(self.ask(InfoType.SPOT_META))

    def perps(self) -> list[PerpInfo]:
        return parse_universe(self.ask(InfoType.META))

    def mids(self) -> dict[str, float]:
        return parse.number_map(self.ask(InfoType.ALL_MIDS), "allMids")

    def dex_names(self) -> dict[int, str]:
        return parse_dex_names(self.ask(InfoType.PERP_DEXS))

    def dex_perps(self, dex: str) -> list[PerpInfo]:
        return parse_meta_and_contexts(self.ask(InfoType.META_AND_ASSET_CTXS, dex=dex))
