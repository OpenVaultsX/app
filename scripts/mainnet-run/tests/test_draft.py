"""The draft flow's pure rules: the market list over the creation and `listMarkets` calls, the tracked-token cap and
the leader's stop reason."""

from __future__ import annotations

import unittest

from openvaults import rules
from openvaults.model import Market, MarketKind
from openvaults.scenario import draft_create, draft_per_batch


def spot(i: int) -> Market:
    return Market(f"T{i}/USDC", MarketKind.SPOT, 10_000 + i, 1, 5, 0, token=300 + i, wei_decimals=6)


def hip3(i: int, dex: int = 1) -> Market:
    return Market(f"x:M{i}", MarketKind.HIP3, 100_000 + dex * 10_000 + i, 2, dex=dex)


SPOTS = [spot(i) for i in range(30)]


class DraftPlan(unittest.TestCase):
    def test_the_creation_takes_the_first_markets_and_the_calls_the_rest_in_order(self) -> None:
        markets = [hip3(0), hip3(1), *SPOTS[:10]]
        plan = rules.draft_plan(markets, 6, 3)
        self.assertEqual(plan.create, tuple(markets[:6]))
        self.assertEqual([len(b) for b in plan.batches], [3, 3])
        self.assertEqual(plan.markets, tuple(markets))

    def test_a_call_is_cut_where_it_would_pass_a_small_block_with_the_margin(self) -> None:
        plan = rules.draft_plan(SPOTS, 1, 100)
        for batch in plan.batches:
            self.assertTrue(rules.fits_small_block(rules.listing_gas(batch)))
        first = plan.batches[0]
        self.assertFalse(rules.fits_small_block(rules.listing_gas(SPOTS[1 : len(first) + 2])))
        self.assertEqual(plan.markets, tuple(SPOTS))

    def test_the_whole_list_with_the_creation_needs_no_call(self) -> None:
        plan = rules.draft_plan(SPOTS[:4], 4, 1, referral=False)
        self.assertEqual(plan.batches, ())

    def test_a_creation_over_the_limit_or_an_empty_one_is_refused(self) -> None:
        with self.assertRaises(ValueError):
            rules.draft_plan(SPOTS, 20, 3)
        with self.assertRaises(ValueError):
            rules.draft_plan(SPOTS, 0, 3)

    def test_vault_a_puts_half_with_the_creation_and_the_rest_in_two_calls(self) -> None:
        self.assertEqual((draft_create(12), draft_per_batch(6)), (6, 3))
        self.assertEqual((draft_create(11), draft_per_batch(6)), (5, 3))
        self.assertEqual((draft_create(1), draft_per_batch(0)), (1, 1))
        markets = [hip3(0), *SPOTS[:10]]
        create = draft_create(len(markets))
        self.assertEqual(len(rules.draft_plan(markets, create, draft_per_batch(len(markets) - create)).batches), 2)


class TrackedTokens(unittest.TestCase):
    def test_a_ninth_token_needs_a_prune_first(self) -> None:
        eight = list(range(8))
        self.assertEqual(rules.tokens_to_prune(eight, [8]), 1)
        self.assertEqual(rules.tokens_to_prune(eight[:7], [8]), 0)

    def test_a_tracked_token_is_bought_again_without_room(self) -> None:
        self.assertEqual(rules.tokens_to_prune(list(range(8)), [3]), 0)

    def test_several_buys_count_together(self) -> None:
        self.assertEqual(rules.tokens_to_prune(list(range(7)), [7, 8]), 1)
        self.assertEqual(rules.tokens_to_prune(list(range(7)), [7, 8, 1]), 1)


class LeaderStop(unittest.TestCase):
    def test_the_leaders_stop_is_one_event_with_reason_one(self) -> None:
        self.assertTrue(rules.leader_stop([1]))
        self.assertFalse(rules.leader_stop([]))
        self.assertFalse(rules.leader_stop([2]))
        self.assertFalse(rules.leader_stop([1, 1]))


class StopCloses(unittest.TestCase):
    def test_a_book_near_the_oracle_is_sold_by_the_stop(self) -> None:
        self.assertTrue(rules.stop_closes(99_900, 100_000))
        self.assertTrue(rules.stop_closes(100_150, 100_000))
        self.assertFalse(rules.stop_closes(99_800, 100_000))  # HSEI on 1 Jan: 20 bps under SEI
        self.assertFalse(rules.stop_closes(99_000, 100_000))  # HXMR on 1 Jan: 98 bps under XMR
        self.assertFalse(rules.stop_closes(100, 0))


if __name__ == "__main__":
    unittest.main()
