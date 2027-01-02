"""The run record (`runs/<file>.json`, never committed: it holds wallet addresses): the steps with their checks and
transactions, the vaults, each market's round trip, the money before and after. Read and written here only, as typed
values; the JSON keeps the shape of the 31 Dec 2026 record."""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass, field
from enum import StrEnum
from pathlib import Path

from . import parse


class Step(StrEnum):
    """The scenario's steps, in order; the values are the keys of the run record."""

    FUND = "fund"
    REFERRAL = "referral"
    CREATE_A = "createA"
    DEPOSITS_A = "depositsA"
    FLOOR = "floor"
    PRICES = "prices"
    MARKETS_A = "marketsA"
    GTC = "gtc"
    DUST = "dust"
    STOP_A = "stopA"
    CREATE_B = "createB"
    DEPOSITS_B = "depositsB"
    POSITION = "position"
    WITHDRAW_CLOSE = "withdrawClose"
    TWO_LEAVERS = "twoLeavers"
    ROUND_SIZE = "roundSize"
    LEADER_REDUCE = "leaderReduce"
    FREE_CASH = "freeCash"
    FULL_EXIT = "fullExit"
    MARKETS_B = "marketsB"
    STOP_B = "stopB"
    CLOSEOUT = "closeout"


class StepStatus(StrEnum):
    RUNNING = "running"
    PASSED = "passed"
    FAILED = "failed"


class CheckResult(StrEnum):
    PASS = "OK"
    FAIL = "FAIL"
    NOTE = "NOTE"

    @property
    def as_json(self) -> bool | None:
        match self:
            case CheckResult.PASS:
                return True
            case CheckResult.FAIL:
                return False
            case CheckResult.NOTE:
                return None

    @classmethod
    def from_json(cls, ok: object) -> CheckResult:
        match ok:
            case True:
                return cls.PASS
            case False:
                return cls.FAIL
            case _:
                return cls.NOTE


def _opt(out: dict[str, object], key: str, value: object) -> None:
    if value is not None:
        out[key] = value


@dataclass(frozen=True)
class CheckRecord:
    what: str
    result: CheckResult
    got: str = ""

    @classmethod
    def parse(cls, value: object) -> CheckRecord:
        m = parse.obj(value, "check")
        return cls(parse.text(m, "what"), CheckResult.from_json(m.get("ok")), parse.text_or(m, "got", ""))

    def to_json(self) -> dict[str, object]:
        return {"what": self.what, "ok": self.result.as_json, "got": self.got}


@dataclass(frozen=True)
class TxRecord:
    who: str
    what: str
    tx: str
    block: int
    gas: int

    @classmethod
    def parse(cls, value: object) -> TxRecord:
        m = parse.obj(value, "tx")
        return cls(parse.text(m, "who"), parse.text(m, "what"), parse.text(m, "tx"), parse.integer(m, "block"), parse.integer(m, "gas"))

    def to_json(self) -> dict[str, object]:
        return {"who": self.who, "what": self.what, "tx": self.tx, "block": self.block, "gas": self.gas}


@dataclass
class StepRecord:
    status: StepStatus
    started_at: str
    checks: list[CheckRecord] = field(default_factory=list)
    txs: list[TxRecord] = field(default_factory=list)
    gas_hype: float = 0.0

    @property
    def failed(self) -> list[CheckRecord]:
        return [c for c in self.checks if c.result is CheckResult.FAIL]

    @classmethod
    def parse(cls, value: object) -> StepRecord:
        m = parse.obj(value, "step")
        return cls(
            StepStatus(parse.text(m, "status")),
            parse.text_or(m, "startedAt", ""),
            [CheckRecord.parse(c) for c in parse.items(m.get("checks", []))],
            [TxRecord.parse(t) for t in parse.items(m.get("txs", []))],
            parse.number_or(m, "gasHype", 0.0),
        )

    def to_json(self) -> dict[str, object]:
        return {
            "status": self.status.value,
            "startedAt": self.started_at,
            "checks": [c.to_json() for c in self.checks],
            "txs": [t.to_json() for t in self.txs],
            "gasHype": self.gas_hype,
        }


@dataclass(frozen=True)
class PaymentRecord:
    block: int
    shares: float
    assets: float
    fee: float
    round_fee: float
    done: bool

    @classmethod
    def parse(cls, value: object) -> PaymentRecord:
        m = parse.obj(value, "payment")
        return cls(
            parse.integer(m, "block"),
            parse.number(m, "shares"),
            parse.number(m, "assets"),
            parse.number(m, "fee"),
            parse.number(m, "roundFee"),
            parse.flag(m, "done"),
        )

    def to_json(self) -> dict[str, object]:
        return {
            "block": self.block,
            "shares": self.shares,
            "assets": self.assets,
            "fee": self.fee,
            "roundFee": self.round_fee,
            "done": self.done,
        }


