"""The market snapshot (`markets.json`: the allowlist's spot pairs, the main perps and one perp per HIP-3 dex) and the
prices and sizes of orders on its markets."""

from __future__ import annotations

import json
import math
from dataclasses import dataclass
from pathlib import Path

from . import parse
from .hypercore import Core
from .model import HIP3_ASSET_OFFSET, SPOT_ASSET_OFFSET, Market, MarketKind, Side
from .rpc import LATEST, BlockTag
from .units import BPS, E8, ceil_div, perp_price_e8, pow10, spot_price_e8


@dataclass(frozen=True)
class SnapshotPerp:
    coin: str
    asset: int
    sz_decimals: int
    mid: float


@dataclass(frozen=True)
class SnapshotSpot:
    """A pair of the allowlist: its token, the token's decimals and the perp whose oracle bands and values it."""

    pair: str
    spot_index: int
    token: int
    sz_decimals: int
    wei_decimals: int
    oracle_perp: int
    oracle_name: str
    oracle_sz_decimals: int
    mid: float | None
    oracle_mid: float

    @property
    def price(self) -> float:
        return self.mid or self.oracle_mid

    @property
    def lot_usd(self) -> float:
        """One lot at the snapshot's price."""
        return self.price / pow10(self.sz_decimals)

    @classmethod
    def parse(cls, value: object) -> SnapshotSpot:
        s = parse.obj(value, "spot")
        return cls(
            parse.text(s, "pair"),
            parse.integer(s, "spotIndex"),
            parse.integer(s, "token"),
            parse.integer(s, "szDecimals"),
            parse.integer(s, "weiDecimals"),
            parse.integer(s, "oraclePerp"),
            parse.text(s, "oracleName"),
            parse.integer(s, "oracleSzDecimals"),
            parse.optional_number(s, "mid"),
            parse.number(s, "oracleMid"),
        )

    def to_json(self) -> dict[str, object]:
        return {
            "pair": self.pair,
            "spotIndex": self.spot_index,
            "token": self.token,
            "szDecimals": self.sz_decimals,
            "weiDecimals": self.wei_decimals,
            "oraclePerp": self.oracle_perp,
            "oracleName": self.oracle_name,
            "oracleSzDecimals": self.oracle_sz_decimals,
            "mid": self.mid,
            "oracleMid": self.oracle_mid,
        }


@dataclass(frozen=True)
class SnapshotHip3:
    """The most traded perp of an allowed HIP-3 dex."""

    dex: int
    name: str
    index: int
    asset: int
    coin: str
    sz_decimals: int
    max_leverage: int
    mid: float
    oracle: float
    day_volume_usd: int

    @classmethod
    def parse(cls, value: object) -> SnapshotHip3:
        h = parse.obj(value, "hip3")
        return cls(
            parse.integer(h, "dex"),
            parse.text(h, "name"),
            parse.integer(h, "index"),
            parse.integer(h, "asset"),
            parse.text(h, "coin"),
            parse.integer(h, "szDecimals"),
            parse.integer(h, "maxLeverage"),
            parse.number(h, "mid"),
            parse.number(h, "oracle"),
            parse.integer(h, "dayVolumeUsd"),
        )

    def to_json(self) -> dict[str, object]:
        return {
            "dex": self.dex,
            "name": self.name,
            "index": self.index,
            "asset": self.asset,
            "coin": self.coin,
            "szDecimals": self.sz_decimals,
            "maxLeverage": self.max_leverage,
            "mid": self.mid,
            "oracle": self.oracle,
            "dayVolumeUsd": self.day_volume_usd,
        }


