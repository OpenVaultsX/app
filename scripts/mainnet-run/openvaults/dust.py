"""The no-unsellable-dust rule.

A spot buy's fee is taken in the bought token and HyperCore sizes orders in whole lots (10^-szDecimals of the token),
so a balance keeps a remainder under one lot that no order can sell, and a balance whose whole lots are under
HyperCore's 10 USD minimum cannot be sold at all. The 31 Dec 2026 run left about 6.7 USD that way in its two stopped
vaults, most of it in coarse-lot tokens (one lot of XMR2 was about 4 USD, of HTAO 1.6). So the run:

- trades only spot tokens whose one lot is worth under `MAX_TEST_LOT_USD`, so a remainder is worth less than that;
- buys enough extra lots that the whole lots left after the fee still make the sale it means to make;
- sells every spot token back before a stop, and refuses to stop a vault whose spot balances hold more than that.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

from .model import MIN_ORDER_USD
from .units import BPS, ceil_div, usd

MAX_TEST_LOT_USD = 0.05
# A sale is sized at least this much: HyperCore's 10 USD minimum (MIN_ORDER_USD) with room for the price to move.
MIN_SALE_USD = 10.5
# Whole lots worth this much are sold back; under it a sale risks the minimum.
SELLABLE_USD = 10.2
# The most the harness lets a buy's in-token fee take of the lots bought (a spot buy that lands 0.2% short, less one
# lot, counts as filled whole).
IN_TOKEN_FEE_BOUND_BPS = 20


def is_test_token(lot_usd: float, max_lot_usd: float = MAX_TEST_LOT_USD) -> bool:
    """Whether the run may trade a spot token whose one lot is worth `lot_usd`."""
    return lot_usd < max_lot_usd


def fee_lots(lots: int, fee_bps: int = IN_TOKEN_FEE_BOUND_BPS) -> int:
    """The most lots an in-token fee of at most `fee_bps` takes from a buy of `lots`."""
    return ceil_div(lots * fee_bps, BPS)


def lots_to_buy(lot_usd: float, want_usd: float, fee_bps: int = IN_TOKEN_FEE_BOUND_BPS) -> int:
    """Lots to buy so that the whole lots left after the fee are worth at least `want_usd` and at least the sale
    minimum: the sale's lots plus the fee's lots on the whole buy and one more for the fee's rounding."""
    sale = max(math.ceil(want_usd / lot_usd), math.ceil(MIN_SALE_USD / lot_usd), 1)
    lots = sale + fee_lots(sale, fee_bps) + 1
    while lots - fee_lots(lots, fee_bps) - 1 < sale:
        lots += 1
    return lots


def whole_fill(lots: int) -> int:
    """The lots a spot order of `lots` must at least move to count as filled whole (a buy's fee is taken in the token)."""
    return lots * (BPS - IN_TOKEN_FEE_BOUND_BPS) // BPS - 1


@dataclass(frozen=True)
class SpotHolding:
    """A vault's balance of one spot token on HyperCore, valued at its oracle (USDC, 6 decimals)."""

    name: str
    lots: int
    value: int
    whole_lots_value: int

    @property
    def unsellable(self) -> int:
        """What no sale can take (`CoreValuation.unsellable`): all of it when its whole lots are under HyperCore's
        minimum order, else the remainder under one lot."""
        return self.value - self.whole_lots_value if self.whole_lots_value >= MIN_ORDER_USD else self.value


def stop_blockers(holdings: list[SpotHolding], max_lot_usd: float = MAX_TEST_LOT_USD) -> list[SpotHolding]:
    """The holdings that would leave dust worth one test-token lot or more in a stopped vault."""
    return [h for h in holdings if h.unsellable >= usd(max_lot_usd)]
