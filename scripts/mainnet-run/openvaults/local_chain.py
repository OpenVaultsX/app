"""The run without money: anvil with chain id 999, the HyperCore model of `contracts/test/mainnet-run/CoreModel.t.sol`
at Hyperliquid's addresses, the platform from the real `Deploy.s.sol`, the markets of `markets.json` at the snapshot's
prices, and an info API that answers from the model. Run `forge build` in contracts/ first.

  python3 run.py local start          starts it and keeps it running (Ctrl+C stops everything)
  python3 run.py local day            a day passes
  python3 run.py local depth P N      the model fills at most N lots of perp P per order (0: no limit)
  python3 run.py local spread P B     the book of perp P sits B bps either side of its mid
Then in another terminal: python3 run.py run --local
"""

from __future__ import annotations

import json
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

from . import parse
from .chain import MULTICALL3, USDC_CONTRACT, words
from .hypercore import InfoType, Precompile
from .markets import MarketSnapshot
from .model import HIP3_ASSET_OFFSET, SPOT_ASSET_OFFSET, ZERO_ADDRESS, Role
from .rpc import post_json
from .settings import HARNESS, LOCAL_INFO, LOCAL_RPC, MAINNET_RPC, LocalAction, Settings
from .units import raw_price

MODEL = "0x00000000000000000000000000000000c0dEc0DE"
ADMIN = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"  # anvil's published test account #0
# The run's W1, D1, D2 and R: anvil's published test accounts #1, #4, #5 and #6, worthless outside a local chain.
ACCOUNTS = {
    Role.W1: ("0x70997970C51812dc3A010C7d01b50e0d17dc79C8", "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"),
    Role.D1: ("0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65", "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a"),
    Role.D2: ("0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc", "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba"),
    Role.R: ("0x976EA74026E726554dB657fA54763abd0C3a0aa9", "0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e"),
}
W1 = ACCOUNTS[Role.W1][0]
# Deploy.s.sol's settings as production has them, with the referrers' shares at 25%.
DEPLOY_ENV = {
    "ALLOW_NO_BUILDER": "true",
    "ALLOW_EOA_OWNER": "true",
    "FEE_ROUTER": ZERO_ADDRESS,
    "ACCOUNT_FACTORY": ZERO_ADDRESS,
    "REFERRAL_ROUTER": ZERO_ADDRESS,
    "PROFILE_REGISTRY": ZERO_ADDRESS,
    "ALLOWLIST": "script/allowlist/mainnet.json",
    "CREATION_FEE": "1500000000000000",
    "MIN_CORE_GAS": "50000000000000000",
    "PLATFORM_ENTRY_FEE_PPM": "100",
    "PLATFORM_TRADE_FEE_BPS": "1",
    "PLATFORM_FEE_SHARE_BPS": "500",
    "ACCOUNT_ENTRY_FEE_BPS": "1",
    "BUILDER": ZERO_ADDRESS,
    "BUILDER_MAX_FEE_RATE": "50",
    "REFERRAL_CREATION_SHARE_BPS": "2500",
    "REFERRAL_ENTRY_SHARE_BPS": "2500",
    "REFERRAL_PERF_SHARE_BPS": "2500",
    "REFERRAL_TRADE_SHARE_BPS": "2500",
    "REFERRAL_DURATION_DAYS": "365",
    "REFEREE_DISCOUNT_DAYS": "30",
}


def rpc(method: str, *params: object, url: str = LOCAL_RPC) -> object:
    answer = parse.obj(post_json(url, {"jsonrpc": "2.0", "id": 1, "method": method, "params": list(params)}))
    if "error" in answer:
        raise RuntimeError(f"{method}: {answer['error']}")
    return answer.get("result")


def cast_out(*args: object) -> str:
    return subprocess.run(["cast", *map(str, args)], capture_output=True, text=True, check=True).stdout.strip()