@dataclass(frozen=True)
class RoundRecord:
    block: int
    fraction: float
    closed_notional: float
    done: bool

    @classmethod
    def parse(cls, value: object) -> RoundRecord:
        m = parse.obj(value, "round")
        return cls(parse.integer(m, "block"), parse.number(m, "fraction"), parse.number(m, "closedNotional"), parse.flag(m, "done"))

    def to_json(self) -> dict[str, object]:
        return {"block": self.block, "fraction": self.fraction, "closedNotional": self.closed_notional, "done": self.done}


@dataclass(frozen=True)
class PayoutRecord:
    """A withdrawal as the record keeps it, in human units (shares, USDC)."""

    id: int
    shares: float
    estimate: float
    received: float
    fees: float
    round_fees: float
    request_block: int
    calls: int
    payments: tuple[PaymentRecord, ...]
    rounds: tuple[RoundRecord, ...]

    @classmethod
    def parse(cls, value: object) -> PayoutRecord:
        m = parse.obj(value, "payout")
        return cls(
            parse.integer(m, "id"),
            parse.number(m, "shares"),
            parse.number(m, "estimate"),
            parse.number(m, "received"),
            parse.number(m, "fees"),
            parse.number(m, "roundFees"),
            parse.integer(m, "requestBlock"),
            parse.integer(m, "calls"),
            tuple(PaymentRecord.parse(p) for p in parse.items(m.get("payments", []))),
            tuple(RoundRecord.parse(r) for r in parse.items(m.get("rounds", []))),
        )

    def to_json(self) -> dict[str, object]:
        return {
            "id": self.id,
            "shares": self.shares,
            "estimate": self.estimate,
            "received": self.received,
            "fees": self.fees,
            "roundFees": self.round_fees,
            "requestBlock": self.request_block,
            "calls": self.calls,
            "payments": [p.to_json() for p in self.payments],
            "rounds": [r.to_json() for r in self.rounds],
        }


_VAULT_KEYS = {
    "name",
    "address",
    "markets",
    "tx",
    "gas",
    "depositBlockD2",
    "lockToken",
    "stopTx",
    "dustLeftUsd",
    "sharesAtStop",
    "paidPerShare",
    "listGas",
    "startTx",
    "stopReason",
}


@dataclass
class VaultRecord:
    """A vault the run created; `payouts` are the withdrawals a step wrote down, by name (`withdrawClose`, …)."""

    name: str
    address: str
    markets: list[str]
    tx: str = ""
    gas: int = 0
    deposit_block_d2: int | None = None
    lock_token: str | None = None
    stop_tx: str | None = None
    dust_left_usd: float | None = None
    shares_at_stop: dict[str, float] | None = None
    paid_per_share: dict[str, float] | None = None
    payouts: dict[str, PayoutRecord] = field(default_factory=dict)
    list_gas: list[int] = field(default_factory=list)  # each `listMarkets` call of the draft
    start_tx: str | None = None
    stop_reason: int | None = None  # `EmergencyTriggered.reason`: 1 the leader

    @classmethod
    def parse(cls, value: object) -> VaultRecord:
        m = parse.obj(value, "vault")
        shares_at_stop = parse.number_map(m["sharesAtStop"]) if "sharesAtStop" in m else None
        paid_per_share = parse.number_map(m["paidPerShare"]) if "paidPerShare" in m else None
        return cls(
            parse.text(m, "name"),
            parse.text(m, "address"),
            [str(x) for x in parse.items(m.get("markets"), "markets")],
            parse.text_or(m, "tx", ""),
            parse.integer_or(m, "gas", 0),
            parse.optional_integer(m, "depositBlockD2"),
            parse.optional_text(m, "lockToken"),
            parse.optional_text(m, "stopTx"),
            parse.optional_number(m, "dustLeftUsd"),
            shares_at_stop,
            paid_per_share,
            {k: PayoutRecord.parse(v) for k, v in m.items() if k not in _VAULT_KEYS},
            [parse.integer({"listGas": x}, "listGas") for x in parse.items(m.get("listGas", []), "listGas")],
            parse.optional_text(m, "startTx"),
            parse.optional_integer(m, "stopReason"),
        )

    def to_json(self) -> dict[str, object]:
        out: dict[str, object] = {"name": self.name, "address": self.address, "markets": self.markets, "tx": self.tx, "gas": self.gas}
        _opt(out, "depositBlockD2", self.deposit_block_d2)
        _opt(out, "lockToken", self.lock_token)
        out.update({k: p.to_json() for k, p in self.payouts.items()})
        _opt(out, "stopTx", self.stop_tx)
        _opt(out, "dustLeftUsd", self.dust_left_usd)
        _opt(out, "sharesAtStop", self.shares_at_stop)
        _opt(out, "paidPerShare", self.paid_per_share)
        if self.list_gas:
            out["listGas"] = self.list_gas
        _opt(out, "startTx", self.start_tx)
        _opt(out, "stopReason", self.stop_reason)
        return out


