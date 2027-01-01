"""The commands of `run.py`."""

from __future__ import annotations

from collections.abc import Mapping, Sequence

from . import local_chain, report, snapshot
from .hypercore import InfoClient
from .model import HELPERS
from .participant import new_keystore
from .record import RunRecord, Step
from .rpc import ChainError
from .runner import Run, check_platform, now_utc
from .scenario import Scenario, print_budget
from .settings import Command, Settings, load_settings


def setup(settings: Settings) -> None:
    """D1, D2 and R as keystores with a random password beside them; the run file; the budget."""
    if settings.local:
        raise SystemExit("locally the wallets are the local chain's: python3 run.py run --local")
    run = Run.open(settings)
    for role in HELPERS:
        run.record.wallets[role.value] = new_keystore(settings.run_home, role.value.lower()).address
    run.connect(need_leader=True)
    meta = run.record.meta
    meta.leader_keystore, meta.factory, meta.started_at = settings.leader_keystore, run.platform.deployments.factory, now_utc(seconds=False)
    check_platform(run.platform)
    print_budget(run)
    run.save()
    run.say(f"\nThe wallets are in {settings.run_home}, the run file is {settings.run_file}.")
    run.say(
        f"Send W1 {run.leader.address} the USDC and HYPE above on HyperEVM (chain 999), then: python3 run.py run --leader {settings.leader_keystore}"
    )


def play(settings: Settings) -> None:
    """`run` (every step, resumable) or `step NAME…`."""
    run = Run.open(settings)
    try:
        run.connect(need_leader=True)
        check_platform(run.platform)
        if settings.command is Command.RUN and Step.FUND not in run.record.steps:
            print_budget(run)
        Scenario(run).play()
    except ChainError as e:
        run.say(f"STOPPED: {e}")
        raise SystemExit(1) from None
    if settings.command is Command.RUN:
        run.say("\nThe run is over. python3 run.py export PATH writes its record as Markdown, without wallet addresses.")


def status(settings: Settings) -> None:
    record = RunRecord.load(settings.run_file)
    print(f"{settings.run_file}:")
    for line in report.status_lines(record):
        print(line)
    if settings.balances:
        run = Run.open(settings)
        run.connect(need_leader=False)
        run.balances()


def main(argv: Sequence[str], environ: Mapping[str, str]) -> None:
    settings = load_settings(argv, environ)
    match settings.command:
        case Command.MARKETS:
            taken = snapshot.take(InfoClient(settings.info_url), settings.contracts_dir / "script" / "allowlist" / "mainnet.json")
            snapshot.write(taken, settings.markets_file)
            print(
                f"{settings.markets_file}: {len(taken.spots)} spot pairs, {len(taken.perps)} perps, HIP-3 {', '.join(h.coin for h in taken.hip3)}"
            )
        case Command.SETUP:
            setup(settings)
        case Command.BUDGET:
            run = Run.open(settings)
            print_budget(run)
        case Command.RUN | Command.STEP:
            play(settings)
        case Command.STATUS:
            status(settings)
        case Command.EXPORT:
            assert settings.export_path is not None
            path = report.write_export(RunRecord.load(settings.run_file), settings.local, settings.export_path)
            print(f"written {path}")
        case Command.LOCAL:
            local_chain.act(settings)