@dataclass(frozen=True)
class MarketSnapshot:
    taken_at: str
    hype_usd: float
    perps: tuple[SnapshotPerp, ...]
    spots: tuple[SnapshotSpot, ...]
    hip3: tuple[SnapshotHip3, ...]

    @classmethod
    def parse(cls, value: object) -> MarketSnapshot:
        m = parse.obj(value, "markets snapshot")
        perps = []
        for coin, v in parse.obj(m.get("perps"), "perps").items():
            p = parse.obj(v, coin)
            perps.append(SnapshotPerp(coin, parse.integer(p, "asset"), parse.integer(p, "szDecimals"), parse.number(p, "mid")))
        return cls(
            parse.text(m, "takenAt"),
            parse.number(m, "hypeUsd"),
            tuple(perps),
            tuple(SnapshotSpot.parse(s) for s in parse.items(m.get("spots"), "spots")),
            tuple(SnapshotHip3.parse(h) for h in parse.items(m.get("hip3"), "hip3")),
        )

    @classmethod
    def load(cls, path: Path) -> MarketSnapshot:
        with open(path) as f:
            return cls.parse(json.load(f))

    def to_json(self) -> dict[str, object]:
        perps = {p.coin: {"asset": p.asset, "szDecimals": p.sz_decimals, "mid": p.mid} for p in self.perps}
        return {
            "takenAt": self.taken_at,
            "hypeUsd": self.hype_usd,
            "perps": perps,
            "spots": [s.to_json() for s in self.spots],
            "hip3": [h.to_json() for h in self.hip3],
        }

    def markets(self) -> dict[str, Market]:
        """Every market of the snapshot by name."""
        out: dict[str, Market] = {}
        for p in self.perps:
            out[p.coin] = Market(p.coin, MarketKind.PERP, p.asset, p.sz_decimals)
        for s in self.spots:
            out[s.pair] = Market(
                s.pair,
                MarketKind.SPOT,
                SPOT_ASSET_OFFSET + s.spot_index,
                s.sz_decimals,
                s.oracle_perp,
                s.oracle_sz_decimals,
                s.token,
                s.wei_decimals,
            )
        for h in self.hip3:
            if h.asset < HIP3_ASSET_OFFSET:
                raise parse.ParseError(f"{h.coin}: a HIP-3 asset id is at least {HIP3_ASSET_OFFSET}, not {h.asset}")
            out[h.coin] = Market(h.coin, MarketKind.HIP3, h.asset, h.sz_decimals, dex=h.dex, dex_name=h.name)
        return out


def tick(price: int, max_decimals: int, up: bool = False) -> int:
    """A price HyperCore takes: at most `max_decimals` decimals and 5 significant figures (whole numbers always)."""
    unit = pow10(8 - max_decimals)
    while price // unit >= 100_000 and unit < E8:
        unit *= 10
    return ceil_div(price, unit) * unit if up else price // unit * unit


@dataclass(frozen=True)
class MarketPrices:
    """1e8 × the human price: a perp's oracle and mark, or a pair's oracle perp's oracle and its spot price."""

    oracle: int
    book: int


class Pricer:
    """Live prices of a market and the sizes of orders worth a given amount."""

    def __init__(self, core: Core) -> None:
        self.core = core

    def prices(self, m: Market, block: BlockTag = LATEST) -> MarketPrices:
        if m.is_spot:
            oracle = perp_price_e8(self.core.oracle_px(m.oracle_perp, block), m.oracle_sz_decimals)
            return MarketPrices(oracle, spot_price_e8(self.core.spot_px(m.spot_index, block), m.sz_decimals))
        return MarketPrices(
            perp_price_e8(self.core.oracle_px(m.perp_index, block), m.sz_decimals),
            perp_price_e8(self.core.mark_px(m.perp_index, block), m.sz_decimals),
        )

    def reference(self, m: Market) -> int:
        """The price the vault bands an order on `m` by: the mark for a HIP-3 perp, the (oracle perp's) oracle else."""
        p = self.prices(m)
        return p.book if m.kind is MarketKind.HIP3 else p.oracle

    def _past_reference(self, m: Market, side: Side, bps: int) -> int:
        price = self.reference(m) * (BPS + bps * side.sign) // BPS
        return tick(price, m.max_price_decimals, up=side is Side.SELL)

    def limit(self, m: Market, side: Side, pct: float | None = None) -> int:
        """The limit of a market order that fills at the book's price: `pct` past the reference price on the taking
        side (1.5% for spot, 0.7% for perps by default; the vaults' band is 2%). A negative `pct` prices it behind."""
        pct = pct if pct is not None else (1.5 if m.is_spot else 0.7)
        return self._past_reference(m, side, int(pct * 100))

    def band_edge(self, m: Market, side: Side, band_bps: int, inside_bps: int = 10) -> int:
        """The limit at the edge of the vault's price band, `inside_bps` inside it: on a live market the reference can
        move between this read and the block the order lands in, and an order past the band reverts PriceOutOfBand."""
        return self._past_reference(m, side, band_bps - inside_bps)

    def lot_value(self, m: Market) -> float:
        """USD of one lot (10^-szDecimals of the coin) at the reference price (a pair's oracle, a perp's mark)."""
        p = self.prices(m)
        return (p.oracle if m.is_spot else p.book) / E8 / pow10(m.sz_decimals)

    def lots_for(self, m: Market, usd: float) -> int:
        """Lots worth at least `usd`."""
        return max(1, math.ceil(usd / self.lot_value(m)))
