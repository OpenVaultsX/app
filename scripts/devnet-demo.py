#!/usr/bin/env python3
"""DEV ONLY. Fills the local devnet with a month of history so vault pages have something to show.

Run by ./scripts/devnet.sh when DEMO=1: anvil starts 31 days in the past, and this script plays 30 days of trading
for three vaults day by day (prices, deposits, withdrawals, orders signed by the vaults' API keys), ending at the
live mainnet prices so the regular price feed carries on without a jump.

The vault contracts count HyperEVM blocks, not seconds, for most of their waits (platform parameter
`coreCreditBlocks`, 10 by default; OpenVaultBase): USDC sent to HyperCore counts as in flight until HyperCore shows
all of it or that many blocks have passed (a fee paid meanwhile keeps it in flight for the whole window, and every
deposit, withdrawal and checkpoint reverts NotReady until then); shares cannot be withdrawn within that many blocks of
their holder's deposit; nothing goes to HyperCore within that many blocks of USDC leaving it; a strict vault's closing
cost is measured only in a window with no leader order. So after anything that moves USDC to or from HyperCore the
script mines `coreCreditBlocks + 1` blocks before the next step, and a day is a jump of 24 hours plus a few dozen
blocks, so every block window has closed by the next morning.
"""

import json
import os
import math
import random
import re
import subprocess
import sys
import urllib.request
from pathlib import Path

RPC = os.environ.get("RPC", "http://127.0.0.1:8545")
ROOT = Path(__file__).resolve().parent.parent
DEPLOYMENT = json.loads((ROOT / "contracts/deployments/31337.json").read_text())
FACTORY = DEPLOYMENT["factory"]
VAULT_PROFILES = DEPLOYMENT.get("vaultProfiles")
PROFILE = "(string,string,string,string,string,string,string,string,uint8,uint16,uint64)"
TUNABLES = "(uint32,uint16,uint16,uint32,uint32,uint16)"
# A made-up leader's showcase for the strict demo vault (/vault/<address>/welcome). Plain text: no double quotes.
SHOWCASE = {
    "name": "Ines Kowal",
    "headline": "One market, HYPE. Same entries as my posts, rules you can check on-chain.",
    "pitch": "\n\n".join([
        "I trade one market: HYPE perpetuals. I add on strength, cut on a daily close below the prior week's low, "
        "and keep total exposure under 2x the vault's value.",
        "Depositing here instead of copying my posts gets you the same entries at the same moment. The vault's "
        "contract accepts orders only on HYPE, within 1% of the oracle price and 3x the vault's value in total. "
        "I cannot withdraw your USDC: only you can, at the live share price, whenever you want.",
        "My own shares stay in the vault, so a losing month costs me first. The figures next to this text are read "
        "from the chain and I cannot change them.",
        "This is a demo profile on the OpenVaults test chain. Test money only.",
    ]),
}
CORE = DEPLOYMENT["localCore"]
USDC = "0xb88339CB7199b77E23DB6E890353E22632Ba630f"
# anvil's well-known test account #0: market admin and USDC minter (never use outside a local chain)
ADMIN_PK = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
DAY = 86_400
DAYS = 30
# Blocks a day advances by: more than OpenVaultBase.PRUNE_FLOOR_BLOCKS (30), the longest block window the vaults keep,
# so nothing done on one day still holds anything up the next.
DAY_BLOCKS = 32
VAULT_PARAMS = "(string,string,uint8,uint16,uint16,uint16,uint16,uint16,uint16,uint16,uint16,address,uint32[],uint32,uint16,uint32)"

random.seed(7)


def cast(*args: str) -> str:
    out = subprocess.run(["cast", *args, "--rpc-url", RPC], capture_output=True, text=True)
    if out.returncode != 0:
        raise RuntimeError(f"cast {' '.join(args[:2])}: {out.stderr.strip()}")
    return out.stdout.strip()


def send(pk: str, to: str, sig: str, *args: str, value: str | None = None) -> None:
    extra = ["--value", value] if value else []
    cast("send", to, sig, *args, "--private-key", pk, *extra)


