"""The contract's formulas and the tolerances, on made-up states and on the 31 Dec 2026 run record."""

from __future__ import annotations

import unittest
from dataclasses import replace
from typing import ClassVar

from openvaults import rules
from openvaults.model import FRACTION_ONE, Market, MarketKind, Payment, Quote, Withdrawal
from openvaults.record import PayoutRecord, RunRecord
from openvaults.units import PRICE_SCALE, SHARE, USDC, usd
from tests import RUN_RECORD

OWNER, LEADER, ROUTER = "0x" + "d1" * 20, "0x" + "11" * 20, "0x" + "fe" * 20
P_OUT = 10**18  # 1 USDC per share


def record(id_: int = 0, shares: int = 30 * SHARE, paid: int = 0, block: int = 100) -> Withdrawal:
    return Withdrawal(id_, OWNER, 0, block, shares, paid, 0)


def payment(id_: int = 0, shares: int = 30 * SHARE, assets: int = 0, done: bool = True, index: int = 0, block: int = 110) -> Payment:
    return Payment(id_, OWNER, shares, assets, 0, 0, done, block, "0xtx", index)


def state(**changes: object) -> rules.QueueState:
    base = rules.QueueState(
        p_out=P_OUT,
        supply=200 * SHARE,
        locked=30 * SHARE,
        last_round_block=0,
        notional=usd(100),
        cash=usd(1000),
        perf_bps=1000,
        close_bps=10,
        taker_bps=5,
        records={0: record()},
        entries={OWNER: P_OUT},
        exempt=frozenset({LEADER, ROUTER}),
        exact=True,
    )
    return replace(base, **changes)  # type: ignore[arg-type]


