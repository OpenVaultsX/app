"""Every setting of a run, read once: the command line, the environment, the deployments file and (with `--local`)
the file `run.py local start` writes. Nothing else in the harness reads the environment."""

from __future__ import annotations

import argparse
import json
import time
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from enum import StrEnum
from pathlib import Path

from . import parse
from .dust import MAX_TEST_LOT_USD
from .model import PEOPLE, Role
from .record import Step

HARNESS = Path(__file__).resolve().parent.parent  # scripts/mainnet-run
REPO = HARNESS.parent.parent
MAINNET_RPC = "https://rpc.hyperliquid.xyz/evm"
MAINNET_INFO = "https://api.hyperliquid.xyz/info"
LOCAL_RPC, LOCAL_INFO = "http://127.0.0.1:8599", "http://127.0.0.1:8598"
DEFAULT_DEPLOYMENT = REPO / "contracts" / "deployments" / "999.json"


class Command(StrEnum):
    MARKETS = "markets"
    SETUP = "setup"
    BUDGET = "budget"
    RUN = "run"
    STEP = "step"
    STATUS = "status"
    EXPORT = "export"
    LOCAL = "local"


class LocalAction(StrEnum):
    START = "start"
    DAY = "day"
    DEPTH = "depth"
    SPREAD = "spread"


@dataclass(frozen=True)
class Deployments:
    """The deployed platform: factory, implementation, routers, registry and the block it starts at."""

    chain_id: int
    factory: str
    implementation: str
    fee_router: str
    referral_router: str
    profile_registry: str
    account_factory: str
    start_block: int

    @classmethod
    def parse(cls, value: object) -> Deployments:
        d = parse.obj(value, "deployments")
        return cls(
            parse.integer(d, "chainId"),
            parse.text(d, "factory"),
            parse.text(d, "implementation"),
            parse.text(d, "feeRouter"),
            parse.text(d, "referralRouter"),
            parse.text(d, "profileRegistry"),
            parse.text_or(d, "accountFactory", ""),
            parse.integer_or(d, "startBlock", 0),
        )

    @classmethod
    def load(cls, path: Path) -> Deployments:
        with open(path) as f:
            return cls.parse(json.load(f))


@dataclass(frozen=True)
class Settings:
    command: Command
    local: bool = False
    steps: tuple[Step, ...] = ()
    retry: bool = False
    balances: bool = False
    leader_keystore: str | None = None
    password_file: str | None = None
    skip: frozenset[str] = frozenset()
    lock_token: str | None = None
    max_lot_usd: float = MAX_TEST_LOT_USD
    rpc_url: str = MAINNET_RPC
    info_url: str = MAINNET_INFO
    chain_id: int = 999
    gas_cap: int = 2_900_000
    requests_per_minute: int = 60
    max_gwei: float = 2.0
    deployment_file: Path = DEFAULT_DEPLOYMENT
    deployments: Deployments | None = None
    contracts_dir: Path = REPO / "contracts"
    forge_out: Path = REPO / "contracts" / "out"
    markets_file: Path = HARNESS / "markets.json"
    run_file: Path = HARNESS / "runs" / "run.json"
    log_file: Path = HARNESS / "run.log"
    run_home: Path = Path.home() / ".openvaults-run"
    export_path: Path | None = None
    local_keys: Mapping[Role, str] = field(default_factory=dict)
    local_action: LocalAction | None = None
    local_args: tuple[int, ...] = ()
    tool_env: Mapping[str, str] = field(default_factory=dict)  # handed on to forge, which needs its own settings and PATH

    def require_deployments(self) -> Deployments:
        if self.deployments is None:
            raise SystemExit(f"no deployments file at {self.deployment_file}: run the deploy (docs/DEPLOY.md) or pass --deployment PATH")
        return self.deployments


def read_env_file(path: Path) -> dict[str, str]:
    """`NAME=value` lines (the file `run.py local start` writes)."""
    values: dict[str, str] = {}
    for line in path.read_text().splitlines():
        if line[:1].isalpha():
            name, _, value = line.partition("=")
            values[name] = value.split("#")[0].strip()
    return values


