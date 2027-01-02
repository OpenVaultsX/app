"""The frame of a run: the platform built from the settings, the participants, the log, the record, and the step
runner (a step that passed is skipped, one that failed stops the run until --retry)."""

from __future__ import annotations

import getpass
import time
from collections.abc import Callable
from pathlib import Path

from .abi import Artifacts
from .chain import Account, Chain
from .hypercore import Core, InfoClient
from .markets import MarketSnapshot
from .model import HELPERS, PEOPLE, ZERO_ADDRESS, Market, Role
from .participant import Participant, Platform, Wallet
from .record import CheckRecord, CheckResult, RunRecord, Step, StepRecord, StepStatus, TxRecord, VaultRecord
from .rpc import ChainError, Receipt, RpcClient
from .settings import Command, Settings
from .units import HYPE, USDC
from .vault import Vault

STEPS_WITHOUT_GAS_WAIT = (Step.STOP_A, Step.STOP_B, Step.CLOSEOUT)


def now_utc(seconds: bool = True) -> str:
    return time.strftime("%Y-%m-%d %H:%M:%S UTC" if seconds else "%Y-%m-%d %H:%M UTC", time.gmtime())


class Log:
    """Everything printed also goes to the log file."""

    def __init__(self, path: Path) -> None:
        self.path = path

    def say(self, *words: object) -> None:
        line = " ".join(str(w) for w in words)
        print(line, flush=True)
        with open(self.path, "a") as f:
            f.write(line + "\n")


def build_platform(settings: Settings) -> Platform:
    """The chain, HyperCore and the platform's contracts from the settings; on mainnet, whether the RPC answers for
    past blocks (`probe_past_blocks`)."""
    deployments = settings.require_deployments()
    abi = Artifacts(settings.forge_out)
    rpc = RpcClient(settings.rpc_url, settings.requests_per_minute, name_error=abi.error_name)
    chain = Chain(rpc, abi, settings.chain_id, settings.gas_cap)
    if not settings.local and deployments.start_block and not rpc.probe_past_blocks(deployments.factory, deployments.start_block):
        print(
            "note: this RPC serves the latest state only; checks that read the block before a call use their tolerant reading", flush=True
        )
    return Platform(chain, Core(chain), InfoClient(settings.info_url), deployments)


