#!/usr/bin/env python3
"""The rehearsal without money: rehearsal.py against a local chain with a model of HyperCore.

  python3 local.py            starts it and keeps it running (Ctrl+C stops everything)
  python3 local.py day        a day passes: Hyperliquid's lock in part C ends
  python3 local.py depth P N  the model fills at most N lots of perp P per order (0: no limit): a round's close fills
                              in part and the queue stays short until the next round
  python3 local.py spread P B the book of perp P sits B bps either side of its mid (3 by default): a round's close
                              banded under B does not cross it, and the next round (a credit window later) tries again

Then in another terminal:  python3 run.py --local day1   or   python3 run_v3.py --local run

It is anvil with chain id 999, CoreModel.t.sol at Hyperliquid's addresses, prices of 2026-12-22, the platform from the
real Deploy.s.sol, 230 USDC and 0.4 HYPE on W1 and nothing on W2, as run.py starts on mainnet. Run `forge build` in
contracts/ first: the model is compiled from contracts/test/mainnet-run/.
"""
import json, os, shutil, signal, subprocess, sys, tempfile, threading, time, urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
CONTRACTS = os.environ.get("CONTRACTS", os.path.join(HERE, "../../../contracts"))
OUT = os.path.join(CONTRACTS, os.environ.get("FOUNDRY_OUT", "out"))
RPC, INFO = "http://127.0.0.1:8599", "http://127.0.0.1:8598"
MODEL = "0x00000000000000000000000000000000c0dEc0DE"
USDC = "0xb88339CB7199b77E23DB6E890353E22632Ba630f"
MULTICALL = "0xcA11bde05977b3631167028862bE2a173976CA11"
# anvil's published test accounts #0 - #3 and the keys of #1 and #2: worthless outside a local chain.
ADMIN, W1, W2, API = ("0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266", "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
                      "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC", "0x90F79bf6EB2c4f870365E785982E1f101E93b906")
# run_v3.py's D1, D2 and R: anvil's accounts #4 - #6, emptied so that W1 funds them as on mainnet.
V3 = {"W1": (W1, "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"),
      "D1": ("0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65", "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a"),
      "D2": ("0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc", "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba"),
      "R": ("0x976EA74026E726554dB657fA54763abd0C3a0aa9", "0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e")}
MARKETS_V3 = os.path.join(HERE, "markets_v3.json")
ENV_FILE = f"""CHAIN_ID=999
RPC={RPC}
INFO={INFO}
EXCHANGE={INFO.rsplit("/", 1)[0]}
DEPLOYMENT={HERE}/local.json
CLIENT="python3 {HERE}/local.py key"
GAS_CAP=100000000
MAX_GWEI=2
W1={W1}
W2={W2}
SIGNER_W1="--private-key 0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"
SIGNER_W2="--private-key 0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a"
K1=0x00000000000000000000000000000000000000c1
K1_KEY=0x00000000000000000000000000000000000000c1
K2=0x00000000000000000000000000000000000000c2
K2_KEY=0x00000000000000000000000000000000000000c2
TARGET=0xabababababababababababababababababababab
"""
ENV_V3 = f"""RPC={RPC}
INFO={INFO}
DEPLOYMENT={HERE}/local.json
""" + "".join(f"{who}={address}\n{who}_KEY={key}\n" for who, (address, key) in V3.items())


def rpc(method, *params, url=RPC):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    request = urllib.request.Request(url, body, {"Content-Type": "application/json", "User-Agent": "curl/8"})
    with urllib.request.urlopen(request, timeout=20) as r:
        answer = json.load(r)
    if "error" in answer:
        raise RuntimeError(f"{method}: {answer['error']}")
    return answer["result"]


def cast(*args):
    return subprocess.run(["cast", *map(str, args)], capture_output=True, text=True, check=True).stdout.strip()


def view(signature, *args, sender=ADMIN):
    raw = rpc("eth_call", {"from": sender, "to": MODEL, "data": cast("calldata", signature, *args)}, "latest")[2:]
    return [int(raw[i:i + 64], 16) for i in range(0, len(raw), 64)]