def call(to: str, sig: str, *args: str) -> str:
    return cast("call", to, sig, *args).split(" ")[0]


def rpc(method: str, *params: str) -> None:
    cast("rpc", method, *params)


def mine(blocks: int = 1) -> None:
    rpc("anvil_mine", str(blocks))


def credit_blocks() -> int:
    """The platform's `coreCreditBlocks`, the last field of the factory's tunables."""
    out = re.sub(r"\s*\[[^\]]*\]", "", cast("call", FACTORY, f"tunables()({TUNABLES})"))
    return int(out.strip("()").split(",")[-1])


CREDIT_BLOCKS = credit_blocks()


def settle() -> None:
    """Lets USDC sent to or asked from HyperCore land and the vaults' block windows around it close."""
    mine(CREDIT_BLOCKS + 1)


def next_day() -> None:
    rpc("evm_increaseTime", str(DAY))
    mine(DAY_BLOCKS)


def fresh_key() -> tuple[str, str]:
    out = json.loads(subprocess.run(["cast", "wallet", "new", "--json"], capture_output=True, text=True).stdout)
    wallet = (out["data"] if isinstance(out, dict) else out)[0]
    return wallet["private_key"], wallet["address"]


def new_wallet(usdc: int) -> tuple[str, str]:
    pk, address = fresh_key()
    rpc("anvil_setBalance", address, hex(1000 * 10**18))
    send(ADMIN_PK, USDC, "mint(address,uint256)", address, str(usdc * 10**6))
    return pk, address


def live_markets() -> dict[str, dict]:
    def info(body: dict) -> dict:
        request = urllib.request.Request(
            "https://api.hyperliquid.xyz/info", json.dumps(body).encode(), {"Content-Type": "application/json"}
        )
        return json.load(urllib.request.urlopen(request, timeout=10))

    meta, mids = info({"type": "meta"}), info({"type": "allMids"})
    markets = {}
    for index, asset in enumerate(meta["universe"]):
        if asset["name"] in ("BTC", "ETH", "SOL", "HYPE"):
            markets[asset["name"]] = {"asset": index, "sz": asset["szDecimals"], "px": float(mids[asset["name"]])}
    return markets


def price_path(end: float, total_return: float, daily_vol: float) -> list[float]:
    """DAYS + 1 daily prices ending at `end`, `total_return` over the month, with noise that nets out."""
    shocks = [random.gauss(0, daily_vol) for _ in range(DAYS)]
    mean = sum(shocks) / DAYS
    drift = math.log(1 + total_return) / DAYS
    path = [1.0]
    for shock in shocks:
        path.append(path[-1] * math.exp(drift + shock - mean))
    return [end * p / path[-1] for p in path]


