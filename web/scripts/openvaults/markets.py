"""The markets of `markets_v3.json` (a public snapshot of the allowlist's pairs, the main perps and one perp per HIP-3
dex) as `Market` objects, and the prices and sizes of orders on them."""

from __future__ import annotations

import json
import math
from typing import Sequence

from .core import Core
from .types import HIP3_ASSET_OFFSET, MAX_BAND_BPS, MIN_BAND_BPS, SPOT_ASSET_OFFSET, Band, Market, MarketKind, Position, Side
from .units import BPS, PX, U

# The site's Auto band (web/lib/vaults/autoSlippage.ts): room over the impact the books show, and the fallback.
AUTO_MULTIPLIER = 1.5
AUTO_MARGIN_BPS = 5
AUTO_FALLBACK_BPS = 100


def load(path: str) -> dict[str, Market]:
    """Every market of the snapshot by name."""
    with open(path) as f:
        snap = json.load(f)
    out: dict[str, Market] = {}
    for coin, p in snap["perps"].items():
        out[coin] = Market(coin, MarketKind.PERP, p["asset"], p["szDecimals"])
    for s in snap["spots"]:
        out[s["pair"]] = Market(s["pair"], MarketKind.SPOT, SPOT_ASSET_OFFSET + s["spotIndex"], s["szDecimals"], s["oraclePerp"],
                                s["oracleSzDecimals"], s["token"], s["weiDecimals"])
    for h in snap["hip3"]:
        assert h["asset"] >= HIP3_ASSET_OFFSET
        out[h["coin"]] = Market(h["coin"], MarketKind.HIP3, h["asset"], h["szDecimals"], dex=h["dex"], dex_name=h["name"])
    return out


def tick(price: int, max_decimals: int, up: bool = False) -> int:
    """A price HyperCore takes: at most `max_decimals` decimals and 5 significant figures (whole numbers always)."""
    unit = 10 ** (8 - max_decimals)
    while price // unit >= 100_000 and unit < PX:
        unit *= 10
    return -(-price // unit) * unit if up else price // unit * unit


class Pricer:
    """Live prices of a market and the sizes of orders worth a given amount."""

    def __init__(self, core: Core) -> None:
        self.core = core

    def prices(self, m: Market) -> tuple[int, int]:
        """(oracle, mark) of a perp, (oracle of the oracle perp, spot mid) of a pair; 1e8 × the human price."""
        if m.kind is MarketKind.SPOT:
            oracle, spot = self.core.oracle_px(m.oracle_perp), self.core.spot_px(m.spot_index)
            return oracle * 10 ** (2 + m.oracle_sz_decimals), spot * 10**m.sz_decimals
        scale = 10 ** (2 + m.sz_decimals)
        return self.core.oracle_px(m.perp_index) * scale, self.core.mark_px(m.perp_index) * scale

    def reference(self, m: Market) -> int:
        """The price the vault bands an order on `m` by: the mark for a HIP-3 perp, the (oracle perp's) oracle else."""
        oracle, mark = self.prices(m)
        return mark if m.kind is MarketKind.HIP3 else oracle

    def limit(self, m: Market, side: Side, pct: float | None = None) -> int:
        """The limit of a market order that fills at the book's price: `pct` past the reference price on the taking
        side (1.5% for spot, 0.7% for perps by default; the vaults' band is 2%). A negative `pct` prices it behind."""
        pct = pct if pct is not None else (1.5 if m.kind is MarketKind.SPOT else 0.7)
        price = self.reference(m) * (10_000 + int(pct * 100) * (1 if side is Side.BUY else -1)) // 10_000
        return tick(price, m.max_price_decimals, up=side is Side.SELL)

    def band_edge(self, m: Market, side: Side, band_bps: int) -> int:
        """The limit exactly at the edge of the vault's price band (inside it, by the tick rounding)."""
        price = self.reference(m) * (10_000 + band_bps * (1 if side is Side.BUY else -1)) // 10_000
        return tick(price, m.max_price_decimals, up=side is Side.SELL)

    def lot_value(self, m: Market) -> float:
        """USD of one lot (10^-szDecimals of the coin) at the reference price."""
        oracle, other = self.prices(m)
        return (oracle if m.kind is MarketKind.SPOT else other) / PX / 10**m.sz_decimals

    def lots_for(self, m: Market, usd: float) -> int:
        """Lots worth at least `usd`."""
        return max(1, math.ceil(usd * U / (self.lot_value(m) * U)))

    def spot_lots_to_buy(self, m: Market, usd: float = 11.0, sell_back: bool = True) -> int:
        """Lots to buy so that the whole lots left after HyperCore's taker fee (taken in the token) still sell back
        above the 10 USD minimum: one lot more than the sale needs."""
        n = self.lots_for(m, usd)
        return max(n, self.lots_for(m, 10.5) + 1) if sell_back else n

    # ---- the band of a withdrawal's closes

    def close_impact(self, p: Position) -> float | None:
        """How far past the contract's reference an IOC closing `p` has to go to take the book now, as a fraction: a
        long is sold off max(mark, oracle), a short bought off min(mark, oracle), a token sold off its perp's oracle;
        the best bid or ask comes from the info API's book. None when the book cannot be read."""
        m = p.market
        oracle, other = self.prices(m)
        book = self.core.best_prices(m.coin)
        if not book:
            return None
        bid, ask = book
        if m.kind is MarketKind.SPOT or p.lots > 0:
            ref = oracle if m.kind is MarketKind.SPOT else max(oracle, other)
            return max(0.0, (ref / PX - bid) / (ref / PX))
        ref = min(oracle, other)
        return max(0.0, (ask - ref / PX) / (ref / PX))

    def auto_band(self, positions: Sequence[Position]) -> int:
        """The site's Auto band (web/lib/vaults/autoSlippage.ts): the worst market's impact × 1.5 plus 5 bps, rounded
        up to whole bps and clamped to the contract's bounds; 1% when a book cannot be read. Without positions the
        narrowest band: there is nothing to close."""
        impacts = [self.close_impact(p) for p in positions if p.is_open]
        if not impacts:
            return MIN_BAND_BPS
        if any(i is None for i in impacts):
            return AUTO_FALLBACK_BPS
        worst = max(i for i in impacts if i is not None)
        return min(MAX_BAND_BPS, max(MIN_BAND_BPS, math.ceil(worst * AUTO_MULTIPLIER * BPS) + AUTO_MARGIN_BPS))

    def band_bps(self, band: Band | int, positions: Sequence[Position]) -> int:
        """A band in bps: a number as given, else the choice resolved against the vault's open positions."""
        if isinstance(band, int):
            return band
        return {Band.AUTO: lambda: self.auto_band(positions), Band.NARROWEST: lambda: MIN_BAND_BPS, Band.WIDEST: lambda: MAX_BAND_BPS}[band]()
