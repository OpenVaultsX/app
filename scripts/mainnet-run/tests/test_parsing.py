"""Sample answers of the RPC and the info API, the market snapshot and the run record, parsed at the edge."""

from __future__ import annotations

import unittest
from collections.abc import Mapping

from openvaults import hypercore, parse
from openvaults.markets import MarketSnapshot, tick
from openvaults.model import MarketKind
from openvaults.record import CheckResult, RunRecord, Step, StepStatus
from openvaults.rpc import ChainError, Receipt, RpcClient
from openvaults.settings import Deployments
from tests import MARKETS, RUN_RECORD, load_json

RECEIPT = {
    "blockNumber": "0x10",
    "gasUsed": "0x5208",
    "status": "0x1",
    "logs": [
        {
            "address": "0xAbC0000000000000000000000000000000000001",
            "topics": ["0x01", "0x02"],
            "data": "0x" + "00" * 31 + "07",
            "logIndex": "0x3",
        }
    ],
}


class Transport:
    """Answers a JSON-RPC call from a list, one answer per request; records the waits."""

    def __init__(self, *answers: object) -> None:
        self.answers, self.asked, self.waits = list(answers), 0, list[float]()

    def __call__(self, url: str, body: Mapping[str, object]) -> object:
        self.asked += 1
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    def sleep(self, seconds: float) -> None:
        self.waits.append(seconds)


def client(*answers: object) -> tuple[RpcClient, Transport]:
    t = Transport(*answers)
    return RpcClient("http://rpc", transport=t, sleep=t.sleep), t


class Rpc(unittest.TestCase):
    def test_a_receipt_and_its_logs(self) -> None:
        r = Receipt.parse("0xhash", RECEIPT)
        self.assertEqual((r.block, r.gas_used, r.success), (16, 21000, True))
        self.assertEqual((r.logs[0].index, r.logs[0].words), (3, [7]))
        self.assertTrue(r.logs[0].is_from("0xabc0000000000000000000000000000000000001"))

    def test_rate_limited_answers_are_asked_again_after_5_10_20_40_60_seconds(self) -> None:
        limited = {"error": {"code": -32005, "message": "rate limited"}}
        rpc, t = client(limited, limited, {"error": {"code": -1, "message": "invalid block height: 9"}}, {"result": "0x2a"})
        self.assertEqual(rpc.block_number(), 42)
        self.assertEqual(t.waits, [5, 10, 20])

    def test_after_the_last_wait_the_error_is_raised(self) -> None:
        limited = {"error": {"code": -32005, "message": "rate limited"}}
        rpc, t = client(*[limited] * 6)
        with self.assertRaises(ChainError):
            rpc.block_number()
        self.assertEqual(t.waits, [5, 10, 20, 40, 60])

    def test_a_contract_error_is_not_asked_again(self) -> None:
        rpc, t = client({"error": {"code": 3, "message": "execution reverted", "data": "0x12345678"}})
        with self.assertRaises(ChainError):
            rpc.eth_call({"to": "0x1", "data": "0x"})
        self.assertEqual(t.asked, 1)

    def test_a_dropped_connection_is_tried_again(self) -> None:
        rpc, t = client(OSError("reset"), {"result": "0x3e7"})
        self.assertEqual(rpc.chain_id(), 999)
        self.assertEqual(t.waits, [1])

    def test_an_rpc_that_serves_the_latest_state_only_refuses_past_blocks(self) -> None:
        rpc, _ = client({"result": "0x6080"})  # code at the block before the deploy: the RPC ignored the block
        self.assertFalse(rpc.probe_past_blocks("0xfactory", 100))
        with self.assertRaises(ChainError):
            rpc.eth_call({"to": "0x1", "data": "0x"}, "0x10")

    def test_an_rpc_that_serves_past_blocks(self) -> None:
        rpc, _ = client({"result": "0x"}, {"result": "0x" + "00" * 32})
        self.assertTrue(rpc.probe_past_blocks("0xfactory", 100))
        self.assertEqual(rpc.eth_call({"to": "0x1", "data": "0x"}, "0x10"), "0x" + "00" * 32)