class Run:
    """One run: its settings, platform, participants, markets and record."""

    def __init__(self, settings: Settings, platform: Platform, markets: dict[str, Market]) -> None:
        self.settings, self.platform, self.markets = settings, platform, markets
        self.record = RunRecord.load(settings.run_file)
        self.log = Log(settings.log_file)
        self.participants: dict[Role, Participant] = {}
        self.current: StepRecord | None = None
        platform.chain.on_send = self._on_send

    @classmethod
    def open(cls, settings: Settings) -> Run:
        if not settings.markets_file.exists():
            raise SystemExit(f"{settings.markets_file} is missing: python3 run.py markets")
        return cls(settings, build_platform(settings), MarketSnapshot.load(settings.markets_file).markets())

    # ---- participants

    def connect(self, need_leader: bool) -> None:
        """The participants: locally from the keys of local.env; on mainnet the leader from the owner's keystore (its
        password asked for once) and the others from the keystores `setup` made."""
        if self.settings.local:
            for role in PEOPLE:
                self.participants[role] = Participant(self.platform, Account.private_key(self.settings.local_keys[role]), role)
        else:
            if need_leader:
                self.participants[Role.W1] = Participant(self.platform, self._leader_account(), Role.W1)
            for role in HELPERS:
                path = self.settings.run_home / role.value.lower()
                if path.exists():
                    self.participants[role] = Participant(
                        self.platform, Account.keystore(str(path), str(self.settings.run_home / "password")), role
                    )
        self.platform.roles = {
            **{r: p.address for r, p in self.participants.items()},
            Role.FEE_ROUTER: self.platform.deployments.fee_router,
        }
        # The record names every wallet, so that `export` can write roles instead of addresses.
        self.record.wallets.update({r.value: p.address for r, p in self.participants.items()})

    def _leader_account(self) -> Account:
        name, password_file = self.settings.leader_keystore, self.settings.password_file
        if not name:
            raise SystemExit("name the leader keystore: --leader NAME (a file of ~/.foundry/keystores, or a path) or LEADER_KEYSTORE=NAME")
        if "/" in name:
            account = Account.keystore(str(Path(name).expanduser()), password_file or "")
        elif password_file:
            account = Account.named(name, password_file=password_file)
        else:
            # Typed once, kept as a Secret (an unlinked file cast reads by descriptor): never an argument, never logged.
            account = Account.named(name, password=getpass.getpass(f"password of keystore {name}: "))
        self.say(f"W1 is {account.address} (keystore {name})")
        return account

    def participant(self, role: Role) -> Participant:
        if role not in self.participants:
            raise SystemExit("no wallets yet: python3 run.py setup --leader NAME")
        return self.participants[role]

    @property
    def leader(self) -> Participant:
        return self.participant(Role.W1)

    @property
    def d1(self) -> Participant:
        return self.participant(Role.D1)

    @property
    def d2(self) -> Participant:
        return self.participant(Role.D2)

    @property
    def referrer(self) -> Participant:
        return self.participant(Role.R)

    @property
    def fee_router(self) -> Wallet:
        return Wallet(self.platform, self.platform.deployments.fee_router, Role.FEE_ROUTER)

    # ---- vaults

    def vault(self, part: str) -> Vault:
        v = self.record.vaults.get(part)
        if not v:
            raise ChainError(f"vault {part} does not exist yet")
        return self.platform.vault(v.address)

    def vault_record(self, part: str) -> VaultRecord:
        return self.record.vaults[part]

    def vault_markets(self, part: str) -> list[Market]:
        return [self.markets[n] for n in self.record.vaults[part].markets]

    def markets_of(self, vault: Vault) -> list[Market]:
        part = next(p for p, v in self.record.vaults.items() if v.address.lower() == vault.address.lower())
        return self.vault_markets(part)

    def next_cloid(self) -> int:
        self.record.meta.cloid = (self.record.meta.cloid or 100) + 1
        return self.record.meta.cloid

    # ---- the record and the log

    def save(self) -> None:
        self.record.meta.saved_at = now_utc()
        self.record.save(self.settings.run_file)

    def say(self, *words: object) -> None:
        self.log.say(*words)

    def _check(self, result: CheckResult, what: str, got: object = "") -> None:
        self.say(f"  {result.value:4} {what}" + (f" ({got})" if got != "" else ""))
        if self.current is not None:
            self.current.checks.append(CheckRecord(what, result, str(got)))

    def expect(self, condition: bool, what: str, got: object = "") -> bool:
        """A check of the step: OK or FAIL in the log and the record."""
        self._check(CheckResult.PASS if condition else CheckResult.FAIL, what, got)
        return condition

    def note(self, what: str) -> None:
        self._check(CheckResult.NOTE, what)

    def market_result(self, condition: bool, what: str, got: object = "") -> bool:
        """A market's own result: a miss is noted, not a failure of the step (the market table shows it)."""
        self._check(CheckResult.PASS if condition else CheckResult.NOTE, what if condition else f"FAILED {what}", got)
        return condition

    def _on_send(self, receipt: Receipt, account: Account, what: str) -> None:
        who = self.platform.role_of(account.address)[:8]
        self.say(f"  {receipt.block}  {who} {what}: {receipt.tx}, gas {receipt.gas_used}")
        if self.current is not None:
            self.current.txs.append(TxRecord(who, what, receipt.tx, receipt.block, receipt.gas_used))
            self.current.gas_hype += receipt.gas_used * self.platform.chain.rpc.gas_price() / HYPE

    def balances(self) -> None:
        roles = self.platform.roles
        got = self.platform.chain.balances(list(roles.values()))
        self.say(
            "  "
            + ", ".join(f"{role} {usdc / USDC:.4f} USDC {hype / HYPE:.4f} HYPE" for role, (usdc, hype) in zip(roles, got, strict=False))
        )

    # ---- steps

    def wants(self, step: Step) -> bool:
        return step in self.settings.steps if self.settings.command is Command.STEP else True

    def run_step(self, step: Step, title: str, block: Callable[[], None]) -> None:
        """Runs `block` once as `step`: a step that passed before is skipped (unless `step NAME` asked for it), one that
        failed stops the run until --retry, and what it checks and sends goes into the record."""
        if not self.wants(step):
            return
        before = self.record.steps.get(step)
        if before and before.status is StepStatus.PASSED and self.settings.command is not Command.STEP:
            return
        if before and before.status is StepStatus.FAILED and not self.settings.retry:
            raise SystemExit(
                f"{step} failed before. Read {self.log.path.name}; run again with --retry only then (its transactions may have gone through)"
            )
        self._wait_for_gas(step)
        current = self.current = StepRecord(StepStatus.RUNNING, now_utc())
        self.record.steps[step] = current
        self.say(f"\n== {step}  {current.started_at}  {title}")
        self.save()
        try:
            block()
        except ChainError as e:
            self.say(f"STOPPED: {e}")
            current.checks.append(CheckRecord(str(e), CheckResult.FAIL))
        except Exception as e:  # a bug in the harness: recorded as the step's failure, then shown
            current.checks.append(CheckRecord(f"{type(e).__name__}: {e}", CheckResult.FAIL))
            current.status = StepStatus.FAILED
            self.save()
            raise
        failed = current.failed
        current.status = StepStatus.FAILED if failed else StepStatus.PASSED
        self.record.txs.extend(current.txs)
        self.save()
        self.current = None
        if failed:
            self.say(f"{step} FAILED: {'; '.join(c.what for c in failed)}. Read {self.log.path.name} before going on.")
            raise SystemExit(1)
        self.say(f"{step} passed, gas {current.gas_hype:.6f} HYPE")
        # Some of the contract's rules look coreCreditBlocks back: the next step must not see this one.
        if current.txs:
            self.platform.chain.wait_blocks(self.platform.factory.tunables().core_credit_blocks + 2, current.txs[-1].block)

    def _wait_for_gas(self, step: Step) -> None:
        if self.settings.local or step in STEPS_WITHOUT_GAS_WAIT:
            return
        for _ in range(60):
            gwei = self.platform.chain.rpc.gas_price() / 1e9
            if gwei < self.settings.max_gwei:
                return
            self.say(f"  gas {gwei:.2f} gwei, waiting a minute")
            time.sleep(60)