def send(to, signature, *args, sender=ADMIN):
    tx = rpc("eth_sendTransaction", {"from": sender, "to": to, "data": cast("calldata", signature, *args), "gas": hex(20_000_000)})
    while not (receipt := rpc("eth_getTransactionReceipt", tx)):
        time.sleep(0.1)
    if receipt["status"] != "0x1":
        raise RuntimeError(f"{signature} reverted")


def key(command, *args):
    """What keys.mjs does with an API key, done to the model. The key is its own address here."""
    vault, by = os.environ["VAULT"], os.environ["KEY"]
    dex = {"main": 0, "spot": 2**32 - 1, "xyz": 1}
    units = lambda x, digits: round(float(x) * 10**digits)
    if command == "steal":
        return print("refused; refused; refused")
    if command == "mode" and "FLAT_ONLY" in os.environ and view("szi(address,uint32)", vault, 159)[0]:
        sys.exit("refused: a position is open")
    if command == "lend" and "NO_LENDING" in os.environ:
        sys.exit("refused: lending")
    signature, rest = {
        "leverage": lambda a: ("apiLeverage(address,address,uint32,uint8)", a),
        "order": lambda a: ("apiOrder(address,address,uint32,bool,uint64,uint64,uint8,bool)",
                            (a[0], str(a[1] == "buy").lower(), units(a[2], 8), units(a[3], 8), 3, str("ro" in a).lower())),
        "mode": lambda a: ("apiMode(address,address,uint8)", ({"disabled": 1, "unified": 2}[a[0]],)),
        "send": lambda a: ("apiMove(address,address,uint32,uint32,uint64)", (dex[a[0]], dex[a[1]], units(a[2], 6))),
        "lend": lambda a: ("apiSupply(address,address,uint64)", (units(a[0], 6),)),
    }[command](args)
    try:
        taken = view(signature, by, vault, *rest, sender=API)
    except RuntimeError as e:
        sys.exit(f"refused: {e}")
    if taken == [0]:
        sys.exit("refused")
    send(MODEL, signature, by, vault, *rest, sender=API)
    print("ok")


def code(file, name=None):
    with open(f"{OUT}/{file}.sol/{name or file}.json") as f:
        return json.load(f)["deployedBytecode"]["object"]


def set_up():
    rpc("anvil_setCode", MODEL, code("CoreModel.t", "CoreModel"))
    for number in range(0x800, 0x814):
        rpc("anvil_setCode", f"0x{number:040x}", code("CoreModel.t", "PrecompilePort"))
    rpc("anvil_setCode", "0x" + "33" * 20, code("CoreModel.t", "CoreWriterPort"))
    rpc("anvil_setCode", "0x" + "22" * 20, code("CoreModel.t", "HypePort"))
    rpc("anvil_setCode", "0x6B9E773128f453f5c2C60935Ee2DE2CBc5390A24", code("CoreModel.t", "DepositWalletPort"))
    rpc("anvil_setCode", USDC, code("MockUSDC"))
    rpc("anvil_setCode", MULTICALL, rpc("eth_getCode", MULTICALL, "latest", url="https://rpc.hyperliquid.xyz/evm"))
    # As the runs start on mainnet: everything on W1, which funds the others (run.py needs 230 USDC and 0.4 HYPE,
    # run_v3.py 250 and 0.2).
    for who, usd in ((MODEL, 10**6), (W1, 300)):
        rpc("anvil_setStorageAt", USDC, cast("index", "address", who, 0), f"0x{usd * 10**6:064x}")
    rpc("anvil_setBalance", W1, hex(int(0.7 * 1e18)))
    for who in (W2, *(address for name, (address, _) in V3.items() if name != "W1")):
        rpc("anvil_setBalance", who, "0x0")

    send(MODEL, "setQuiet(bool)", "true")
    send(MODEL, "setGas(uint64,uint64)", 2000, 2500)
    # id, coin, size decimals, max leverage, leverage, taker fee (1e-6); oracle, mark, bid, ask as the precompiles give them
    for i, coin, lot, most, leverage, fee, *prices in (
            (0, "BTC", 5, 40, 20, 450, 448014, 447769, 447760, 447770), (1, "ETH", 4, 25, 20, 450, 145070, 144990, 144980, 144990),
            (5, "SOL", 2, 20, 20, 450, 566270, 565950, 565950, 565960), (159, "HYPE", 2, 10, 10, 450, 635027, 634640, 634630, 634640),
            (10002, "xyz:NVDA", 3, 10, 10, 900, 135390, 135390, 135420, 135430)):
        send(MODEL, "addPerp(uint32,string,uint8,uint8,uint8,uint32)", i, coin, lot, most, leverage, fee)
        send(MODEL, "setPerp(uint32,uint64,uint64,uint64,uint64)", i, *prices)
    send(MODEL, "addPair(uint64,uint64,string,uint8,uint8)", 107, 150, "HYPE", 2, 8)
    send(MODEL, "setPair(uint64,uint64,uint64,uint64)", 107, 63505500, 63505000, 63506000)
    send(MODEL, "setVaultPx(address,uint64)", "0x" + "ab" * 20, 10**6)
    markets_v3()