class Vault:
    def __init__(self, name: str, symbol: str, strict_market: int | None, seed: int):
        self.leader_pk, self.leader = new_wallet(seed + 50_000)
        self.agent_pk, self.agent = (None, "0x0000000000000000000000000000000000000000")
        if strict_market is None:
            self.agent_pk, self.agent = fresh_key()
        mode, markets = ("1", f"[{strict_market}]") if strict_market is not None else ("0", "[]")
        send(self.leader_pk, USDC, "approve(address,uint256)", FACTORY, str(seed * 10**6))
        params = f"({name},{symbol},{mode},2000,0,10,1000,3000,200,100,5000,{self.agent},{markets},0,0,30000)"
        send(self.leader_pk, FACTORY, f"createVault({VAULT_PARAMS},uint256)", params, str(seed * 10**6), value="10.2ether")
        self.address = cast("call", FACTORY, "vaults()(address[])").strip("[]").split(", ")[-1]
        # The HyperCore account exists from the block after creation; activation registers the API key.
        send(self.leader_pk, self.address, "activate()")
        settle()
        print(f"{name}: {self.address}")

    def deposit(self, pk: str, usdc: int) -> None:
        """Deposits: the shares are minted at once and the USDC goes to the vault's HyperCore account, where it counts
        as in flight until HyperCore shows it (every deposit, withdrawal and checkpoint waits meanwhile)."""
        send(pk, USDC, "approve(address,uint256)", self.address, str(usdc * 10**6))
        send(pk, self.address, "deposit(uint256,uint256)", str(usdc * 10**6), str(2**256 - 1))
        settle()

    def deploy_all(self) -> None:
        """Sends idle USDC on HyperEVM to HyperCore. Deposits do this by themselves, so there is usually nothing
        left; `deployToCore` reverts ZeroAmount when there is nothing to send or the vault cannot send yet."""
        idle = call(self.address, "idleAssets()(uint256)")
        if int(idle) > 0:
            send(self.leader_pk, self.address, "deployToCore()")
            settle()

    def order(self, market: dict, is_buy: bool, usd: float, reduce_only: bool = False) -> None:
        """A market-style order for `usd` notional at the current price, as the API key (or strict leader) sends."""
        px = market["now"]
        step = 10 ** (8 - market["sz"])
        size = int(usd / px * 1e8) // step * step
        if size == 0:
            return
        limit = self._tick(px * (1.004 if is_buy else 0.996))
        if self.agent_pk is None:
            send(self.leader_pk, self.address, "placeOrder(uint32,bool,uint64,uint64,bool,uint8,uint128)",
                 str(market["asset"]), str(is_buy).lower(), str(limit), str(size), str(reduce_only).lower(), "3", "0")
            mine(2)
            return
        nonce = str(random.getrandbits(48))
        order = (f"({self.address},{market['asset']},{str(is_buy).lower()},{limit},{size},"
                 f"{str(reduce_only).lower()},3,0x0000000000000000000000000000000000000000,0,{nonce})")
        digest = call(CORE, "agentOrderDigest((address,uint32,bool,uint64,uint64,bool,uint8,address,uint64,uint256))(bytes32)", order)
        signature = subprocess.run(
            ["cast", "wallet", "sign", "--private-key", self.agent_pk, digest], capture_output=True, text=True
        ).stdout.strip()
        send(ADMIN_PK, CORE, "placeAgentOrderV2((address,uint32,bool,uint64,uint64,bool,uint8,address,uint64,uint256),bytes)", order, signature)
        mine(2)

    def withdraw(self, pk: str, address: str, fraction: float, markets: list[int]) -> None:
        """Withdraws (amount fixed at once; it closes the share of the positions and asks HyperCore for the USDC, which
        lands a block later), then sends `processWithdrawal` for the latest record, as the site asks the wallet to,
        until every record is paid: the withdrawal itself and, in a strict vault, the refund of the closing cost it
        held back (settled once its closes are measured, a new record). An Agent-mode vault lists the perp markets to
        close; a strict vault closes its own active markets and ignores the list."""
        shares = int(call(self.address, "balanceOf(address)(uint256)", address))
        amount = shares * round(fraction * 1000) // 1000
        listed = "[" + ",".join(str(m) for m in sorted(markets)) + "]"
        send(pk, self.address, "withdraw(uint256,uint256,uint32[])", str(amount), "0", listed)
        for _ in range(12):
            settle()
            last = int(call(self.address, "nextWithdrawalId()(uint256)")) - 1
            if int(call(self.address, "payHead()(uint256)")) > last:
                return
            send(pk, self.address, "processWithdrawal(uint256,uint32[])", str(last), listed)
        raise RuntimeError(f"withdrawal from {self.address} not paid")

    @staticmethod
    def _tick(px: float) -> int:
        """Five significant figures, as 1e8 × the human price."""
        digits = max(0, 5 - len(str(int(px))))
        return int(round(px, digits) * 1e8)