def view(signature: str, *args: object, sender: str = ADMIN) -> list[int]:
    return words(str(rpc("eth_call", {"from": sender, "to": MODEL, "data": cast_out("calldata", signature, *args)}, "latest")))


def send(to: str, signature: str, *args: object, sender: str = ADMIN) -> None:
    tx = rpc("eth_sendTransaction", {"from": sender, "to": to, "data": cast_out("calldata", signature, *args), "gas": hex(20_000_000)})
    while not (receipt := rpc("eth_getTransactionReceipt", tx)):
        time.sleep(0.1)
    if parse.obj(receipt).get("status") != "0x1":
        raise RuntimeError(f"{signature} reverted")


class Model:
    """The HyperCore model on the local chain, set up from the settings and the market snapshot."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.snapshot = MarketSnapshot.load(settings.markets_file)

    def code(self, file: str, name: str | None = None) -> str:
        with open(self.settings.forge_out / f"{file}.sol" / f"{name or file}.json") as f:
            return parse.text(parse.obj(parse.obj(json.load(f)).get("deployedBytecode")), "object")

    def set_up(self) -> None:
        rpc("anvil_setCode", MODEL, self.code("CoreModel.t", "CoreModel"))
        for p in range(Precompile.POSITION, Precompile.POSITION2 + 1):
            rpc("anvil_setCode", f"0x{p:040x}", self.code("CoreModel.t", "PrecompilePort"))
        rpc("anvil_setCode", "0x" + "33" * 20, self.code("CoreModel.t", "CoreWriterPort"))
        rpc("anvil_setCode", "0x" + "22" * 20, self.code("CoreModel.t", "HypePort"))
        rpc("anvil_setCode", "0x6B9E773128f453f5c2C60935Ee2DE2CBc5390A24", self.code("CoreModel.t", "DepositWalletPort"))
        rpc("anvil_setCode", USDC_CONTRACT, self.code("MockUSDC"))
        rpc("anvil_setCode", MULTICALL3, rpc("eth_getCode", MULTICALL3, "latest", url=MAINNET_RPC))
        # As the run starts on mainnet: everything on W1, which funds the others.
        for who, usd in ((MODEL, 10**6), (W1, 300)):
            rpc("anvil_setStorageAt", USDC_CONTRACT, cast_out("index", "address", who, 0), f"0x{usd * 10**6:064x}")
        rpc("anvil_setBalance", W1, hex(int(0.7 * 1e18)))
        for role, (address, _) in ACCOUNTS.items():
            if role is not Role.W1:
                rpc("anvil_setBalance", address, "0x0")
        send(MODEL, "setQuiet(bool)", "true")
        send(MODEL, "setGas(uint64,uint64)", 2000, 2500)
        self.markets()

    def _perps(self) -> dict[int, tuple[str, int, int, float, int]]:
        """Every perp the snapshot needs (the main ones, the spot pairs' oracle perps, the HIP-3 perps): coin, size
        decimals, max leverage, mid, taker fee (1e-6)."""
        s = self.snapshot
        perps = {p.asset: (p.coin, p.sz_decimals, 20, p.mid, 450) for p in s.perps}
        for spot in s.spots:
            perps.setdefault(spot.oracle_perp, (spot.oracle_name, spot.oracle_sz_decimals, 5, spot.oracle_mid, 450))
        for h in s.hip3:
            perps[h.asset - HIP3_ASSET_OFFSET] = (h.coin, h.sz_decimals, h.max_leverage, h.mid, 900)
        return perps

    def markets(self) -> None:
        """The snapshot's markets at its prices, with a 3 bps half-spread. Raw perp prices have (6 − szDecimals)
        decimals, raw spot prices (8 − szDecimals)."""
        for i, (coin, sz, lev, mid, fee) in self._perps().items():
            send(MODEL, "addPerp(uint32,string,uint8,uint8,uint8,uint32)", i, coin, sz, lev, min(lev, 10), fee)
            send(
                MODEL,
                "setPerp(uint32,uint64,uint64,uint64,uint64)",
                i,
                *(raw_price(px, 6 - sz) for px in (mid, mid, mid * 0.9997, mid * 1.0003)),
            )
        for s in self.snapshot.spots:
            send(
                MODEL,
                "addPair(uint64,uint64,string,uint8,uint8)",
                s.spot_index,
                s.token,
                s.pair.split("/")[0],
                s.sz_decimals,
                s.wei_decimals,
            )
            send(
                MODEL,
                "setPair(uint64,uint64,uint64,uint64)",
                s.spot_index,
                *(raw_price(px, 8 - s.sz_decimals) for px in (s.price, s.price * 0.9997, s.price * 1.0003)),
            )

    def deploy(self) -> None:
        """The real Deploy.s.sol, writing under a scratch folder of deployments/ (removed afterwards), its logs and cache
        in a temporary folder: forge would take a deploy cut off here for an unfinished one on mainnet, which has the
        same chain id. Then the whole allowlist, as the production factory has it."""
        contracts = self.settings.contracts_dir
        scratch = contracts / "deployments" / "local"
        shutil.rmtree(scratch, ignore_errors=True)
        try:
            with tempfile.TemporaryDirectory() as logs:
                compiled = contracts / "cache" / "solidity-files-cache.json"
                if compiled.exists():
                    shutil.copy(compiled, logs)
                env = {
                    **self.settings.tool_env,
                    "FOUNDRY_BROADCAST": logs,
                    "FOUNDRY_CACHE_PATH": logs,
                    "OWNER": W1,
                    "DEPLOYMENTS_DIR": "deployments/local",
                    **DEPLOY_ENV,
                }
                subprocess.run(
                    [
                        "forge",
                        "script",
                        "script/Deploy.s.sol",
                        "--rpc-url",
                        LOCAL_RPC,
                        "--broadcast",
                        "--slow",
                        "--unlocked",
                        "--sender",
                        W1,
                    ],
                    cwd=contracts,
                    env=env,
                    check=True,
                    stdout=subprocess.DEVNULL,
                    stdin=subprocess.DEVNULL,
                )
            new = (scratch / "999.json").read_text()
        finally:
            shutil.rmtree(scratch, ignore_errors=True)
        (HARNESS / "local.json").write_text(new)
        factory = parse.text(parse.obj(json.loads(new)), "factory")
        for s in self.snapshot.spots:
            send(factory, "setSpotMarket(uint64,uint32,bool)", s.spot_index, s.oracle_perp, "true", sender=W1)
        for h in self.snapshot.hip3:
            send(factory, "setHip3Dex(uint32,bool)", h.dex, "true", sender=W1)

    def coins(self) -> dict[int, str]:
        s = self.snapshot
        return {
            **{p.asset: p.coin for p in s.perps},
            **{h.asset: h.coin for h in s.hip3},
            **{SPOT_ASSET_OFFSET + x.spot_index: f"@{x.spot_index}" for x in s.spots},
        }


def info_handler(coins: dict[int, str]) -> type[BaseHTTPRequestHandler]:
    class Info(BaseHTTPRequestHandler):
        """What the harness asks the info API, answered from the model."""

        def do_POST(self) -> None:  # noqa: N802 (the handler's own name)
            asked = parse.obj(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
            match InfoType(parse.text(asked, "type")):
                case InfoType.OPEN_ORDERS:
                    answer: object = open_orders(coins, int(parse.text(asked, "user"), 16))
                case InfoType.USER_FILLS:
                    answer = []  # the model keeps no fill history
                case _:
                    self.send_error(400, "the local model does not answer this")
                    return
            body = json.dumps(answer).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format: str, *args: object) -> None:  # noqa: A002
            pass

    return Info


def open_orders(coins: dict[int, str], user: int) -> list[dict[str, object]]:
    out: list[dict[str, object]] = []
    for i in range(view("ordersCount()")[0]):
        owner, asset, *_, is_open, _hold = view("orders(uint256)", i)
        if is_open and owner == user:
            out.append({"coin": coins.get(asset, str(asset)), "oid": i})
    return out


def _tick() -> None:
    """HyperCore after every EVM block."""
    while True:
        time.sleep(1)
        rpc("eth_sendTransaction", {"from": ADMIN, "to": MODEL, "data": cast_out("calldata", "endBlock()"), "gas": hex(20_000_000)})


def env_file() -> str:
    lines = [f"RPC={LOCAL_RPC}", f"INFO={LOCAL_INFO}", f"DEPLOYMENT={HARNESS / 'local.json'}"]
    lines += [f"{role.value}_KEY={key}" for role, (_, key) in ACCOUNTS.items()]
    return "\n".join(lines) + "\n"


def set_aside_old_run() -> None:
    """The local run file records a chain that is gone once a new one starts: it moves to local.prev.json, so
    `run --local` begins at the first step instead of resuming against contracts that are not there."""
    old = HARNESS / "runs" / "local.json"
    if old.exists():
        old.replace(old.with_name("local.prev.json"))
        print(f"the run file of the previous local chain is now {old.with_name('local.prev.json').name}", flush=True)


def start(settings: Settings) -> None:
    signal.signal(signal.SIGTERM, lambda *_: sys.exit())
    anvil = subprocess.Popen(
        [
            "anvil",
            "--chain-id",
            "999",
            "--port",
            LOCAL_RPC.rsplit(":", 1)[1],
            "--silent",
            "--gas-limit",
            "200000000",
            "--base-fee",
            "100000000",
            "--disable-code-size-limit",
        ]
    )
    try:
        for _ in range(50):
            time.sleep(0.2)
            if anvil.poll() is not None:
                raise SystemExit("anvil did not start (is another one still on the port?)")
            try:
                rpc("eth_chainId")
                break
            except OSError:
                continue
        model = Model(settings)
        model.set_up()
        model.deploy()
        rpc("evm_setAutomine", False)
        rpc("evm_setIntervalMining", 1)
        (HARNESS / "local.env").write_text(env_file())
        set_aside_old_run()
        threading.Thread(target=_tick, daemon=True).start()
        print("ready: python3 run.py run --local", flush=True)
        HTTPServer(("127.0.0.1", int(LOCAL_INFO.rsplit(":", 1)[1])), info_handler(model.coins())).serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        anvil.terminate()


def spread(settings: Settings, perp: int, bps: int) -> None:
    """The book of `perp` `bps` either side of the snapshot's mid; oracle and mark stay at it."""
    coin, sz, _lev, mid, _fee = Model(settings)._perps()[perp]
    raw = [raw_price(px, 6 - sz) for px in (mid, mid, mid * (1 - bps / 10_000), mid * (1 + bps / 10_000))]
    send(MODEL, "setPerp(uint32,uint64,uint64,uint64,uint64)", perp, *raw)
    print(f"{coin} (perp {perp}): bid and ask {bps} bps either side of {mid}")


def act(settings: Settings) -> None:
    match settings.local_action:
        case LocalAction.START:
            start(settings)
        case LocalAction.DAY:
            print("moved by", rpc("evm_increaseTime", 86460), "s")
        case LocalAction.DEPTH:
            perp, lots = settings.local_args[:2]
            send(MODEL, "setDepth(uint32,uint64)", perp, lots or 2**64 - 1)
            print(f"perp {perp} fills at most {lots or 'any'} lots per order")
        case LocalAction.SPREAD:
            perp, bps = settings.local_args[:2]
            spread(settings, perp, bps)
        case None:
            raise SystemExit("run.py local start|day|depth PERP LOTS|spread PERP BPS")