def markets_v3():
    """The markets of run_v3.py (markets_v3.json: the allowlist's spot pairs with their oracle perps, the main perps,
    one perp per HIP-3 dex) at the snapshot's prices, with a 3 bps half-spread. Raw perp prices have (6 - szDecimals)
    decimals, raw spot prices (8 - szDecimals)."""
    if not os.path.exists(MARKETS_V3):
        return print("no markets_v3.json: run_v3.py cannot run here (python3 run_v3.py markets)")
    snap = json.load(open(MARKETS_V3))
    perps = {p["asset"]: (coin, p["szDecimals"], 20, p["mid"], 450) for coin, p in snap["perps"].items()}
    for s in snap["spots"]:
        perps.setdefault(s["oraclePerp"], (s["oracleName"], s["oracleSzDecimals"], 5, s["oracleMid"], 450))
    for h in snap["hip3"]:
        perps[h["asset"] - 100_000] = (h["coin"], h["szDecimals"], h["maxLeverage"], h["mid"], 900)
    for i, (coin, sz, lev, mid, fee) in perps.items():
        raw = lambda px: round(px * 10 ** (6 - sz))
        send(MODEL, "addPerp(uint32,string,uint8,uint8,uint8,uint32)", i, coin, sz, lev, min(lev, 10), fee)
        send(MODEL, "setPerp(uint32,uint64,uint64,uint64,uint64)", i, raw(mid), raw(mid), raw(mid * 0.9997), raw(mid * 1.0003))
    for s in snap["spots"]:
        mid = s["mid"] or s["oracleMid"]
        raw = lambda px: round(px * 10 ** (8 - s["szDecimals"]))
        send(MODEL, "addPair(uint64,uint64,string,uint8,uint8)", s["spotIndex"], s["token"], s["pair"].split("/")[0], s["szDecimals"], s["weiDecimals"])
        send(MODEL, "setPair(uint64,uint64,uint64,uint64)", s["spotIndex"], raw(mid), raw(mid * 0.9997), raw(mid * 1.0003))
    global COINS
    COINS = {**{p["asset"]: coin for coin, p in snap["perps"].items()}, **{h["asset"]: h["coin"] for h in snap["hip3"]},
             **{10_000 + s["spotIndex"]: f"@{s['spotIndex']}" for s in snap["spots"]}}