class InfoApi(unittest.TestCase):
    def test_open_orders(self) -> None:
        orders = [hypercore.OpenOrder.parse(o) for o in [{"coin": "@107", "oid": 91, "side": "B", "limitPx": "60.1", "sz": "0.2"}]]
        self.assertEqual(orders, [hypercore.OpenOrder("@107", 91)])

    def test_user_fills_with_numbers_as_strings(self) -> None:
        f = hypercore.UserFill.parse({"coin": "BTC", "side": "A", "px": "49150.5", "sz": "0.00025", "fee": "0.004"})
        self.assertEqual((f.side, f.price, f.size, f.fee), (hypercore.FillSide.ASK, 49150.5, 0.00025, 0.004))
        with self.assertRaises(ValueError):
            hypercore.UserFill.parse({"coin": "BTC", "side": "X", "px": "1", "sz": "1"})

    def test_spot_meta(self) -> None:
        meta = hypercore.SpotMeta.parse(
            {
                "tokens": [
                    {"name": "USDC", "index": 0, "szDecimals": 8, "weiDecimals": 8},
                    {"name": "HYPE", "index": 150, "szDecimals": 2, "weiDecimals": 8},
                ],
                "universe": [{"name": "@107", "index": 107, "tokens": [150, 0]}],
            }
        )
        self.assertEqual(meta.pairs[107].tokens, (150, 0))
        self.assertEqual(meta.tokens[150].sz_decimals, 2)

    def test_a_dex_universe_with_its_contexts(self) -> None:
        answer = [
            {
                "universe": [
                    {"name": "xyz:A", "szDecimals": 3, "maxLeverage": 10},
                    {"name": "xyz:B", "szDecimals": 2, "maxLeverage": 5, "isDelisted": True},
                ]
            },
            [{"dayNtlVlm": "1000.5", "markPx": "12.5", "oraclePx": "12.4"}, {"dayNtlVlm": "0", "markPx": "1", "oraclePx": "1"}],
        ]
        perps = hypercore.parse_meta_and_contexts(answer)
        self.assertEqual((perps[0].name, perps[0].day_volume_usd, perps[0].mark), ("xyz:A", 1000.5, 12.5))
        self.assertTrue(perps[1].delisted)

    def test_perp_dexes_skip_the_main_dex(self) -> None:
        self.assertEqual(hypercore.parse_dex_names([None, {"name": "xyz"}, {"name": "flx"}]), {1: "xyz", 2: "flx"})

    def test_a_wrong_shape_is_refused(self) -> None:
        with self.assertRaises(parse.ParseError):
            hypercore.OpenOrder.parse({"coin": "@107", "oid": "91"})
        with self.assertRaises(parse.ParseError):
            parse.items({"not": "a list"})


class Files(unittest.TestCase):
    def test_the_market_snapshot(self) -> None:
        snapshot = MarketSnapshot.load(MARKETS)
        markets = snapshot.markets()
        self.assertEqual(snapshot.to_json(), load_json(MARKETS))
        self.assertEqual(markets["HYPE/USDC"].asset, 10_107)
        self.assertEqual(markets["HYPE/USDC"].coin, "@107")
        self.assertEqual(markets["HYPE/USDC"].lot_wei, 10**6)
        hip3 = [m for m in markets.values() if m.kind is MarketKind.HIP3]
        self.assertTrue(all(m.perp_index == m.asset - 100_000 for m in hip3))

    def test_the_run_record_keeps_its_shape(self) -> None:
        raw = load_json(RUN_RECORD)
        record = RunRecord.parse(raw)
        self.assertEqual(record.to_json(), raw)
        self.assertEqual(list(record.steps), list(Step))
        self.assertTrue(all(s.status is StepStatus.PASSED for s in record.steps.values()))
        self.assertEqual(record.steps[Step.REFERRAL].checks[0].result, CheckResult.PASS)

    def test_the_deployments_file(self) -> None:
        d = Deployments.parse(
            {
                "chainId": 999,
                "factory": "0xf",
                "implementation": "0xi",
                "feeRouter": "0xr",
                "referralRouter": "0xq",
                "profileRegistry": "0xp",
            }
        )
        self.assertEqual((d.account_factory, d.start_block), ("", 0))

    def test_prices_are_ticked_to_five_significant_figures(self) -> None:
        self.assertEqual(tick(4_915_050_000_000, 1), 4_915_000_000_000)  # 49150.5 with one decimal allowed: 49150
        self.assertEqual(tick(6_980_950_123, 6, up=True), 6_981_000_000)  # 69.8095... up to 69.810


if __name__ == "__main__":
    unittest.main()