def check_platform(platform: Platform) -> None:
    """Refuses a platform that is not the vault model the harness is written for (paid at fulfilment,
    docs/SECURITY_REVIEW.md) and forge artifacts of an earlier build."""
    chain, d, abi = platform.chain, platform.deployments, platform.chain.abi
    if (chain_id := chain.rpc.chain_id()) != chain.chain_id:
        raise ChainError(f"RPC is chain {chain_id}, not {chain.chain_id}")
    # The local chain answers for the block before its interval mining starts for a moment after "ready".
    for _ in range(10):
        if chain.rpc.code(d.factory) not in ("0x", ""):
            break
        time.sleep(1)
    else:
        raise ChainError(f"no factory at {d.factory}")
    if not platform.referrals.is_factory(d.factory):
        raise ChainError("the ReferralRouter does not allow this factory: createVault would revert NotAllowed")
    if not platform.profiles.is_factory(d.factory):
        raise ChainError("the VaultProfileRegistry does not allow this factory")
    if platform.factory.creation_paused():
        raise ChainError("vault creation is paused on the factory")
    if platform.factory.tunables_width() != 6:
        raise ChainError(
            f"the factory at {d.factory} is not a pay-at-fulfilment platform (tunables has another shape): check the deployments file"
        )
    if chain.refusal(ZERO_ADDRESS, d.factory, abi.signature("VaultFactory", "closeBps"), 0) != "":
        raise ChainError(f"the factory at {d.factory} has no closeBps(asset): check the deployments file")
    for view in ("lockedShares", "queueNeed", "openRound"):
        if chain.refusal(ZERO_ADDRESS, d.implementation, abi.signature("OpenVault", view)) != "":
            raise ChainError(f"the implementation at {d.implementation} has no {view}(): not a pay-at-fulfilment platform")
    # The forge artifacts must be the platform's: `processWithdrawal(id, markets)` (review 14), `WithdrawalPaid` with the
    # two fees and the six-field `Withdrawal`; older artifacts would decode the events wrongly.
    if abi.signature("OpenVault", "processWithdrawal") != "processWithdrawal(uint256,uint32[])":
        raise ChainError(
            "the forge artifacts in contracts/out are of an earlier platform (processWithdrawal without a market list): run `forge build`"
        )
    if (paid := abi.event_fields("OpenVault", "WithdrawalPaid")) != ["id", "user", "shares", "assets", "fee", "roundFee", "done"]:
        raise ChainError(f"the forge artifacts' WithdrawalPaid is {paid}, not the pay-at-fulfilment one: run `forge build` on this commit")
    if (record := abi.outputs("OpenVault", "withdrawal")) != ["(address,uint64,uint64,uint128,uint128,uint128)"]:
        raise ChainError(f"the forge artifacts' Withdrawal record is {record}: run `forge build` on this commit")
    refused = chain.refusal(ZERO_ADDRESS, d.implementation, abi.signature("OpenVault", "processWithdrawal"), 0, "[]")
    if "UnknownWithdrawal" not in refused:
        raise ChainError(
            f"the implementation at {d.implementation} does not answer processWithdrawal(id, markets) with UnknownWithdrawal "
            f"({refused[:60]}): check the deployments file"
        )