def build_parser() -> argparse.ArgumentParser:
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--local", action="store_true", help="against the local chain of `run.py local start`")
    common.add_argument("--run", metavar="FILE", help="the run record (a name in runs/ or a path; default: the latest run-*.json)")
    common.add_argument("--rpc", metavar="URL", help=f"another HyperEVM RPC (default {MAINNET_RPC})")
    common.add_argument(
        "--deployment", metavar="PATH", help="the deployments file (default contracts/deployments/999.json, or OPENVAULTS_DEPLOYMENT)"
    )
    common.add_argument(
        "--leader", metavar="NAME", help="the leader's keystore: a name in ~/.foundry/keystores or a path (or LEADER_KEYSTORE)"
    )
    common.add_argument("--password-file", metavar="PATH", help="the leader keystore's password file; without it the script asks once")
    common.add_argument("--skip", metavar="MARKET[,MARKET]", default="", help="markets left out of the market loops")
    common.add_argument(
        "--lock-token",
        metavar="PAIR",
        help="the spot pair that holds vault B's cash (default: the first liquid pair that passes the dust rule)",
    )
    common.add_argument("--retry", action="store_true", help="run the step that failed again; only once the log has been read")
    parser = argparse.ArgumentParser(prog="run.py", description="The OpenVaults mainnet test run (docs/MAINNET_RUN.md).")
    sub = parser.add_subparsers(dest="command", required=True, metavar="COMMAND")
    sub.add_parser(Command.MARKETS, parents=[common], help="public market data into markets.json (no keys, no money)")
    sub.add_parser(Command.SETUP, parents=[common], help="D1, D2 and R as keystores, the run file, the budget; prints what W1 needs")
    sub.add_parser(Command.BUDGET, parents=[common], help="the money table alone")
    sub.add_parser(Command.RUN, parents=[common], help="every step, resumable: a step that passed is skipped")
    step = sub.add_parser(Command.STEP, parents=[common], help="the steps named, in order, passed before or not")
    step.add_argument("names", nargs="+", choices=[s.value for s in Step], metavar="STEP")
    status = sub.add_parser(Command.STATUS, parents=[common], help="what passed (from the run record alone)")
    status.add_argument("--balances", action="store_true", help="also read the wallets' balances from the chain")
    export = sub.add_parser(Command.EXPORT, parents=[common], help="the run record as Markdown, without wallet addresses")
    export.add_argument("path", help="where to write it (the records live in a private repository)")
    local = sub.add_parser(Command.LOCAL, parents=[common], help="the local chain: start, day, depth PERP LOTS, spread PERP BPS")
    local.add_argument("action", choices=[a.value for a in LocalAction])
    local.add_argument("numbers", nargs="*", type=int)
    return parser


def _run_file(runs: Path, named: str | None, local: bool) -> Path:
    if local:
        return runs / "local.json"
    if named:
        path = Path(named).expanduser()
        return path if path.is_absolute() or path.exists() else runs / named
    existing = sorted(runs.glob("run-*.json")) if runs.is_dir() else []
    return existing[-1] if existing else runs / f"run-{time.strftime('%Y%m%d')}.json"


def load_settings(argv: Sequence[str], environ: Mapping[str, str]) -> Settings:
    """The run's settings from the command line and the environment (LEADER_KEYSTORE, OPENVAULTS_DEPLOYMENT,
    OPENVAULTS_RUN_HOME, FOUNDRY_OUT), the deployments file and, with --local, local.env."""
    args = build_parser().parse_args(list(argv))
    command = Command(args.command)
    local_env = HARNESS / "local.env"
    local = bool(args.local) and command is not Command.LOCAL
    env: dict[str, str] = {}
    if local:
        if not local_env.exists():
            raise SystemExit(f"{local_env} is missing: start the local chain first (python3 run.py local start)")
        env = read_env_file(local_env)
        if not env.get("RPC", "").startswith("http://127.0.0.1:"):
            raise SystemExit(f"--local, but {local_env} names the RPC {env.get('RPC')}")
    deployment_file = Path(
        env.get("DEPLOYMENT") or args.deployment or environ.get("OPENVAULTS_DEPLOYMENT") or DEFAULT_DEPLOYMENT
    ).expanduser()
    contracts = REPO / "contracts"
    runs = HARNESS / "runs"
    return Settings(
        command=command,
        local=local,
        steps=tuple(Step(n) for n in getattr(args, "names", ())),
        retry=bool(args.retry),
        balances=bool(getattr(args, "balances", False)),
        leader_keystore=args.leader or environ.get("LEADER_KEYSTORE"),
        password_file=args.password_file,
        skip=frozenset(filter(None, str(args.skip).split(","))),
        lock_token=args.lock_token,
        rpc_url=env.get("RPC") or args.rpc or MAINNET_RPC,
        info_url=env.get("INFO") or MAINNET_INFO,
        gas_cap=100_000_000 if local else 2_900_000,
        deployment_file=deployment_file,
        deployments=Deployments.load(deployment_file) if deployment_file.exists() else None,
        contracts_dir=contracts,
        forge_out=contracts / environ.get("FOUNDRY_OUT", "out"),
        run_file=_run_file(runs, args.run, local),
        log_file=HARNESS / ("local.log" if local else "run.log"),
        run_home=Path(environ.get("OPENVAULTS_RUN_HOME", "~/.openvaults-run")).expanduser(),
        export_path=Path(args.path).expanduser() if command is Command.EXPORT else None,
        local_keys={r: env[f"{r.value}_KEY"] for r in PEOPLE if f"{r.value}_KEY" in env},
        local_action=LocalAction(args.action) if command is Command.LOCAL else None,
        local_args=tuple(getattr(args, "numbers", ())),
        tool_env=dict(environ),
    )