def main() -> None:
    markets = live_markets()
    paths = {
        "BTC": price_path(markets["BTC"]["px"], 0.11, 0.012),
        "ETH": price_path(markets["ETH"]["px"], 0.06, 0.022),
        "SOL": price_path(markets["SOL"]["px"], -0.09, 0.028),
        "HYPE": price_path(markets["HYPE"]["px"], -0.05, 0.035),
    }

    def set_prices(day: int) -> None:
        assets, raws = [], []
        for coin, market in markets.items():
            market["now"] = paths[coin][day]
            assets.append(str(market["asset"]))
            raws.append(str(round(market["now"] * 10 ** (6 - market["sz"]))))
        send(ADMIN_PK, CORE, "setPrices(uint32[],uint64[])", f"[{','.join(assets)}]", f"[{','.join(raws)}]")

    set_prices(0)
    basis = Vault("Basis Desk", "hvBASIS", None, 5_000)
    momentum = Vault("Momentum Majors", "hvMOMO", None, 3_000)
    hype = Vault("HYPE Conviction", "hvHYPE", markets["HYPE"]["asset"], 2_000)
    investors = [new_wallet(60_000) for _ in range(4)]
    btc, eth, sol, hype_mkt = markets["BTC"], markets["ETH"], markets["SOL"], markets["HYPE"]

    # Day-by-day script: (day, action). Each day's deposits come first and have landed (`settle`) before the orders,
    # and a withdrawal comes days after its holder's deposit and the leader's last order.
    plan = {
        0: [lambda: basis.deploy_all(), lambda: basis.order(btc, True, 6_000),
            lambda: momentum.deploy_all(), lambda: momentum.order(eth, True, 4_000),
            lambda: hype.deploy_all(), lambda: hype.order(hype_mkt, True, 900)],
        1: [lambda: basis.deposit(investors[0][0], 20_000), lambda: basis.deploy_all(),
            lambda: basis.order(btc, True, 22_000)],
        2: [lambda: momentum.deposit(investors[0][0], 10_000), lambda: momentum.deploy_all(),
            lambda: momentum.order(eth, True, 12_000), lambda: momentum.order(sol, False, 8_000)],
        4: [lambda: hype.deposit(investors[1][0], 4_000), lambda: hype.deploy_all(),
            lambda: hype.order(hype_mkt, True, 2_800)],
        6: [lambda: basis.deposit(investors[1][0], 8_000), lambda: basis.deploy_all(),
            lambda: basis.order(btc, True, 7_000)],
        9: [lambda: hype.order(hype_mkt, True, 2_000)],
        10: [lambda: momentum.deposit(investors[2][0], 6_000), lambda: momentum.deploy_all(),
             lambda: momentum.order(eth, True, 5_000)],
        13: [lambda: basis.deposit(investors[3][0], 12_000), lambda: basis.deploy_all(),
             lambda: basis.order(btc, True, 10_000)],
        16: [lambda: momentum.order(sol, True, 4_000, True)],
        19: [lambda: hype.deposit(investors[3][0], 3_000), lambda: hype.deploy_all()],
        22: [lambda: momentum.withdraw(investors[2][0], investors[2][1], 0.5, [eth["asset"], sol["asset"]])],
        # A strict vault's withdrawal: its closes are measured and the closing cost held back is settled.
        24: [lambda: hype.withdraw(investors[1][0], investors[1][1], 0.5, [])],
        25: [lambda: basis.withdraw(investors[1][0], investors[1][1], 1.0, [btc["asset"]])],
        27: [lambda: hype.order(hype_mkt, False, 1_500, True)],
    }
    for day in range(DAYS + 1):
        print(f"day {day}/{DAYS}", end=" ", flush=True)
        set_prices(day)
        for action in plan.get(day, []):
            action()
        for vault in (basis, momentum, hype):
            send(ADMIN_PK, vault.address, "checkpoint()")
        if day < DAYS:
            next_day()
        print("ok", end="\r", flush=True)
    if VAULT_PROFILES:
        links = ["https://x.com/example", "https://t.me/example", "https://discord.gg/example", "https://example.com"]
        fields = [SHOWCASE["name"], SHOWCASE["headline"], SHOWCASE["pitch"], "", *links]
        profile = "(" + ",".join(f'"{field}"' for field in fields) + ",1,123,0)"  # indigo; return, PnL, depositors, stake, drawdown, fees
        send(hype.leader_pk, VAULT_PROFILES, f"setProfile(address,{PROFILE})", hype.address, profile)
    print(f"\ndemo history ready: 3 vaults, {DAYS} days")


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as error:
        sys.exit(f"demo failed: {error}")
