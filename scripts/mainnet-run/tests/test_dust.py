"""The no-unsellable-dust rule: which tokens the run trades, how much it buys, and what stops a stop."""

from __future__ import annotations

import math
import unittest

from openvaults import dust
from openvaults.markets import MarketSnapshot
from openvaults.record import RunRecord
from openvaults.units import usd
from tests import MARKETS, RUN_RECORD


class TestTokens(unittest.TestCase):
    def test_only_tokens_whose_lot_is_worth_under_five_cents_are_traded(self) -> None:
        snapshot = MarketSnapshot.load(MARKETS)
        traded = sorted(s.pair for s in snapshot.spots if dust.is_test_token(s.lot_usd))
        self.assertEqual(traded, ["HSEI/USDC", "HXMR/USDC", "ONEAR/USDC", "UENA/USDC", "UMON/USDC", "UPUMP/USDC", "UXPL/USDC"])
        coarse = {s.pair: s.lot_usd for s in snapshot.spots if not dust.is_test_token(s.lot_usd)}
        self.assertGreater(coarse["XMR2/USDC"], 3)  # one lot of XMR2 was about 4 USD on 31 Dec
        self.assertGreater(coarse["HTAO/USDC"], 1.5)

    def test_the_limit_is_a_setting(self) -> None:
        self.assertTrue(dust.is_test_token(0.059, max_lot_usd=0.06))
        self.assertFalse(dust.is_test_token(0.05))


class Sizing(unittest.TestCase):
    def test_after_the_most_fee_the_whole_lots_still_make_the_sale(self) -> None:
        for lot_usd in (0.0003, 0.0036, 0.0121, 0.0253, 0.049):
            for want in (11.0, 19.0, 190.0):
                with self.subTest(lot_usd=lot_usd, want=want):
                    lots = dust.lots_to_buy(lot_usd, want)
                    sale = max(math.ceil(want / lot_usd), math.ceil(dust.MIN_SALE_USD / lot_usd))
                    worst_fee = math.ceil(lots * dust.IN_TOKEN_FEE_BOUND_BPS / 10_000)
                    self.assertGreaterEqual(lots - worst_fee - 1, sale)  # whole lots left even when the fee leaves a fraction
                    self.assertGreaterEqual((lots - worst_fee - 1) * lot_usd, dust.MIN_SALE_USD)
                    self.assertLess(lots * lot_usd, max(want, dust.MIN_SALE_USD) * 1.0025 + 2 * lot_usd)  # 0.25% extra at most

    def test_a_buy_counts_as_filled_when_the_fee_took_no_more_than_the_bound(self) -> None:
        self.assertEqual(dust.whole_fill(10_000), 9_979)
        self.assertLessEqual(dust.whole_fill(37_413), 37_413 - dust.fee_lots(37_413))

    def test_the_fee_bound_holds_for_every_token_the_december_run_bought_and_sold(self) -> None:
        # A token bought and sold back whole: what the sale could not take is the in-token fee (and the rounding).
        for name, m in RunRecord.load(RUN_RECORD).markets.items():
            if m.kind != "spot" or len(m.orders) < 2:
                continue
            bought, sold = m.orders[0].lots, sum(o.lots for o in m.orders[1:])
            with self.subTest(name):
                self.assertLessEqual(bought - sold, dust.fee_lots(bought) + 1)


def holding(value: float, whole_lots: float, lots: int = 1) -> dust.SpotHolding:
    return dust.SpotHolding("T/USDC", lots, usd(value), usd(whole_lots))


class BeforeTheStop(unittest.TestCase):
    def test_nothing_or_crumbs_under_one_test_lot_pass(self) -> None:
        self.assertEqual(dust.stop_blockers([holding(0, 0, 0), holding(0.03, 0, 0)]), [])

    def test_a_saleable_balance_passes_when_its_remainder_is_a_crumb(self) -> None:
        self.assertEqual(dust.stop_blockers([holding(25.04, 25.0, 1000)]), [])

    def test_whole_lots_under_the_minimum_block_the_stop(self) -> None:
        small = holding(3.96, 3.96)  # the XMR2 left on 31 Dec: one lot, under 10 USD
        self.assertEqual(dust.stop_blockers([small, holding(0.01, 0, 0)]), [small])
        self.assertEqual(small.unsellable, usd(3.96))

    def test_a_remainder_worth_a_coarse_lot_blocks_the_stop(self) -> None:
        coarse = holding(11.5, 10.0, 10)  # whole lots sell, but 1.5 USD under one lot stays
        self.assertEqual(dust.stop_blockers([coarse]), [coarse])

    def test_the_december_run_would_have_been_stopped_before_its_stops(self) -> None:
        left = {name: m.dust_left for name, m in RunRecord.load(RUN_RECORD).markets.items() if m.dust_left is not None}
        blocked = sorted(n for n, v in left.items() if dust.stop_blockers([holding(v, 0, 0)]))
        self.assertEqual(blocked, ["HTAO/USDC", "HYPE/USDC", "PURR/USDC", "UBTC/USDC", "UETH/USDC", "UZEC/USDC", "XMR2/USDC"])
        snapshot = {s.pair: s for s in MarketSnapshot.load(MARKETS).spots}
        self.assertTrue(all(not dust.is_test_token(snapshot[n].lot_usd) for n in blocked))


if __name__ == "__main__":
    unittest.main()