@dataclass(frozen=True)
class OrderRecord:
    market: str
    side: str
    lots: int
    px: float
    notional: float
    tif: str
    reduce_only: bool
    fee: float
    shares_to_fee_router: float
    shares_to_referrer: float
    tx: str
    block: int
    joined_usd: float

    @classmethod
    def parse(cls, value: object) -> OrderRecord:
        m = parse.obj(value, "order")
        return cls(
            parse.text(m, "market"),
            parse.text(m, "side"),
            parse.integer(m, "lots"),
            parse.number(m, "px"),
            parse.number(m, "notional"),
            parse.text(m, "tif"),
            parse.flag(m, "reduceOnly"),
            parse.number(m, "fee"),
            parse.number(m, "sharesToFeeRouter"),
            parse.number(m, "sharesToReferrer"),
            parse.text(m, "tx"),
            parse.integer(m, "block"),
            parse.number_or(m, "joinedUsd", 0.0),
        )

    def to_json(self) -> dict[str, object]:
        return {
            "market": self.market,
            "side": self.side,
            "lots": self.lots,
            "px": self.px,
            "notional": self.notional,
            "tif": self.tif,
            "reduceOnly": self.reduce_only,
            "fee": self.fee,
            "sharesToFeeRouter": self.shares_to_fee_router,
            "sharesToReferrer": self.shares_to_referrer,
            "tx": self.tx,
            "block": self.block,
            "joinedUsd": self.joined_usd,
        }


@dataclass(frozen=True)
class FillRecord:
    px: float
    sz: float
    side: str
    fee: float

    @classmethod
    def parse(cls, value: object) -> FillRecord:
        m = parse.obj(value, "fill")
        return cls(parse.number(m, "px"), parse.number(m, "sz"), parse.text(m, "side"), parse.number(m, "fee"))

    def to_json(self) -> dict[str, object]:
        return {"px": self.px, "sz": self.sz, "side": self.side, "fee": self.fee}


@dataclass
class MarketRecord:
    """One market's round trip: whether it filled and was sold or closed, its cost, fills and orders."""

    market: str
    kind: str
    filled: bool = False
    closed: bool = False
    nav_change: float | None = None
    fills: list[FillRecord] = field(default_factory=list)
    orders: list[OrderRecord] = field(default_factory=list)
    nav_after_buy: float | None = None
    bought: float | None = None
    dust_left: float | None = None
    slippage_bps: list[float] | None = None
    skipped: bool = False

    @classmethod
    def parse(cls, value: object) -> MarketRecord:
        m = parse.obj(value, "market")
        slippage = [float(x) for x in parse.items(m["slippageBps"]) if isinstance(x, (int, float))] if "slippageBps" in m else None
        return cls(
            parse.text(m, "market"),
            parse.text(m, "kind"),
            parse.flag(m, "filled"),
            parse.flag(m, "closed"),
            parse.optional_number(m, "navChange"),
            [FillRecord.parse(f) for f in parse.items(m.get("fills", []))],
            [OrderRecord.parse(o) for o in parse.items(m.get("orders", []))],
            parse.optional_number(m, "navAfterBuy"),
            parse.optional_number(m, "bought"),
            parse.optional_number(m, "dustLeft"),
            slippage,
            parse.flag(m, "skipped"),
        )

    def to_json(self) -> dict[str, object]:
        out: dict[str, object] = {
            "market": self.market,
            "kind": self.kind,
            "filled": self.filled,
            "closed": self.closed,
            "navChange": self.nav_change,
            "fills": [f.to_json() for f in self.fills],
            "orders": [o.to_json() for o in self.orders],
        }
        _opt(out, "navAfterBuy", self.nav_after_buy)
        _opt(out, "bought", self.bought)
        _opt(out, "dustLeft", self.dust_left)
        _opt(out, "slippageBps", self.slippage_bps)
        if self.skipped:
            out["skipped"] = True
        return out


@dataclass(frozen=True)
class BudgetRow:
    what: str
    how: str
    usd: float


