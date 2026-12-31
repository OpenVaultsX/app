"""The run's frame for run_v3.py: the settings (mainnet or local.py), the participants, the record of steps and
checks (resumable), the budget, the status and the export. The scenario itself is in run_v3.py."""

from __future__ import annotations

import getpass
import json
import os
import re
import sys
import time
from dataclasses import asdict, dataclass, field
from enum import Enum
from typing import Callable, TypeVar

sys.path.insert(0, os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")))

from openvaults import (Account, Chain, ChainError, Core, Deployments, Market, MarketKind, Participant, Platform, Pricer, Receipt,  # noqa: E402
                        Vault, Wallet, load_markets, to_hype, to_usd)
from openvaults import abi  # noqa: E402
from openvaults.chain import MULTICALL3, USDC, ZERO_ADDRESS, word  # noqa: E402
from openvaults.core import MAINNET_INFO  # noqa: E402
from openvaults.units import HYPE, U  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
MARKETS_FILE = os.path.join(HERE, "markets_v3.json")
RUNS = os.path.join(HERE, "runs")
LOCAL_ENV = os.path.join(HERE, "local_v3.env")
LOG = os.path.join(HERE, "run_v3.log")
EXPORTS = os.path.normpath(os.path.join(HERE, "../../../docs/mainnet-runs"))
RUN_HOME = os.path.expanduser(os.environ.get("RUN_V3_HOME", "~/.openvaults-run-v3"))
MAX_GWEI = 2.0
T = TypeVar("T")


class Step(Enum):
    """The scenario's steps, in order; the names are the keys of the run record."""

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


class Result(Enum):
    PASS = "OK"
    FAIL = "FAIL"
    NOTE = "NOTE"


class Status(Enum):
    RUNNING = "running"
    PASSED = "passed"
    FAILED = "failed"


@dataclass(frozen=True)
class Check:
    what: str
    result: Result
    got: str = ""

    def to_json(self) -> dict:
        return {"what": self.what, "ok": {Result.PASS: True, Result.FAIL: False, Result.NOTE: None}[self.result], "got": self.got}


@dataclass(frozen=True)
class Tx:
    who: str
    what: str
    tx: str
    block: int
    gas: int


@dataclass
class StepResult:
    status: Status
    started_at: str
    checks: list[Check] = field(default_factory=list)
    txs: list[Tx] = field(default_factory=list)
    gas_hype: float = 0.0

    def to_json(self) -> dict:
        return {"status": self.status.value, "startedAt": self.started_at, "checks": [c.to_json() for c in self.checks],
                "txs": [asdict(t) for t in self.txs], "gasHype": self.gas_hype}

    @classmethod
    def from_json(cls, d: dict) -> "StepResult":
        checks = [Check(c["what"], {True: Result.PASS, False: Result.FAIL, None: Result.NOTE}[c["ok"]], c.get("got", "")) for c in d.get("checks", [])]
        return cls(Status(d["status"]), d.get("startedAt", ""), checks, [Tx(**t) for t in d.get("txs", [])], d.get("gasHype", 0.0))


@dataclass
class VaultRecord:
    name: str
    address: str
    markets: list[str]
    tx: str = ""
    gas: int = 0
    extra: dict = field(default_factory=dict)

    def to_json(self) -> dict:
        return {"name": self.name, "address": self.address, "markets": self.markets, "tx": self.tx, "gas": self.gas, **self.extra}

    @classmethod
    def from_json(cls, d: dict) -> "VaultRecord":
        d = dict(d)
        return cls(d.pop("name"), d.pop("address"), d.pop("markets"), d.pop("tx", ""), d.pop("gas", 0), d)


@dataclass
class RunRecord:
    """Everything a run writes down (runs/<file>.json): the vaults, each step's checks and transactions, each market's
    round trip, the referral code, the budget and the money before and after."""

    steps: dict[str, StepResult] = field(default_factory=dict)
    vaults: dict[str, VaultRecord] = field(default_factory=dict)
    markets: dict[str, dict] = field(default_factory=dict)
    txs: list[Tx] = field(default_factory=list)
    wallets: dict[str, str] = field(default_factory=dict)
    meta: dict = field(default_factory=dict)  # code, codeKey, budget, start, end, startedAt, leaderKeystore, factory, cloid

    def to_json(self) -> dict:
        return {"steps": {k: v.to_json() for k, v in self.steps.items()}, "vaults": {k: v.to_json() for k, v in self.vaults.items()},
                "markets": self.markets, "txs": [asdict(t) for t in self.txs], "wallets": self.wallets, **self.meta}

    @classmethod
    def from_json(cls, d: dict) -> "RunRecord":
        known = {"steps", "vaults", "markets", "txs", "wallets"}
        return cls({k: StepResult.from_json(v) for k, v in d.get("steps", {}).items()},
                   {k: VaultRecord.from_json(v) for k, v in d.get("vaults", {}).items()}, d.get("markets", {}),
                   [Tx(**t) for t in d.get("txs", [])], d.get("wallets", {}), {k: v for k, v in d.items() if k not in known})


def read_env(path: str) -> dict[str, str]:
    values: dict[str, str] = {}
    with open(path) as f:
        for line in f:
            if line[:1].isalpha():
                name, _, value = line.partition("=")
                values[name] = value.split("#")[0].strip()
    return values


class Vaults:
    """The run's test vaults, A and B: set once created, found again from the record on a later run."""

    def __init__(self, run: "Run") -> None:
        self._run = run

    def _get(self, part: str) -> Vault:
        v = self._run.record.vaults.get(part)
        if not v:
            raise ChainError(f"vault {part} does not exist yet")
        return self._run.platform.vault(v.address)

    @property
    def a(self) -> Vault:
        return self._get("A")

    @property
    def b(self) -> Vault:
        return self._get("B")

    def markets_of(self, part: str) -> list[Market]:
        return self._run.vault_markets(part)


class Run:
    """One run: its platform, participants, markets and record. `step` runs a block once and records it."""

    def __init__(self, args: list[str]) -> None:
        self.args = args
        self.local = "--local" in args
        self.skip = set(filter(None, (self.flag("--skip") or "").split(",")))
        os.makedirs(RUNS, exist_ok=True)
        if self.local:
            if not os.path.exists(LOCAL_ENV):
                sys.exit(f"{LOCAL_ENV} is missing: start local.py first")
            env = read_env(LOCAL_ENV)
            if not env["RPC"].startswith("http://127.0.0.1:"):
                sys.exit(f"--local, but RPC is {env['RPC']}")
            chain = Chain(env["RPC"], gas_cap=100_000_000)
            self.platform = Platform(chain, Core(chain, env["INFO"]), Deployments.load(env["DEPLOYMENT"]))
            self.file = os.path.join(RUNS, "local-v3.json")
            self._local_env = env
        else:
            chain = Chain(self.flag("--rpc") or "https://rpc.hyperliquid.xyz/evm")
            # The platform's addresses come from the deployments file, never from here: the committed one, or the one
            # --deployment / OPENVAULTS_DEPLOYMENT names while a new deploy is not committed yet.
            self.platform = Platform(chain, Core(chain, MAINNET_INFO), Deployments.load(self.flag("--deployment")))
            runs = sorted(f for f in os.listdir(RUNS) if f.startswith("v3-") and f.endswith(".json"))
            self.file = os.path.join(RUNS, self.flag("--run") or (runs[-1] if runs else f"v3-{time.strftime('%Y%m%d')}.json"))
        self.record = RunRecord.from_json(json.load(open(self.file))) if os.path.exists(self.file) else RunRecord()
        self.markets: dict[str, Market] = load_markets(MARKETS_FILE) if os.path.exists(MARKETS_FILE) else {}
        self.platform.markets = {m.asset: m for m in self.markets.values()}
        self.pricer = Pricer(self.platform.core)
        self.participants: dict[str, Participant] = {}
        self.vaults = Vaults(self)
        self._current: StepResult | None = None
        chain.on_send = self._on_send

    # ---- settings

    def flag(self, name: str) -> str | None:
        return self.args[self.args.index(name) + 1] if name in self.args and self.args.index(name) + 1 < len(self.args) else None

    def connect(self, need_leader: bool) -> None:
        """The participants: locally from local_v3.env; on mainnet the leader from the owner's keystore (asked for its
        password once) and the others from the keystores `setup` made."""
        if self.local:
            for who in ("W1", "D1", "D2", "R"):
                self.participants[who] = Participant(self.platform, Account.private_key(self._local_env[f"{who}_KEY"]), who)
            self.platform.roles = {**{p.name: p.address for p in self.participants.values()}, "FeeRouter": self.platform.deployments.fee_router}
            return
        if need_leader:
            name = self.flag("--leader") or os.environ.get("LEADER_KEYSTORE")
            if not name:
                sys.exit("name the leader keystore: --leader NAME (a file of ~/.foundry/keystores) or LEADER_KEYSTORE=NAME")
            password_file = self.flag("--password-file")
            if "/" in name:
                account = Account.keystore(os.path.expanduser(name), password_file or "")
            else:
                account = Account.named(name, password_file=password_file) if password_file else Account.named(name, getpass.getpass(f"password of keystore {name}: "))
            self.participants["W1"] = Participant(self.platform, account, "W1")
            self.say(f"W1 is {account.address} (keystore {name})")
        for who in ("D1", "D2", "R"):
            path = os.path.join(RUN_HOME, who.lower())
            if os.path.exists(path):
                self.participants[who] = Participant(self.platform, Account.keystore(path, os.path.join(RUN_HOME, "password")), who)
        self.platform.roles = {**{p.name: p.address for p in self.participants.values()}, "FeeRouter": self.platform.deployments.fee_router}

    def _participant(self, who: str) -> Participant:
        try:
            return self.participants[who]
        except KeyError:
            raise SystemExit("no wallets yet: python3 run_v3.py setup --leader NAME") from None

    @property
    def leader(self) -> Participant:
        return self._participant("W1")

    @property
    def d1(self) -> Participant:
        return self._participant("D1")

    @property
    def d2(self) -> Participant:
        return self._participant("D2")

    @property
    def referrer(self) -> Participant:
        return self._participant("R")

    @property
    def fee_router(self) -> Wallet:
        return Wallet(self.platform, self.platform.deployments.fee_router, "FeeRouter")

    def labels(self) -> dict[str, str]:
        """Addresses by role, the FeeRouter included (for `Vault.holders`)."""
        return self.platform.roles

    def platform_check(self) -> None:
        chain, d = self.platform.chain, self.platform.deployments
        if (chain_id := int(str(chain.rpc("eth_chainId")), 16)) != chain.chain_id:
            raise ChainError(f"RPC is chain {chain_id}, not {chain.chain_id}")
        # The local chain answers for the block before its interval mining starts for a moment after "ready".
        for _ in range(10):
            if chain.rpc("eth_getCode", d.factory, "latest") not in ("0x", ""):
                break
            time.sleep(1)
        else:
            raise ChainError(f"no factory at {d.factory}")
        if not self.platform.referrals.is_factory(d.factory):
            raise ChainError("the ReferralRouter does not allow this factory: createVault would revert NotAllowed")
        if not self.platform.profiles.is_factory(d.factory):
            raise ChainError("the VaultProfileRegistry does not allow this factory")
        if self.platform.factory.creation_paused():
            raise ChainError("vault creation is paused on the factory")
        # The platform must be the vault model this script is written for (paid at fulfilment, docs/SECURITY_REVIEW.md):
        # `tunables()` has six fields (the sixth the rounds' default band), the factory answers `closeBps(asset)`, the
        # implementation `lockedShares()`, `queueNeed()` and `openRound()`; an earlier platform's file would fail at the
        # first withdrawal.
        if len(chain.call(d.factory, abi.signature("VaultFactory", "tunables"))) != 6:
            raise ChainError(f"the factory at {d.factory} is not a pay-at-fulfilment platform (tunables has another shape): check the deployments file")
        if chain.refusal(ZERO_ADDRESS, d.factory, abi.signature("VaultFactory", "closeBps"), 0) != "":
            raise ChainError(f"the factory at {d.factory} has no closeBps(asset): check the deployments file")
        for view in ("lockedShares", "queueNeed", "openRound"):
            if chain.refusal(ZERO_ADDRESS, d.implementation, abi.signature("OpenVault", view)) != "":
                raise ChainError(f"the implementation at {d.implementation} has no {view}(): not a pay-at-fulfilment platform; check the deployments file")
        # The forge artifacts must be the platform's: `processWithdrawal(id, markets)` (review 14), `WithdrawalPaid` with
        # the two fees and `Withdrawn(id, user, shares, price)`; older artifacts would decode the events wrongly.
        if abi.signature("OpenVault", "processWithdrawal") != "processWithdrawal(uint256,uint32[])":
            raise ChainError("the forge artifacts in contracts/out are of an earlier platform (processWithdrawal without a market list): run `forge build` in contracts/")
        paid = [i["name"] for i in next(x for x in abi.load("OpenVault") if x["type"] == "event" and x["name"] == "WithdrawalPaid")["inputs"]]
        if paid != ["id", "user", "shares", "assets", "fee", "roundFee", "done"]:
            raise ChainError(f"the forge artifacts' WithdrawalPaid is {paid}, not the pay-at-fulfilment one: run `forge build` in contracts/ on this commit")
        if len(abi.outputs("OpenVault", "withdrawal")) != 1 or abi.outputs("OpenVault", "withdrawal")[0] != "(address,uint64,uint64,uint128,uint128,uint128)":
            raise ChainError(f"the forge artifacts' Withdrawal record is {abi.outputs('OpenVault', 'withdrawal')}: run `forge build` in contracts/ on this commit")
        refused = chain.refusal(ZERO_ADDRESS, d.implementation, abi.signature("OpenVault", "processWithdrawal"), 0, "[]")
        if "UnknownWithdrawal" not in refused:
            raise ChainError(f"the implementation at {d.implementation} does not answer processWithdrawal(id, markets) with UnknownWithdrawal ({refused[:60]}): "
                             "check the deployments file")

    # ---- the record

    def save(self) -> None:
        self.record.meta["savedAt"] = time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime())
        with open(self.file, "w") as f:
            json.dump(self.record.to_json(), f, indent=1)

    def say(self, *words: object) -> None:
        line = " ".join(str(w) for w in words)
        print(line, flush=True)
        with open(LOG, "a") as log:
            log.write(line + "\n")

    def _check(self, result: Result, what: str, got: object = "") -> None:
        self.say(f"  {result.value:4} {what}" + (f" ({got})" if got != "" else ""))
        if self._current is not None:
            self._current.checks.append(Check(what, result, str(got)))

    def expect(self, condition: bool, what: str, got: object = "") -> bool:
        """A check of the step: OK or FAIL in the log and the record."""
        self._check(Result.PASS if condition else Result.FAIL, what, got)
        return bool(condition)

    def note(self, what: str) -> None:
        self._check(Result.NOTE, what)

    def market_result(self, condition: bool, what: str, got: object = "") -> bool:
        """A market's own result: a miss is noted, not a failure of the step (the run goes on; the table shows it)."""
        if condition:
            self._check(Result.PASS, what, got)
        else:
            self._check(Result.NOTE, f"FAILED {what}", got)
        return bool(condition)

    def _on_send(self, receipt: Receipt, account: Account, what: str) -> None:
        who = next((p.name for p in self.participants.values() if p.address.lower() == account.address.lower()), account.address[:8])
        self.say(f"  {receipt.block}  {who} {what}: {receipt.tx}, gas {receipt.gas_used}")
        if self._current is not None:
            self._current.txs.append(Tx(who, what, receipt.tx, receipt.block, receipt.gas_used))
            self._current.gas_hype += receipt.gas_used * self.platform.chain.gas_price() / HYPE

    def vault_markets(self, part: str) -> list[Market]:
        return [self.markets[n] for n in self.record.vaults[part].markets]

    def first_spot(self, part: str, prefer: tuple[str, ...] = ("HYPE/USDC", "UBTC/USDC", "UETH/USDC", "USOL/USDC")) -> Market:
        spots = [m for m in self.vault_markets(part) if m.kind is MarketKind.SPOT]
        return next((m for m in spots if m.name in prefer), spots[0])

    def first_hip3(self, part: str) -> Market:
        return next(m for m in self.vault_markets(part) if m.kind is MarketKind.HIP3)

    def next_cloid(self) -> int:
        self.record.meta["cloid"] = self.record.meta.get("cloid", 100) + 1
        return int(self.record.meta["cloid"])

    # ---- steps

    def step(self, step: Step) -> Callable[[Callable[[], None]], None]:
        """Runs the decorated block once as `step`: a block that passed before is skipped (unless `step NAME` asked for
        it), one that failed stops the run until --retry, and what it checks and sends goes into the record."""
        wanted = self.wanted
        again = "step" in self.args

        def run(block: Callable[[], None]) -> None:
            if step not in wanted:
                return
            s = self.record.steps.get(step.value)
            if s and s.status is Status.PASSED and not again:
                return
            if s and s.status is Status.FAILED and "--retry" not in self.args:
                sys.exit(f"{step.value} failed before. Read run_v3.log; run again with --retry only then (its transactions may have gone through)")
            self._wait_for_gas(step)
            self._current = StepResult(Status.RUNNING, time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime()))
            self.record.steps[step.value] = self._current
            self.say(f"\n== {step.value}  {self._current.started_at}  {block.__doc__ or ''}")
            self.save()
            try:
                block()
            except ChainError as e:
                self.say(f"STOPPED: {e}")
                self._current.checks.append(Check(str(e), Result.FAIL))
            except Exception as e:  # a bug in the harness: recorded as the step's failure, then shown
                self._current.checks.append(Check(f"{type(e).__name__}: {e}", Result.FAIL))
                self._current.status = Status.FAILED
                self.save()
                raise
            failed = [c.what for c in self._current.checks if c.result is Result.FAIL]
            self._current.status = Status.FAILED if failed else Status.PASSED
            self.record.txs.extend(self._current.txs)
            self.save()
            if failed:
                self.say(f"{step.value} FAILED: {'; '.join(failed)}. Read run_v3.log before going on.")
                sys.exit(1)
            self.say(f"{step.value} passed, gas {self._current.gas_hype:.6f} HYPE")
            # Some of the contract's rules look coreCreditBlocks back: the next step must not see this one.
            if self._current.txs:
                self.platform.chain.wait_blocks(self.platform.factory.tunables().core_credit_blocks + 2, self._current.txs[-1].block)
            self._current = None

        return run

    @property
    def wanted(self) -> set[Step]:
        if "step" in self.args:
            names = {a for a in self.args[self.args.index("step") + 1:] if not a.startswith("-")}
            return {s for s in Step if s.value in names}
        return set(Step)

    def _wait_for_gas(self, step: Step) -> None:
        if self.local or step in (Step.STOP_A, Step.STOP_B, Step.CLOSEOUT):
            return
        for _ in range(60):
            gwei = self.platform.chain.gas_price() / 1e9
            if gwei < MAX_GWEI:
                return
            self.say(f"  gas {gwei:.2f} gwei, waiting a minute")
            time.sleep(60)

    # ---- money

    def balances(self) -> None:
        who = self.labels()
        got = self.platform.chain.read([c for a in who.values() for c in ((USDC, "70a08231" + word(a)), (MULTICALL3, "4d2301cc" + word(a)))])
        self.say("  " + ", ".join(f"{name} {(got[2 * i] or [0])[0] / U:.4f} USDC {(got[2 * i + 1] or [0])[0] / HYPE:.4f} HYPE" for i, name in enumerate(who)))

    def status(self) -> None:
        for step in Step:
            s = self.record.steps.get(step.value)
            if s:
                self.say(f"  {step.value:14} {s.status.value:8} {sum(1 for c in s.checks if c.result is Result.FAIL)} failed checks, {len(s.txs)} txs")
            else:
                self.say(f"  {step.value:14} -")
        for part, v in self.record.vaults.items():
            self.say(f"  vault {part} {v.name} {v.address}: {len(v.markets)} markets")
        if self.participants:
            self.balances()

    def export(self) -> str:
        """docs/mainnet-runs/<date>.md: the run's record for the site's test-runs tab, with no wallet address in it."""
        os.makedirs(EXPORTS, exist_ok=True)
        date = str(self.record.meta.get("startedAt", time.strftime("%Y-%m-%d")))[:10]
        path = os.path.join(EXPORTS, f"{'local-' if self.local else ''}{date}.md")
        hide = {a.lower(): name for name, a in {**self.record.wallets, **{p.name: p.address for p in self.participants.values()}}.items() if a}

        def clean(text: object) -> str:
            out = str(text)
            for a, name in hide.items():
                out = re.sub(re.escape(a), name, out, flags=re.IGNORECASE)
            return out

        r = self.record
        out = [f"# Run on the deployed factory, {date}", "",
               f"Factory `{r.meta.get('factory', self.platform.deployments.factory)}` on HyperEVM {'(local model)' if self.local else 'mainnet'}; "
               f"script `web/scripts/mainnet-run/run_v3.py`; markets of `markets_v3.json`. Wallets are named by role (W1 leader, D1 and D2 depositors, R referrer).", "",
               "## Vaults", "", "| Vault | Name | Address | Markets | Created | Stopped | Dust left (USD) |", "| --- | --- | --- | --- | --- | --- | --- |"]
        for part, v in r.vaults.items():
            out.append(f"| {part} | `{v.name}` | `{v.address}` | {len(v.markets)}: {', '.join(v.markets)} | `{v.tx}` | `{v.extra.get('stopTx', '')}` | {v.extra.get('dustLeftUsd', '')} |")
        out += ["", "## Steps", "", "| Step | Result | Checks | Transactions |", "| --- | --- | --- | --- |"]
        for step in Step:
            s = r.steps.get(step.value)
            if s:
                checks = "; ".join(f"{c.result.value} {clean(c.what)}" + (f" ({clean(c.got)})" if c.got else "") for c in s.checks)
                out.append(f"| {step.value} | {s.status.value} | {checks} | {', '.join(f'`{t.tx}`' for t in s.txs)} |")
        out += ["", "## Markets", "", "| Market | Kind | Filled | Sold or closed | Round-trip cost (USD) | Fill prices and slippage (bps) | Dust left (USD) | Trading fee (USD) and shares to FeeRouter / R |",
                "| --- | --- | --- | --- | --- | --- | --- | --- |"]
        for name, m in r.markets.items():
            fees = "; ".join(f"{o['fee']:.6f}: {o['sharesToFeeRouter']:.9f} / {o['sharesToReferrer']:.9f}" for o in m.get("orders", []))
            slip = ", ".join(f"{f['px']} ({s} bps)" for f, s in zip(m.get("fills", []), m.get("slippageBps", []))) or "-"
            cost = "" if m.get("navChange") is None else f"{-m['navChange']:.4f}"
            out.append(f"| {name} | {m['kind']} | {'yes' if m['filled'] else 'no'} | {'yes' if m['closed'] else 'no'} | {cost} | {slip} | {m.get('dustLeft', '')} | {fees} |")
        if "budget" in r.meta:
            b = r.meta["budget"]
            out += ["", "## Money", "", f"W1 needed {b['needUsdc']:.0f} USDC and {b['needHype']:.3f} HYPE (HYPE at {b['hypeUsd']:.2f} USD).", "",
                    "| Spent for good | How | USD |", "| --- | --- | --- |"] + [f"| {x['what']} | {x['how']} | {x['usd']:.2f} |" for x in b["spent"]]
            if "start" in r.meta and "end" in r.meta:
                s0, s1 = r.meta["start"], r.meta["end"]
                out += ["", f"Measured: {to_usd(s0['usdc'] - s1['usdc']):.4f} USDC and {to_hype(s0['hype'] - s1['hype']):.6f} HYPE from W1's balances before and after."]
        with open(path, "w") as f:
            f.write(clean("\n".join(out)) + "\n")
        self.say(f"written {path}")
        return path