def deploy():
    """The real script; a deployments/999.json that was there stays as it was. Its logs and its cache go to a temporary
    folder: forge would take a deploy cut off here for an unfinished one on mainnet, which has the same chain id."""
    # The script writes under DEPLOYMENTS_DIR (foundry.toml lets it write under deployments/ only): a scratch folder
    # there, removed afterwards, so the committed deployments/999.json and its neighbours are not touched. The chain id
    # is mainnet's, so the script's mainnet guards get the rehearsal answers: no builder, an EOA owner, new routers.
    # The platform settings are production's (deploy/mainnet.env), with the referrers' shares at 25%.
    scratch = f"{CONTRACTS}/deployments/local"
    shutil.rmtree(scratch, ignore_errors=True)
    try:
        with tempfile.TemporaryDirectory() as logs:
            compiled = f"{CONTRACTS}/cache/solidity-files-cache.json"
            if os.path.exists(compiled):  # saves compiling everything again
                shutil.copy(compiled, logs)
            env = {**os.environ, "FOUNDRY_BROADCAST": logs, "FOUNDRY_CACHE_PATH": logs, "OWNER": W1, "DEPLOYMENTS_DIR": "deployments/local",
                   "ALLOW_NO_BUILDER": "true", "ALLOW_EOA_OWNER": "true", "FEE_ROUTER": "0x" + "0" * 40, "ACCOUNT_FACTORY": "0x" + "0" * 40,
                   "REFERRAL_ROUTER": "0x" + "0" * 40, "ALLOWLIST": "script/allowlist/mainnet.json",
                   "CREATION_FEE": "1500000000000000", "MIN_CORE_GAS": "50000000000000000", "PLATFORM_ENTRY_FEE_PPM": "100", "PLATFORM_TRADE_FEE_BPS": "1", "PLATFORM_FEE_SHARE_BPS": "500",
                   "ACCOUNT_ENTRY_FEE_BPS": "1", "BUILDER": "0x" + "0" * 40, "BUILDER_MAX_FEE_RATE": "50",
                   "REFERRAL_CREATION_SHARE_BPS": "2500", "REFERRAL_ENTRY_SHARE_BPS": "2500", "REFERRAL_PERF_SHARE_BPS": "2500",
                   "REFERRAL_TRADE_SHARE_BPS": "2500", "REFERRAL_DURATION_DAYS": "365", "REFEREE_DISCOUNT_DAYS": "30"}
            subprocess.run(["forge", "script", "script/Deploy.s.sol", "--rpc-url", RPC, "--broadcast", "--slow", "--unlocked",
                            "--sender", W1], cwd=CONTRACTS, env=env, check=True, stdout=subprocess.DEVNULL, stdin=subprocess.DEVNULL)
        new = open(f"{scratch}/999.json").read()
    finally:
        shutil.rmtree(scratch, ignore_errors=True)
    open(f"{HERE}/local.json", "w").write(new)
    factory = json.loads(new)["factory"]
    send(factory, "setSpotMarket(uint64,uint32,bool)", 107, 159, "true", sender=W1)
    send(factory, "setHip3Dex(uint32,bool)", 1, "true", sender=W1)
    # The whole allowlist for run_v3.py, as the production factory has it.
    if os.path.exists(MARKETS_V3):
        snap = json.load(open(MARKETS_V3))
        for s in snap["spots"]:
            if s["spotIndex"] != 107:
                send(factory, "setSpotMarket(uint64,uint32,bool)", s["spotIndex"], s["oraclePerp"], "true", sender=W1)
        for h in snap["hip3"]:
            if h["dex"] != 1:
                send(factory, "setHip3Dex(uint32,bool)", h["dex"], "true", sender=W1)


def tick():
    """HyperCore after every EVM block."""
    while True:
        time.sleep(1)
        rpc("eth_sendTransaction", {"from": ADMIN, "to": MODEL, "data": cast("calldata", "endBlock()"), "gas": hex(20_000_000)})


COINS = {0: "BTC", 1: "ETH", 5: "SOL", 159: "HYPE", 110_002: "xyz:NVDA", 10_107: "@107"}