@dataclass(frozen=True)
class BudgetRecord:
    need_usdc: float
    need_hype: float
    hype_usd: float
    spent: tuple[BudgetRow, ...]

    @classmethod
    def parse(cls, value: object) -> BudgetRecord:
        m = parse.obj(value, "budget")
        rows = tuple(
            BudgetRow(parse.text(r, "what"), parse.text(r, "how"), parse.number(r, "usd"))
            for r in (parse.obj(x) for x in parse.items(m.get("spent", [])))
        )
        return cls(parse.number(m, "needUsdc"), parse.number(m, "needHype"), parse.number(m, "hypeUsd"), rows)

    def to_json(self) -> dict[str, object]:
        return {
            "needUsdc": self.need_usdc,
            "needHype": self.need_hype,
            "hypeUsd": self.hype_usd,
            "spent": [{"what": r.what, "how": r.how, "usd": r.usd} for r in self.spent],
        }


@dataclass(frozen=True)
class Holdings:
    """W1's USDC (6 decimals) and HYPE (wei) on HyperEVM at the start or the end."""

    usdc: int
    hype: int

    @classmethod
    def parse(cls, value: object) -> Holdings:
        m = parse.obj(value, "balances")
        return cls(parse.integer(m, "usdc"), parse.integer(m, "hype"))

    def to_json(self) -> dict[str, object]:
        return {"usdc": self.usdc, "hype": self.hype}


@dataclass
class RunMeta:
    leader_keystore: str | None = None
    factory: str | None = None
    started_at: str | None = None
    saved_at: str | None = None
    budget: BudgetRecord | None = None
    start: Holdings | None = None
    end: Holdings | None = None
    code: str | None = None
    code_key: str | None = None
    cloid: int | None = None

    @classmethod
    def parse(cls, m: Mapping[str, object]) -> RunMeta:
        return cls(
            parse.optional_text(m, "leaderKeystore"),
            parse.optional_text(m, "factory"),
            parse.optional_text(m, "startedAt"),
            parse.optional_text(m, "savedAt"),
            BudgetRecord.parse(m["budget"]) if "budget" in m else None,
            Holdings.parse(m["start"]) if "start" in m else None,
            Holdings.parse(m["end"]) if "end" in m else None,
            parse.optional_text(m, "code"),
            parse.optional_text(m, "codeKey"),
            parse.optional_integer(m, "cloid"),
        )

    def to_json(self) -> dict[str, object]:
        out: dict[str, object] = {}
        _opt(out, "leaderKeystore", self.leader_keystore)
        _opt(out, "factory", self.factory)
        _opt(out, "startedAt", self.started_at)
        _opt(out, "budget", self.budget.to_json() if self.budget else None)
        _opt(out, "savedAt", self.saved_at)
        _opt(out, "start", self.start.to_json() if self.start else None)
        _opt(out, "code", self.code)
        _opt(out, "codeKey", self.code_key)
        _opt(out, "cloid", self.cloid)
        _opt(out, "end", self.end.to_json() if self.end else None)
        return out


@dataclass
class RunRecord:
    steps: dict[Step, StepRecord] = field(default_factory=dict)
    vaults: dict[str, VaultRecord] = field(default_factory=dict)
    markets: dict[str, MarketRecord] = field(default_factory=dict)
    txs: list[TxRecord] = field(default_factory=list)
    wallets: dict[str, str] = field(default_factory=dict)
    meta: RunMeta = field(default_factory=RunMeta)

    @classmethod
    def parse(cls, value: object) -> RunRecord:
        m = parse.obj(value, "run record")
        return cls(
            {Step(k): StepRecord.parse(v) for k, v in parse.obj(m.get("steps", {})).items()},
            {k: VaultRecord.parse(v) for k, v in parse.obj(m.get("vaults", {})).items()},
            {k: MarketRecord.parse(v) for k, v in parse.obj(m.get("markets", {})).items()},
            [TxRecord.parse(t) for t in parse.items(m.get("txs", []))],
            parse.text_map(m.get("wallets", {})),
            RunMeta.parse(m),
        )

    def to_json(self) -> dict[str, object]:
        return {
            "steps": {k.value: v.to_json() for k, v in self.steps.items()},
            "vaults": {k: v.to_json() for k, v in self.vaults.items()},
            "markets": {k: v.to_json() for k, v in self.markets.items()},
            "txs": [t.to_json() for t in self.txs],
            "wallets": self.wallets,
            **self.meta.to_json(),
        }

    @classmethod
    def load(cls, path: Path) -> RunRecord:
        if not path.exists():
            return cls()
        with open(path) as f:
            return cls.parse(json.load(f))

    def save(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, "w") as f:
            json.dump(self.to_json(), f, indent=1)

    def market_done(self, name: str) -> bool:
        m = self.markets.get(name)
        return m is not None and m.closed