class PaymentFormula(unittest.TestCase):
    def test_a_whole_record_pays_the_close_fee_and_no_round_fee_before_any_round(self) -> None:
        e = rules.expected_payments([payment()], state())[(0, 0)]
        fee = usd(100) * 10 // 10_000 * 30 * SHARE // (200 * SHARE)  # closeFeeBps × notional × shares / supply
        self.assertEqual((e.shares, e.fee, e.round_fee, e.done), (30 * SHARE, fee, 0, True))
        self.assertEqual(e.assets, 30 * USDC - fee)
        self.assertFalse(e.round_due)

    def test_the_round_fee_is_due_once_a_round_went_out_at_or_after_the_request(self) -> None:
        e = rules.expected_payments([payment()], state(last_round_block=100))[(0, 0)]
        slice_ = usd(100) * 5 // 10_000 * 30 * SHARE // (200 * SHARE)
        self.assertTrue(e.round_due)
        self.assertEqual(e.round_fee, slice_ * (200 - 30) * SHARE // (200 * SHARE))
        self.assertEqual(rules.expected_payments([payment()], state(last_round_block=99))[(0, 0)].round_fee, 0)

    def test_the_performance_fee_is_taken_on_the_gain_above_the_entry_price(self) -> None:
        gain = state(p_out=2 * P_OUT, close_bps=0)
        e = rules.expected_payments([payment()], gain)[(0, 0)]
        self.assertEqual(e.perf_shares, 30 * SHARE * P_OUT * 1000 // (2 * P_OUT * 10_000))  # 5% of the shares
        self.assertEqual(e.assets, (30 * SHARE - e.perf_shares) * 2 * P_OUT // PRICE_SCALE)
        self.assertEqual(rules.expected_payments([payment()], replace(gain, exempt=frozenset({OWNER})))[(0, 0)].perf_shares, 0)

    def test_the_cash_left_after_one_payment_decides_the_next_one_part(self) -> None:
        two = {0: record(0, 10 * SHARE), 1: record(1, 30 * SHARE)}
        paid = [payment(0, 10 * SHARE, index=0), payment(1, 20 * SHARE, done=False, index=1)]
        got = rules.expected_payments(paid, state(records=two, close_bps=0, cash=usd(30)))
        self.assertTrue(got[(0, 0)].done)
        self.assertEqual(got[(1, 1)].shares, 20 * SHARE)  # the 20 USDC left buys 20 shares at 1 USDC
        self.assertFalse(got[(1, 1)].done)
        self.assertEqual(got[(1, 1)].supply, 190 * SHARE)
        self.assertEqual(got[(1, 1)].locked, 20 * SHARE)

    def test_a_request_of_the_paying_call_locks_its_shares_before_the_payment(self) -> None:
        before = state(locked=0, records={0: record(0, 30 * SHARE, paid=0)})
        after = {0: record(0, 30 * SHARE, paid=12 * SHARE)}
        paid = [payment(0, 12 * SHARE, done=False)]
        moved = rules.with_requests_of_the_call(before, paid, [(0, 30 * SHARE)], after)
        self.assertEqual(moved.locked, 30 * SHARE)
        self.assertEqual(moved.records[0].paid_shares, 0)  # as the call found it: nothing paid yet

    def test_read_now_the_payments_are_put_back(self) -> None:
        paid = [Payment(0, OWNER, 30 * SHARE, usd(29.9), usd(0.1), 0, True, 110, "0xtx", 0)]
        undone = rules.with_payments_undone(state(locked=0, supply=170 * SHARE, cash=0), paid)
        self.assertEqual((undone.locked, undone.supply, undone.cash), (30 * SHARE, 200 * SHARE, usd(30)))
        e = rules.expected_payments(paid, replace(undone, exact=False, records={0: record(0, 30 * SHARE, paid=30 * SHARE)}))[(0, 0)]
        self.assertTrue(e.done)
        self.assertEqual(e.shares, 30 * SHARE)

    def test_conservation_is_the_assets_to_owners_and_the_fees_to_the_fee_router(self) -> None:
        paid = [Payment(0, OWNER, SHARE, 990, 10, 0, True, 1, "0x", 0)]
        self.assertTrue(rules.fees_conserved({OWNER: 990, ROUTER: 10}, paid, ROUTER))
        self.assertFalse(rules.fees_conserved({OWNER: 1000}, paid, ROUTER))


class Tolerances(unittest.TestCase):
    def test_exact_readings_allow_nothing(self) -> None:
        self.assertEqual(rules.payment_room(usd(30), exact=True), 0)
        self.assertEqual(rules.shares_room(30 * SHARE, exact=True), 0)

    def test_readings_of_now_allow_half_a_percent_and_ten_units(self) -> None:
        self.assertEqual(rules.payment_room(usd(30), exact=False), usd(30) // 200 + 10)
        self.assertEqual(rules.shares_room(30 * SHARE, exact=False), 30 * SHARE // 200 + 1)

    def test_the_round_fraction_allows_rounding_or_three_percent(self) -> None:
        want = FRACTION_ONE // 10
        self.assertEqual(rules.fraction_room(want, exact=True), max(want // 1000, 10**12))
        self.assertEqual(rules.fraction_room(want, exact=False), want * 3 // 100 + 10**12)

    def test_the_price_drift_is_the_larger_of_the_two_moves(self) -> None:
        before = Quote(10**18, 10**18)
        self.assertAlmostEqual(rules.price_drift(before, Quote(10**18 + 4 * 10**14, 10**18 - 10**14)), 4e-4)
        self.assertLess(rules.price_drift(before, Quote(10**18 + 4 * 10**14, 10**18)), rules.PRICE_DRIFT_TOLERANCE)
        self.assertGreater(rules.price_drift(before, Quote(10**18, 10**18 + 6 * 10**14)), rules.PRICE_DRIFT_TOLERANCE)

    def test_the_trading_fee(self) -> None:
        self.assertEqual(rules.expected_trading_fee(usd(50), usd(40), 1, 60 * SHARE, 100 * SHARE), usd(40) * 60 // (10_000 * 100))
        self.assertEqual(rules.trading_fee_room(1000, cap_binds=False), 0)
        self.assertEqual(rules.referral_part(1000, 2500, leader_locked=False, referrer_active=True), 250)
        self.assertEqual(rules.referral_part(1000, 2500, leader_locked=True, referrer_active=True), 0)


HYPE_PERP = Market("HYPE", MarketKind.PERP, 159, 2)
TOKEN = Market("UTKN/USDC", MarketKind.SPOT, 10_200, 1, 5, 2, token=300, wei_decimals=6)


class ClosingRound(unittest.TestCase):
    def test_the_fraction_is_the_buffered_need_beyond_the_free_cash_over_what_is_locked(self) -> None:
        before = rules.QueueBefore(locked_shares=0, supply=200 * SHARE, cash=usd(5), core_value=usd(200), core_free=usd(10))
        sizing = rules.round_sizing(before, 30 * SHARE, P_OUT, [], 0)
        self.assertEqual(sizing.need, usd(30))
        self.assertEqual(sizing.shortfall, usd(15) * 10_050 // 10_000)
        self.assertEqual(sizing.fraction, sizing.shortfall * FRACTION_ONE // usd(190))

    def test_a_slice_under_the_minimum_is_grown_while_the_need_is_open_and_dropped_after(self) -> None:
        perp = rules.WalkItem(HYPE_PERP, 1000, 60 * 10**8, leverage=10)  # 10 HYPE at 60 USD
        token = rules.WalkItem(TOKEN, 2_000 * 10**6, 10**7)  # 2000 tokens at 0.1 USD
        orders, left = rules.round_orders([perp, token], FRACTION_ONE // 100, usd(5))
        self.assertEqual([o.how for o in orders], ["grown", "grown"])
        self.assertEqual(orders[0].lots, 17)  # 10 USD of HYPE at 60, rounded up
        self.assertEqual(orders[0].freed, orders[0].notional // 10)
        self.assertEqual(left, 0)
        orders, _ = rules.round_orders([perp, token], FRACTION_ONE // 100, usd(1))
        self.assertEqual([o.how for o in orders], ["grown", "dropped"])

    def test_a_slice_over_the_minimum_is_the_fraction(self) -> None:
        orders, _ = rules.round_orders([rules.WalkItem(HYPE_PERP, 10_000, 60 * 10**8)], FRACTION_ONE // 2, usd(100))
        self.assertEqual((orders[0].how, orders[0].lots), ("slice", 5_000))


def money(x: float) -> int:
    return round(x * USDC)


def payments_of(p: PayoutRecord) -> list[Payment]:
    return [
        Payment(p.id, OWNER, round(q.shares * SHARE), money(q.assets), money(q.fee), money(q.round_fee), q.done, q.block, "0x", i)
        for i, q in enumerate(p.payments)
    ]


class TheDecemberRun(unittest.TestCase):
    """The step rules against what the 31 Dec 2026 run recorded (22 of 22 steps passed)."""

    record: ClassVar[RunRecord]
    b: ClassVar[dict[str, PayoutRecord]]

    @classmethod
    def setUpClass(cls) -> None:
        cls.record = RunRecord.load(RUN_RECORD)
        cls.b = cls.record.vaults["B"].payouts

    def test_the_first_withdrawal_paid_the_round_fee_on_every_part_after_its_round(self) -> None:
        p = self.b["withdrawClose"]
        self.assertGreaterEqual(len(p.payments), 2)
        self.assertTrue(rules.round_fee_after_round_only(payments_of(p), p.request_block, []))
        self.assertTrue(rules.in_order_from(payments_of(p), p.request_block))

    def test_the_two_leavers_were_paid_first_in_first_out(self) -> None:
        # The record keeps blocks, not log indices: D1's last payment and D2's first share a block, D1's logged first.
        d1, d2 = payments_of(self.b["twoLeavers.D1"]), payments_of(self.b["twoLeavers.D2"])
        self.assertEqual(d1[-1].block, d2[0].block)
        d1[-1], d2[0] = replace(d1[-1], index=3), replace(d2[0], index=4)
        self.assertTrue(rules.first_in_first_out(d1, d2))
        self.assertFalse(rules.first_in_first_out(d2, d1))

    def test_the_free_cash_withdrawal_was_one_payment_with_the_close_fee_only(self) -> None:
        p = self.b["freeCash"]
        self.assertEqual((p.calls, len(p.payments)), (0, 1))
        self.assertGreater(p.payments[0].fee, 0)
        self.assertEqual(p.payments[0].round_fee, 0)
        self.assertTrue(rules.paid_whole_with_units_late(payments_of(p)))

    def test_the_full_exit_was_paid_within_three_percent_of_its_estimate(self) -> None:
        p = self.b["fullExit"]
        self.assertTrue(rules.full_exit_paid(money(p.received), money(p.estimate)))
        self.assertFalse(rules.full_exit_paid(money(p.estimate) * 96 // 100, money(p.estimate)))

    def test_every_payout_is_its_payments(self) -> None:
        for name, p in self.b.items():
            with self.subTest(name):
                self.assertAlmostEqual(sum(q.assets for q in p.payments), p.received, places=5)
                self.assertTrue(p.payments[-1].done)

    def test_both_stopped_vaults_paid_every_holder_alike(self) -> None:
        required = frozenset({"W1", "D2", "R", "FeeRouter"})
        for part in ("A", "B"):
            v = self.record.vaults[part]
            assert v.paid_per_share is not None and v.shares_at_stop is not None
            per_share = {w: money(x) for w, x in v.paid_per_share.items()}
            shares = {w: round(v.shares_at_stop[w] * SHARE) for w in per_share}
            with self.subTest(part):
                self.assertTrue(rules.paid_alike(per_share, shares, 1000, required))
                cheated = {**per_share, "R": per_share["W1"] + 10_000}
                self.assertFalse(rules.paid_alike(cheated, shares, 1000, required))

    def test_a_second_payment_of_a_few_units_is_the_floor_steps_allowance(self) -> None:
        first = Payment(1, OWNER, 16 * SHARE, usd(15.999999), 0, 0, False, 10, "0x", 0)
        last = Payment(1, OWNER, 10**12, 1, 0, 0, True, 12, "0x", 0)
        self.assertTrue(rules.paid_whole_with_units_late([first, last]))
        self.assertFalse(rules.paid_whole_with_units_late([first, replace(last, assets=11)]))


if __name__ == "__main__":
    unittest.main()