class Info(BaseHTTPRequestHandler):
    """What rehearsal.py and run_v3.py ask the info API."""

    def do_POST(self):
        asked = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if asked["type"] == "openOrders":
            answer = []
            for i in range(view("ordersCount()")[0]):
                user, asset, *_, is_open, _ = view("orders(uint256)", i)
                if is_open and user == int(asked["user"], 16):
                    answer.append({"coin": COINS.get(asset, str(asset)), "oid": i})
        elif asked["type"] == "userFills":
            answer = []  # the model keeps no fill history
        elif asked["type"] == "l2Book":
            # The best bid and ask the model fills at (`spread`), for a run that wants to compare the book with a
            # market's closing band.
            asset = next((a for a, coin in COINS.items() if coin == asked["coin"]), None)
            if asset is None or asset >= 10_000 and asset < 100_000:
                answer = {"levels": [[], []]}
            else:
                bid, ask, sz = view("book(uint32)", asset - 100_000 if asset >= 100_000 else asset)
                answer = {"levels": [[{"px": str(bid / 10 ** (6 - sz)), "sz": "1000"}], [{"px": str(ask / 10 ** (6 - sz)), "sz": "1000"}]]}
        elif asked["type"] == "vaultDetails":
            answer = {"name": "local vault", "allowDeposits": True, "isClosed": False}
        else:
            answer = {0: "default", 1: "disabled", 2: "unifiedAccount"}[view("acct(address)", asked["user"])[2]]
        body = json.dumps(answer).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def spread(perp, bps):
    """The book of `perp` (its precompile index) `bps` either side of the snapshot's mid; oracle and mark stay at it."""
    snap = json.load(open(MARKETS_V3))
    mids = {p["asset"]: (p["mid"], p["szDecimals"]) for p in snap["perps"].values()}
    mids.update({s["oraclePerp"]: (s["oracleMid"], s["oracleSzDecimals"]) for s in snap["spots"]})
    mids.update({h["asset"] - 100_000: (h["mid"], h["szDecimals"]) for h in snap["hip3"]})
    mid, sz = mids[perp]

    def raw(px):
        return round(px * 10 ** (6 - sz))

    send(MODEL, "setPerp(uint32,uint64,uint64,uint64,uint64)", perp, raw(mid), raw(mid), raw(mid * (1 - bps / 10_000)), raw(mid * (1 + bps / 10_000)))
    print(f"perp {perp}: bid and ask {bps} bps either side of {mid}")


def main():
    if sys.argv[1:2] == ["key"]:
        return key(*sys.argv[2:])
    if sys.argv[1:] == ["day"]:
        return print("moved by", rpc("evm_increaseTime", 86460), "s")
    if sys.argv[1:2] == ["depth"]:
        perp, lots = int(sys.argv[2]), int(sys.argv[3])
        send(MODEL, "setDepth(uint32,uint64)", perp, lots or 2**64 - 1)
        return print(f"perp {perp} fills at most {lots or 'any'} lots per order")
    if sys.argv[1:2] == ["spread"]:
        return spread(int(sys.argv[2]), int(sys.argv[3]))
    signal.signal(signal.SIGTERM, lambda *_: sys.exit())
    anvil = subprocess.Popen(["anvil", "--chain-id", "999", "--port", RPC.rsplit(":", 1)[1], "--silent", "--gas-limit",
                              "200000000", "--base-fee", "100000000", "--disable-code-size-limit"])
    try:
        for _ in range(50):
            time.sleep(0.2)
            if anvil.poll() is not None:
                sys.exit("anvil did not start (is another one still on the port?)")
            try:
                rpc("eth_chainId")
                break
            except OSError:
                continue
        set_up()
        deploy()
        rpc("evm_setAutomine", False)
        rpc("evm_setIntervalMining", 1)
        open(f"{HERE}/local.env", "w").write(ENV_FILE)
        open(f"{HERE}/local_v3.env", "w").write(ENV_V3)
        threading.Thread(target=tick, daemon=True).start()
        print("ready: python3 run.py --local day1  or  python3 run_v3.py --local run", flush=True)
        HTTPServer(("127.0.0.1", int(INFO.rsplit(":", 1)[1])), Info).serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        anvil.terminate()


if __name__ == "__main__":
    main()
