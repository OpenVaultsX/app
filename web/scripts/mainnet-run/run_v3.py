#!/usr/bin/env python3
"""The run on the deployed factory (docs/MAINNET_RUN.md section 10): no deploy, one funded wallet, the owner's own
keystore as the leader W1. Every vault it creates is a test vault named with TECH_PREFIX.

  python3 run_v3.py markets                       public market data into markets_v3.json (no keys, no money)
  python3 run_v3.py setup --leader NAME           D1, D2 and R as keystores in ~/.openvaults-run-v3, the run file, the
                                                  budget; prints what W1 needs
  python3 run_v3.py budget                        the money table alone
  python3 run_v3.py run --leader NAME             everything, resumable: a step that passed is skipped
  python3 run_v3.py step NAME [NAME ...]          one step or a few, in order
  python3 run_v3.py status                        what passed, the balances
  python3 run_v3.py export                        docs/mainnet-runs/<date>.md from the run file, without wallet addresses
  --local                                         against local.py (python3 local.py in another terminal first)
  --password-file PATH                            the leader keystore's password file; without it the script asks once
  --retry                                         runs the step that failed again. Only once the log has been read
  --skip MARKET[,MARKET]                          markets left out of the market loop, e.g. XMR2/USDC
  --rpc URL                                       another HyperEVM RPC (default https://rpc.hyperliquid.xyz/evm)

The leader keystore name also comes from LEADER_KEYSTORE. Nothing of the leader is written anywhere; D1, D2 and R are
fresh wallets whose keystores stay in ~/.openvaults-run-v3 (RUN_V3_HOME). The run's record is runs/<file>.json beside
this script (git-ignored): every vault, step, check, market and transaction. Everything printed also goes to run_v3.log.
"""
import collections, getpass, http.client, json, os, re, secrets, shlex, subprocess, sys, threading, time, urllib.request
from types import SimpleNamespace as Record

HERE = os.path.dirname(os.path.abspath(__file__))
CONTRACTS = os.path.normpath(os.path.join(HERE, "../../../contracts"))
ARGS = sys.argv[1:]
LOCAL = "--local" in ARGS
MARKETS_FILE = os.path.join(HERE, "markets_v3.json")
RUNS = os.path.join(HERE, "runs")
LOCAL_ENV = os.path.join(HERE, "local_v3.env")
RUN_HOME = os.path.expanduser(os.environ.get("RUN_V3_HOME", "~/.openvaults-run-v3"))
LOG = os.path.join(HERE, "run_v3.log")
EXPORTS = os.path.normpath(os.path.join(HERE, "../../../docs/mainnet-runs"))
INFO_MAINNET, RPC_MAINNET = "https://api.hyperliquid.xyz/info", "https://rpc.hyperliquid.xyz/evm"

# Naming: every vault the run creates is a test vault, told apart by this prefix (docs/MAINNET_RUN.md 10.1).
TECH_PREFIX = "_"
VAULTS = {"A": (TECH_PREFIX + "system markets", TECH_PREFIX + "SYSMKT"), "B": (TECH_PREFIX + "system withdrawals", TECH_PREFIX + "SYSWDR")}
HEADLINE = "Platform test run: a scripted check of the deployed factory, not a vault to invest in."

U = 10**6
HYPE = 10**18
USDC = "0xb88339CB7199b77E23DB6E890353E22632Ba630f"
MULTICALL = "0xcA11bde05977b3631167028862bE2a173976CA11"
ZERO = "0x" + "0" * 40
HYPE_TOKEN = 150
BPS = 10_000
IOC, GTC = 3, 2
SPOT_OFFSET, HIP3_OFFSET = 10_000, 100_000
# The vaults' parameters: performance fee 10%, no entry or close fee, drawdown stop off, close band 1%, price band 2%
# (the widest), an order up to the whole NAV (so the order cap never binds the fee check), exposure cap 3x. Vault A
# keeps the leader at least at 60% of the vault (the floor scenario), B has no floor and a 90-second lock-up.
MIN_LEADER_A, LOCKUP_B = 6000, 90
SEED = 100 * U  # the factory's minimum
# What W1 gives the others (USDC, HYPE) and what the scenario puts in: D1 30 into A then 100 into B, D2 the floor
# deposit (about 37) into A then 30 into B. The HYPE is gas.
GIVE = {"D1": (100 * U, HYPE // 100), "D2": (40 * U, HYPE // 100), "R": (0, HYPE // 100)}
RESERVE_USDC, RESERVE_HYPE = 10 * U, HYPE * 3 // 100
MAX_GWEI = 2.0
# The site's fit of what creating a vault costs (web/lib/contracts/generated/constants.ts, creationGas) and the gas a
# vault creation may take here: a small block holds 3M, the estimate is a fit.
CREATION_GAS = {"vault": 1_096_686, "perp": 39_158, "spot": 89_093, "hip3": 30_101, "dex": 21_541, "referral": 112_533}
CREATION_GAS_MAX = 2_200_000
# Event topics (keccak of the signature).
VAULT_CREATED = "0xadd56275a85d666eab60f087c890fa45e08e81e31ebfa0466557618c64e5c48b"
FEE_PAID = "0xee3a4e6cae140398291b5fd7ff2f4358d9f9679655b5e4d89931f250b9b03a3f"  # PlatformTradeFeePaid
REFERRAL_SHARES = "0x2c3640cb73b6a890cc6928ac705a96bfdf59454f9c32da63a56a4f1983bb1060"  # ReferralSharesPaid
COST_SETTLED = "0x20f3b16d867beae43a387d4ae5bf8016398007452dd82b89739db4c16709b028"  # CloseCostSettled
WITHDRAWN = "0xdbc3f302b9d77da0cd863b1d3d471b7e941fef0778396dd2d7ccd400587735af"  # Withdrawn
DISTRIBUTED = "0x60ce3cc2d133631eac66a476f14997a9fa682bd05a60dd993cf02285822d78d8"  # Distributed(address,uint256,uint256)
CREATE = "createVault((string,string,uint8,uint16,uint16,uint16,uint16,uint16,uint16,uint16,uint16,address,uint32[],uint32,uint16,uint32),uint256,bytes32)"
PLACE = "placeOrder(uint32,bool,uint64,uint64,bool,uint8,uint128)"
WITHDRAW = "withdraw(uint256,uint256,uint32[])"

REQUESTS, LOCK, SPENT = collections.deque(), threading.Lock(), []
CHECKS = []  # the current step's checks: (what, good, got)
TXS = []  # the current step's transaction hashes


class Stop(Exception):
    pass


def say(*words):
    line = " ".join(str(w) for w in words)
    print(line, flush=True)
    with open(LOG, "a") as log:
        log.write(line + "\n")


def ok(what, good, got=""):
    say("  OK  " if good else "  FAIL", what, f"({got})" if got != "" else "")
    CHECKS.append({"what": what, "ok": bool(good), "got": str(got)})
    return bool(good)


def note(what):
    say("  NOTE", what)
    CHECKS.append({"what": what, "ok": None, "got": ""})


def flag(name, default=None):
    """The value after `--name`, or `default`."""
    return ARGS[ARGS.index(name) + 1] if name in ARGS and ARGS.index(name) + 1 < len(ARGS) else default


# ---------------------------------------------------------------- reading the chain


def post(url, body):
    request = urllib.request.Request(url, json.dumps(body).encode(), {"Content-Type": "application/json", "User-Agent": "curl/8"})
    for wait in (1, 3, 10, 20, 30, 0):
        try:
            with urllib.request.urlopen(request, timeout=20) as r:
                return json.load(r)
        except (OSError, ValueError, http.client.HTTPException) as e:
            error = e
        time.sleep(wait)
    raise Stop(f"{url}: {error}")


def room(limit):
    """Fewer than `limit` requests in the last minute: the public RPC takes 100 from one address."""
    with LOCK:
        while REQUESTS and REQUESTS[0] < time.time() - 60:
            REQUESTS.popleft()
        return len(REQUESTS) < limit


def rpc(method, *params):
    while not LOCAL and not room(90):
        time.sleep(0.3)
    REQUESTS.append(time.time())
    answer = post(ENV.rpc, {"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
    if "error" in answer:
        raise Stop(f"{method}: {reason(answer['error'])}")
    return answer["result"]


ERRORS = {}


def reason(error):
    """The name of a contract's own error, looked up in the compiled ABIs (forge build in contracts/ first)."""
    data = str(error.get("data") or "")
    if len(data) < 10:
        return error
    if not ERRORS:
        folder = os.path.join(CONTRACTS, "out")
        for contract in ("OpenVault", "OpenVaultOps", "OpenVaultQueue", "OpenVaultStop", "OpenVaultHolders", "ReferralRouter",
                         "VaultFactory", "VaultProfileRegistry", "CoreOrders", "CoreValuation"):
            path = f"{folder}/{contract}.sol/{contract}.json"
            if os.path.exists(path):
                for item in json.load(open(path))["abi"]:
                    if item["type"] == "error":
                        name = f"{item['name']}({','.join(i['type'] for i in item['inputs'])})"
                        ERRORS[cast("sig", name)] = name
    name = ERRORS.get(data[:10])
    if not name:
        return error
    args = [int(data[i:i + 64], 16) for i in range(10, len(data), 64)]
    return " ".join([name, *(str(x) if x < 2**64 else hex(x) for x in args)])


def word(x):
    return f"{int(x, 16) if isinstance(x, str) else x:064x}"


def core(number, *args):
    return f"0x{number:040x}", "".join(map(word, args))


def signed(x):
    return x - (1 << 256) if x >> 255 else x


def read(calls, block="latest"):
    """One eth_call through Multicall3: every call read at the same moment. A failed one gives None."""
    items = []
    for to, data in calls:
        size = len(data) // 2
        items.append(word(to) + word(1) + word(96) + word(size) + data.ljust((size + 31) // 32 * 64, "0"))
    heads, at = "", 32 * len(items)
    for item in items:
        heads, at = heads + word(at), at + len(item) // 2
    data = "0x82ad56cb" + word(32) + word(len(items)) + heads + "".join(items)
    raw = rpc("eth_call", {"to": MULTICALL, "data": data}, block)[2:]
    w = [int(raw[i:i + 64], 16) for i in range(0, len(raw), 64)]
    out = []
    for i in range(w[1]):
        p = 2 + w[2 + i] // 32
        good, size = w[p], w[p + 2]
        out.append(w[p + 3:p + 3 + size // 32] if good and size else None)
    return out


def call(to, signature, *args, block="latest", sender=None):
    """A view's raw words."""
    tx = {"to": to, "data": cast("calldata", signature, *args)}
    if sender:
        tx["from"] = sender
    raw = rpc("eth_call", tx, block)[2:]
    return [int(raw[i:i + 64], 16) for i in range(0, len(raw), 64)]


def get(to, signature, *args, block="latest"):
    """A view that returns one word."""
    return call(to, signature, *args, block=block)[0]


def usdc(who):
    return get(USDC, "balanceOf(address)", who)


def hype(who):
    return int(rpc("eth_getBalance", who, "latest"), 16)


def shares_of(vault, who, block="latest"):
    return get(vault, "balanceOf(address)", who, block=block)


def block_number():
    return int(rpc("eth_blockNumber"), 16)


def chain_time():
    return int(rpc("eth_getBlockByNumber", "latest", False)["timestamp"], 16)


def wait_blocks(n, since=None):
    """Waits until the chain is `n` blocks past `since` (the latest block by default)."""
    target = (since if since is not None else block_number()) + n
    while block_number() < target:
        time.sleep(1)


def refusal(who, to, signature, *args, value=0):
    """The contract's answer to a call from `who`, without sending it: the error's name, or "" if it would pass."""
    try:
        rpc("eth_call", {"from": ENV.addr[who], "to": to, "data": cast("calldata", signature, *args), "value": hex(value)}, "latest")
        return ""
    except Stop as e:
        return str(e)


# ---------------------------------------------------------------- sending


def cast(*args, env=None):
    run = subprocess.run(["cast", *map(str, args)], capture_output=True, text=True, env=env)
    if run.returncode:
        raise Stop(f"cast {args[0]}: {run.stderr.strip()[:400]}")
    return run.stdout.strip()


def send(who, to, signature="", *args, value=0, quiet=False):
    """One transaction from `who`, signed with cast and waited for. NotReady from the contract (the next block, a
    closing round's wait) is tried again for up to 40 s."""
    data = [cast("calldata", signature, *args)] if signature else []
    sender = ENV.addr[who]
    tx = {"from": sender, "to": to, "data": "".join(data) or "0x", "value": hex(value)}
    name = signature.split("(")[0] or f"{value / HYPE:g} HYPE"
    for wait in [4] * 10 + [0]:
        try:
            gas = int(rpc("eth_estimateGas", tx), 16)
            break
        except Stop as e:
            if "NotReady" not in str(e) or not wait:
                raise Stop(f"{who} {name}: {e}")
            time.sleep(wait)
    if gas > ENV.gas_cap:
        raise Stop(f"{who} {name}: {gas} gas does not fit a small block")
    limit, price, tip = min(gas + max(gas // 4, 400_000), ENV.gas_cap), int(rpc("eth_gasPrice"), 16), 2 * 10**8
    flags = ["--chain", ENV.chain, "--nonce", int(rpc("eth_getTransactionCount", sender, "latest"), 16), "--value", value,
             "--gas-limit", limit, "--gas-price", 3 * price + tip, "--priority-gas-price", tip, *ENV.signer[who]]
    raw = cast("mktx", *flags, to, *data)
    hash_ = cast("keccak", raw)
    try:
        rpc("eth_sendRawTransaction", raw)
    except Stop as e:
        if "known" not in str(e):
            raise
    for _ in range(90):
        time.sleep(1)
        receipt = rpc("eth_getTransactionReceipt", hash_)
        if receipt:
            break
    else:
        raise Stop(f"{who} {name}: {hash_} is not in a block after 90 s")
    used = int(receipt["gasUsed"], 16)
    SPENT.append(used * int(receipt["effectiveGasPrice"], 16))
    receipt["block"] = int(receipt["blockNumber"], 16)
    TXS.append({"who": who, "what": name, "tx": hash_, "block": receipt["block"], "gas": used})
    if not quiet:
        say(f"  {receipt['block']}  {who} {name}: {hash_}, gas {used}")
    if receipt["status"] != "0x1":
        raise Stop(f"{who} {name} reverted: {hash_}")
    return receipt


def events(receipt, topic, address=None):
    return [e for e in receipt["logs"] if e["topics"][0] == topic and (address is None or e["address"].lower() == address.lower())]


def data_words(event):
    d = event["data"][2:]
    return [int(d[i:i + 64], 16) for i in range(0, len(d), 64)]


# ---------------------------------------------------------------- settings: chain, wallets, run file

ENV = Record(rpc=None, info=None, chain=999, gas_cap=2_900_000, signer={}, addr={}, deployment=None)
RUN = {}
RUN_FILE = None


def read_env(path):
    values = {}
    for line in open(path):
        if line[:1].isalpha():
            name, _, value = line.partition("=")
            values[name] = " ".join(shlex.split(value, comments=True))
    return values


def platform(name):
    return json.load(open(ENV.deployment))[name]


def settings(need_leader):
    """The chain and the wallets. Locally everything comes from local_v3.env (written by local.py); on mainnet the
    leader is the owner's keystore, the others are the keystores `setup` made."""
    global RUN_FILE
    os.makedirs(RUNS, exist_ok=True)
    if LOCAL:
        if not os.path.exists(LOCAL_ENV):
            sys.exit(f"{LOCAL_ENV} is missing: start local.py first")
        e = read_env(LOCAL_ENV)
        ENV.rpc, ENV.info, ENV.deployment, ENV.gas_cap = e["RPC"], e["INFO"], e["DEPLOYMENT"], 100_000_000
        if not ENV.rpc.startswith("http://127.0.0.1:"):
            sys.exit(f"--local, but RPC is {ENV.rpc}")
        for who in ("W1", "D1", "D2", "R"):
            ENV.addr[who] = e[who]
            ENV.signer[who] = ["--private-key", e[f"{who}_KEY"]]
        RUN_FILE = os.path.join(RUNS, "local-v3.json")
    else:
        ENV.rpc, ENV.info = flag("--rpc", RPC_MAINNET), INFO_MAINNET
        ENV.deployment = os.path.join(CONTRACTS, "deployments/999.json")
        runs = sorted(f for f in os.listdir(RUNS) if f.startswith("v3-") and f.endswith(".json"))
        RUN_FILE = os.path.join(RUNS, flag("--run", runs[-1] if runs else f"v3-{time.strftime('%Y%m%d')}.json"))
    if os.path.exists(RUN_FILE):
        RUN.update(json.load(open(RUN_FILE)))
    RUN.setdefault("steps", {})
    RUN.setdefault("vaults", {})
    RUN.setdefault("markets", {})
    RUN.setdefault("txs", [])
    if not LOCAL:
        if need_leader:
            leader_signer()
        for who in ("D1", "D2", "R"):
            path = os.path.join(RUN_HOME, who.lower())
            if os.path.exists(path):
                ENV.signer[who] = ["--keystore", path, "--password-file", os.path.join(RUN_HOME, "password")]
                ENV.addr[who] = RUN.get("wallets", {}).get(who) or cast("wallet", "address", *ENV.signer[who])


def leader_signer():
    """W1: the owner's Foundry keystore, by name (--leader or LEADER_KEYSTORE) or path. The password comes from
    --password-file or is asked once; it lives in this process only."""
    name = flag("--leader", os.environ.get("LEADER_KEYSTORE"))
    if not name:
        sys.exit("name the leader keystore: --leader NAME (a file of ~/.foundry/keystores) or LEADER_KEYSTORE=NAME")
    where = ["--keystore", os.path.expanduser(name)] if "/" in name else ["--account", name]
    password = flag("--password-file")
    if password:
        ENV.signer["W1"] = [*where, "--password-file", password]
    else:
        ENV.signer["W1"] = [*where, "--password", getpass.getpass(f"password of keystore {name}: ")]
    ENV.addr["W1"] = cast("wallet", "address", *ENV.signer["W1"])
    say(f"W1 is {ENV.addr['W1']} (keystore {name})")


def save():
    RUN["savedAt"] = time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime())
    json.dump(RUN, open(RUN_FILE, "w"), indent=1)


def platform_check():
    chain = int(rpc("eth_chainId"), 16)
    if chain != ENV.chain:
        raise Stop(f"RPC is chain {chain}, not {ENV.chain}")
    factory = platform("factory")
    if rpc("eth_getCode", factory, "latest") in ("0x", ""):
        raise Stop(f"no factory at {factory} ({ENV.deployment})")
    if not get(platform("referralRouter"), "isFactory(address)", factory):
        raise Stop("the ReferralRouter does not allow this factory: createVault would revert NotAllowed")
    if not get(platform("profileRegistry"), "isFactory(address)", factory):
        raise Stop("the VaultProfileRegistry does not allow this factory")
    if get(factory, "creationPaused()"):
        raise Stop("vault creation is paused on the factory")


def tools():
    if missing := [name for name in ("cast",) if not subprocess.run(["which", name], capture_output=True).returncode == 0]:
        sys.exit(f"{', '.join(missing)} not found. Foundry: export PATH=\"$HOME/.foundry/bin:$PATH\"")
    if not os.path.isdir(os.path.join(CONTRACTS, "out/OpenVault.sol")):
        sys.exit(f"run `forge build` in {CONTRACTS} first (the error names come from its ABIs)")


# ---------------------------------------------------------------- markets

MARKETS = {}  # label -> Market
SNAP = {}
SKIP = set(filter(None, (flag("--skip") or "").split(",")))


def markets_snapshot():
    """markets_v3.json from the public info API: the allowlist's spot pairs with their tokens' decimals and oracle
    perps, the four main perps, and the most traded perp of each allowed HIP-3 dex. Public data only."""
    allow = json.load(open(os.path.join(CONTRACTS, "script/allowlist/mainnet.json")))
    info = lambda body: post(INFO_MAINNET, body)
    spot_meta, meta, mids = info({"type": "spotMeta"}), info({"type": "meta"}), info({"type": "allMids"})
    tokens = {t["index"]: t for t in spot_meta["tokens"]}
    pairs = {u["index"]: u for u in spot_meta["universe"]}
    perp_meta = {i: p for i, p in enumerate(meta["universe"])}
    perps = {}
    for coin in ("BTC", "ETH", "SOL", "HYPE"):
        i = next(i for i, p in perp_meta.items() if p["name"] == coin)
        perps[coin] = {"asset": i, "szDecimals": perp_meta[i]["szDecimals"], "mid": float(mids[coin])}
    spots = []
    for s in allow["spots"]:
        pair, token, oracle = pairs[s["spotIndex"]], tokens[pairs[s["spotIndex"]]["tokens"][0]], perp_meta[s["oraclePerp"]]
        mid = mids.get(pair["name"]) or mids.get(token["name"])
        spots.append({"pair": s["pair"], "spotIndex": s["spotIndex"], "token": token["index"], "szDecimals": token["szDecimals"],
                      "weiDecimals": token["weiDecimals"], "oraclePerp": s["oraclePerp"], "oracleName": oracle["name"],
                      "oracleSzDecimals": oracle["szDecimals"], "mid": float(mid) if mid else None,
                      "oracleMid": float(mids[oracle["name"]])})
    dexes = info({"type": "perpDexs"})
    hip3 = []
    for d in allow["hip3Dexes"]:
        name = dexes[d["dex"]]["name"]
        universe, ctxs = info({"type": "metaAndAssetCtxs", "dex": name})
        best = max((float(c["dayNtlVlm"]), i, u, c) for i, (u, c) in enumerate(zip(universe["universe"], ctxs)) if not u.get("isDelisted"))
        volume, i, u, c = best
        hip3.append({"dex": d["dex"], "name": name, "index": i, "asset": HIP3_OFFSET + d["dex"] * 10_000 + i, "coin": u["name"],
                     "szDecimals": u["szDecimals"], "maxLeverage": u["maxLeverage"], "mid": float(c["markPx"]),
                     "oracle": float(c["oraclePx"]), "dayVolumeUsd": round(volume)})
    snapshot = {"takenAt": time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime()), "hypeUsd": float(mids["HYPE"]), "perps": perps,
                "spots": spots, "hip3": hip3}
    json.dump(snapshot, open(MARKETS_FILE, "w"), indent=1)
    print(f"{MARKETS_FILE}: {len(spots)} spot pairs, {len(perps)} perps, HIP-3 {', '.join(h['coin'] for h in hip3)}")


def load_markets():
    if not os.path.exists(MARKETS_FILE):
        sys.exit(f"{MARKETS_FILE} is missing: python3 run_v3.py markets")
    snap = json.load(open(MARKETS_FILE))
    SNAP.update(snap)
    for coin, p in snap["perps"].items():
        MARKETS[coin] = Record(kind="perp", label=coin, asset=p["asset"], pid=p["asset"], sz=p["szDecimals"], dex=0, max_dec=6 - p["szDecimals"])
    for s in snap["spots"]:
        MARKETS[s["pair"]] = Record(kind="spot", label=s["pair"], asset=SPOT_OFFSET + s["spotIndex"], spot=s["spotIndex"], token=s["token"],
                                    sz=s["szDecimals"], wei=s["weiDecimals"], oracle=s["oraclePerp"], oracle_sz=s["oracleSzDecimals"],
                                    coin=f"@{s['spotIndex']}", max_dec=8 - s["szDecimals"])
    for h in snap["hip3"]:
        MARKETS[h["coin"]] = Record(kind="hip3", label=h["coin"], asset=h["asset"], pid=h["asset"] - HIP3_OFFSET, sz=h["szDecimals"],
                                    dex=h["dex"], dex_name=h["name"], max_dec=6 - h["szDecimals"])
    return snap


def creation_gas(markets, referral=True):
    kinds = collections.Counter(m.kind for m in markets)
    dexes = len({m.dex for m in markets if m.kind == "hip3"})
    g = CREATION_GAS
    return g["vault"] + kinds["perp"] * g["perp"] + kinds["spot"] * g["spot"] + kinds["hip3"] * g["hip3"] + dexes * g["dex"] + (g["referral"] if referral else 0)


def partition():
    """The allowlisted markets over the two vaults so that each creation fits a small block by the site's gas fit: A
    takes the HIP-3 perps and as many spot pairs as fit (HYPE/USDC first: the scenarios on A use it), B the four perps
    and the rest."""
    spots = sorted((m for m in MARKETS.values() if m.kind == "spot"), key=lambda m: (m.label != "HYPE/USDC", m.label))
    a = [m for m in MARKETS.values() if m.kind == "hip3"]
    while spots and creation_gas(a + spots[:1]) <= CREATION_GAS_MAX:
        a.append(spots.pop(0))
    b = [m for m in MARKETS.values() if m.kind == "perp"] + spots
    if creation_gas(b) > CREATION_GAS_MAX:
        raise Stop(f"vault B's creation would take {creation_gas(b)} gas: too many markets for two vaults")
    return {"A": a, "B": b}


def vault_markets(part):
    return [MARKETS[label] for label in RUN["vaults"][part]["markets"]]


def first_spot(part, prefer=("HYPE/USDC", "UBTC/USDC", "UETH/USDC", "USOL/USDC")):
    spots = [m for m in vault_markets(part) if m.kind == "spot"]
    return next((m for m in spots if m.label in prefer), spots[0])


def first_hip3(part):
    return next(m for m in vault_markets(part) if m.kind == "hip3")


# ---------------------------------------------------------------- prices and sizes


def prices(m):
    """Oracle and mark (perps) or oracle perp and spot mid (spot pairs), 1e8 × the human price."""
    if m.kind == "spot":
        oracle, spot = (r[0] for r in read([core(0x807, m.oracle), core(0x808, m.spot)]))
        return oracle * 10 ** (2 + m.oracle_sz), spot * 10**m.sz
    mark, oracle = (r[0] for r in read([core(0x806, m.pid), core(0x807, m.pid)]))
    return oracle * 10 ** (2 + m.sz), mark * 10 ** (2 + m.sz)


def tick(px, max_dec, up=False):
    """A price HyperCore takes: at most `max_dec` decimals and 5 significant figures (whole numbers always)."""
    unit = 10 ** (8 - max_dec)
    while px // unit >= 100_000 and unit < 10**8:
        unit *= 10
    return -(-px // unit) * unit if up else px // unit * unit


def limit_px(m, buy, pct=None):
    """The limit of a market order on `m` that fills at the book's price: `pct` past the reference price on the
    taking side (default 1.5% for spot, 0.7% for perps; the band is 2%). Spot orders are banded by the oracle perp."""
    oracle, mark = prices(m)
    base = mark if m.kind == "hip3" else oracle
    pct = pct if pct is not None else (1.5 if m.kind == "spot" else 0.7)
    px = base * (10_000 + int(pct * 100) * (1 if buy else -1)) // 10_000
    return tick(px, m.max_dec, up=not buy)


def lot_value(m):
    """USD of one lot (10^-szDecimals of the coin) at the reference price."""
    oracle, other = prices(m)
    return (other if m.kind != "spot" else oracle) / 1e8 / 10**m.sz


def size_lots(m, usd):
    return max(1, -(-int(usd * 10**6) // int(lot_value(m) * 10**6)))


def lots_e8(m, lots):
    return lots * 10 ** (8 - m.sz)


def spot_lots_to_buy(m, usd=11.0, sell_back=True):
    """Lots to buy so that the whole lots left after HyperCore's taker fee (taken in the token) still sell back above
    the 10 USD minimum: one lot more than the sale needs."""
    lv = lot_value(m)
    n = -(-int(usd * 10**6) // int(lv * 10**6))
    if sell_back:
        n = max(n, -(-int(10.5 * 10**6) // int(lv * 10**6)) + 1)
    return n


# ---------------------------------------------------------------- the vault's state


def V(part):
    v = RUN["vaults"].get(part)
    if not v or not v.get("address"):
        raise Stop(f"vault {part} does not exist yet")
    return v["address"]


def nav(vault, block="latest"):
    return signed(get(vault, "netAssets()", block=block))


def quotes(vault, block="latest"):
    """(deposit price, withdrawal price), 1e18 per USDC."""
    w = call(vault, "quotePrices()", block=block)
    return w[0], w[1]


def supply(vault, block="latest"):
    return get(vault, "totalSupply()", block=block)


def spot_balance(vault, token):
    """(total, hold) of a token on the vault's spot account, in the token's wei units (USDC: 1e8)."""
    r = read([core(0x801, vault, token)])[0]
    return r[0], r[1]


def spot_usdc(vault):
    return spot_balance(vault, 0)[0] // 100


def position(vault, m):
    """Signed size in lots of perp `m`."""
    return signed(read([core(0x800, vault, m.pid)])[0][0])


def dex_value(vault, dex):
    """(account value, notional) of a perp dex, 6 decimals."""
    r = read([core(0x80F, dex, vault)])[0]
    return signed(r[0]), r[2]


def holders_shares(vault, block="latest"):
    who = {"W1": ENV.addr["W1"], "D1": ENV.addr["D1"], "D2": ENV.addr["D2"], "R": ENV.addr["R"], "FeeRouter": platform("feeRouter")}
    r = read([(vault, "70a08231" + word(a)) for a in who.values()], block)
    return {name: x[0] for name, x in zip(who, r)}


def poll(what, test, seconds=24, every=2):
    """Reads until `test()` is true, up to `seconds`. Returns its last value (falsy if it never held)."""
    for _ in range(max(1, seconds // every)):
        value = test()
        if value:
            return value
        time.sleep(every)
    return test()


# ---------------------------------------------------------------- orders and the trading fee

TUNABLES = {}


def tunables():
    if not TUNABLES:
        w = call(platform("factory"), "tunables()")
        TUNABLES.update(minWithdrawal=w[0], takerFeeBps=w[1], closeSlippageCapBps=w[2], closeRetryDelay=w[3], coreCreditBlocks=w[5], tradeFeeBps=w[6])
        TUNABLES["tradeShareBps"] = call(platform("factory"), "referralShares()")[3]
    return TUNABLES


def order(part, m, buy, lots, px, *, reduce_only=False, tif=IOC, cloid=0, fee_check=True, label=None):
    """W1 places an order on vault `part`'s market `m` and the trading fee is checked against the contract's rule:
    an IOC pays min(notional, cap) × rate × the leader's share, in the leader's shares at the withdrawal price, to
    the FeeRouter and the leader referrer (their `tradeBps`); a resting order pays nothing; a closing order the
    leader cannot pay for pays nothing. Returns a record of what moved."""
    vault, t = V(part), tunables()
    sz = lots_e8(m, lots)
    notional = sz * px // 10**10
    before = holders_shares(vault)
    s, n, (dp, wp) = supply(vault), nav(vault), quotes(vault)
    cap = max(n, 0) * get(vault, "maxOrderNotionalBps()") // BPS
    leader_locked = chain_time() < get(vault, "lockedUntil(address)", ENV.addr["W1"])
    referrer_on = chain_time() < get(vault, "leaderReferrerUntil()") and int(get(vault, "leaderReferrer()")) == int(ENV.addr["R"], 16)
    closing = reduce_only if m.kind != "spot" else not buy
    # A buy that activates a spot pair makes the token the vault already holds (HYPE kept for HyperCore gas) part of
    # the NAV in the same call: the fee's shares are then priced on the NAV before it joined, less what is unsellable
    # of it after (CoreValuation.quoteSkew), so the leader gives a few more shares, and the deposit price moves.
    joins = m.kind == "spot" and buy and not call(vault, "activeMarkets(uint32)", m.asset)[1] and spot_balance(vault, m.token)[0] > 0
    say(f"  {label or ''}{'buy' if buy else 'sell'} {lots} lots of {m.label} at {px / 1e8:g} ({notional / U:.2f} USD){' reduce-only' if reduce_only else ''}{' GTC' if tif == GTC else ''}")
    receipt = send("W1", vault, PLACE, m.asset, str(buy).lower(), px, sz, str(reduce_only).lower(), tif, cloid)
    fee_events, ref_events = events(receipt, FEE_PAID, vault), events(receipt, REFERRAL_SHARES, vault)
    fee = data_words(fee_events[0])[1] if fee_events else 0
    platform_shares = data_words(fee_events[0])[3] if fee_events else 0
    referral_shares = data_words(ref_events[0])[0] if ref_events else 0
    rec = {"market": m.label, "side": "buy" if buy else "sell", "lots": lots, "px": px / 1e8, "notional": notional / U, "tif": tif,
           "reduceOnly": reduce_only, "fee": fee / U, "sharesToFeeRouter": platform_shares / 1e18, "sharesToReferrer": referral_shares / 1e18,
           "tx": receipt["transactionHash"], "block": receipt["block"], "joinedUsd": token_value(vault, m)[0] / U if joins else 0}
    if not fee_check:
        return rec
    after = holders_shares(vault)
    moved = before["W1"] - after["W1"]
    if tif != IOC:
        ok(f"{m.label}: a resting order pays no trading fee", not fee_events and moved == 0 and after["FeeRouter"] == before["FeeRouter"])
        return rec
    expected = min(notional, cap) * t["tradeFeeBps"] * before["W1"] // (BPS * s)
    if closing and not fee_events:
        # Either the leader could not pay (at the floor) or the fee rounds to nothing.
        ok(f"{m.label}: a closing order the leader cannot pay for pays nothing", moved == 0 and after["FeeRouter"] == before["FeeRouter"], f"expected fee {expected / U:.6f}")
        return rec
    binds = notional > cap
    close_enough = abs(fee - expected) <= (expected // 200 + 1 if binds else 0)
    ok(f"{m.label}: trading fee = min(notional, cap) × {t['tradeFeeBps']} bps × leader share", bool(fee_events) and close_enough,
       f"{fee / U:.6f} USDC, expected {expected / U:.6f}{' (cap binds)' if binds else ''}")
    total = platform_shares + referral_shares
    ok(f"{m.label}: the fee's shares left W1 for the FeeRouter and R only", moved == total and after["FeeRouter"] - before["FeeRouter"] == platform_shares
       and after["R"] - before["R"] == referral_shares and after["D1"] == before["D1"] and after["D2"] == before["D2"],
       f"W1 -{moved / 1e18:.9f}, FeeRouter +{platform_shares / 1e18:.9f}, R +{referral_shares / 1e18:.9f}")
    want_ref = 0 if leader_locked or not referrer_on else total * t["tradeShareBps"] // BPS
    ok(f"{m.label}: R's part is {t['tradeShareBps']} bps of the fee's shares", referral_shares == want_ref, f"{referral_shares / 1e18:.9f}")
    worth = total * wp // 10**30
    ok(f"{m.label}: the supply is unchanged", supply(vault) == s)
    if joins:
        note(f"{m.label}: the order activated the pair and the vault's own {spot_balance(vault, m.token)[0] / 10**m.wei:g} {m.label.split('/')[0]} "
             f"({rec['joinedUsd']:.4f} USD) joined the NAV; the fee's shares are worth {worth / U:.6f} for a fee of {fee / U:.6f} "
             f"(priced on the NAV before it joined, less its unsellable part); the quotes moved with it")
        return rec
    ok(f"{m.label}: the shares are worth the fee at the withdrawal price", abs(worth - fee) <= max(2, fee // 500), f"{worth / U:.6f} for {fee / U:.6f}")
    price_unchanged(vault, receipt["block"], (dp, wp), m.label)
    return rec


def price_unchanged(vault, block, before, label):
    """The holders' prices the order's block left: read at that block (the fee moved shares, nothing else), with a
    small tolerance when the RPC cannot answer for a past block (HyperCore meanwhile)."""
    try:
        dp, wp = quotes(vault, hex(block))
        ok(f"{label}: deposit and withdrawal prices unchanged to the unit in the order's block", (dp, wp) == before, f"{dp / 1e18:.9f}/{wp / 1e18:.9f}")
    except Stop:
        dp, wp = quotes(vault)
        ok(f"{label}: deposit and withdrawal prices within 0.05%", abs(dp / before[0] - 1) < 5e-4 and abs(wp / before[1] - 1) < 5e-4,
           f"{dp / 1e18:.9f}/{wp / 1e18:.9f} (the RPC gave no past block)")


# ---------------------------------------------------------------- money moves


def approve_and_deposit(who, part, amount, code=None, max_price=None):
    vault = V(part)
    # Vault A paid the depositors back a little less than they put in (fees, the dust left out): W1 tops them up.
    if (short := amount - usdc(ENV.addr[who])) > 0:
        send("W1", USDC, "transfer(address,uint256)", ENV.addr[who], short)
    send(who, USDC, "approve(address,uint256)", vault, amount)
    most = max_price or get(vault, "sharePrice()") * 101 // 100
    if code:
        return send(who, vault, "deposit(uint256,uint256,bytes32)", amount, most, code)
    return send(who, vault, "deposit(uint256,uint256)", amount, most)


def shares_for(vault, usd):
    return usd * 10**30 // get(vault, "sharePrice()") + 1


def records(vault):
    count = get(vault, "nextWithdrawalId()")
    return [(bool(r[2]), r[6]) for r in read([(vault, "835fc6ca" + word(i)) for i in range(count)])] if count else []


def withdraw(who, part, shares, by="R"):
    """`who` withdraws `shares`; `by` calls processWithdrawal until every record is paid (a refund of a closing cost
    is a record of its own). Returns what was received, the rounds of closes and the measured cost."""
    vault = V(part)
    before, first = usdc(ENV.addr[who]), len(records(vault))
    # The least it accepts: its shares at the withdrawal price less 10%, room for the closing cost held back.
    least = shares * quotes(vault)[1] // 10**30 * 90 // 100
    receipt = send(who, vault, WITHDRAW, shares, least, "[]")
    id_ = int(events(receipt, WITHDRAWN, vault)[0]["topics"][1], 16)
    held = get(vault, "totalHeld()")
    r = Record(id=id_, held=held, cost=None, calls=0, rounds=0)
    for _ in range(30):
        left = [i for i, (paid, _) in enumerate(records(vault)) if not paid]
        if not left:
            break
        time.sleep(2)
        for i in left:
            for e in events(send(by, vault, "processWithdrawal(uint256,uint32[])", i, "[]"), COST_SETTLED, vault):
                r.cost = (r.cost or 0) + data_words(e)[0]
            r.calls += 1
    owed = records(vault)
    r.rounds = call(vault, "withdrawal(uint256)", id_)[11]
    r.received = usdc(ENV.addr[who]) - before
    ok("every withdrawal record paid", all(paid for paid, _ in owed), f"{r.calls} calls of processWithdrawal, {r.rounds} closing rounds")
    ok("received exactly what the records owe", r.received == sum(usd for _, usd in owed[first:]), f"{r.received / U:.6f} USDC")
    return r


def resting(vault):
    """HyperCore ids of the vault's resting orders, by coin."""
    return {o["coin"]: o["oid"] for o in post(ENV.info, {"type": "openOrders", "user": vault})}


def ensure_spot_usdc(part, need):
    """USDC on the vault's spot account at least `need` (6 decimals): moved from the perp margin."""
    vault = V(part)
    have = spot_usdc(vault)
    if have >= need:
        return
    send("W1", vault, "moveUsdc(uint64,bool)", need - have + U, "false")
    if not poll("spot USDC", lambda: spot_usdc(vault) >= need):
        raise Stop(f"USDC did not reach the spot account ({spot_usdc(vault) / U:.4f} of {need / U:.2f})")


def sellable_lots(vault, m):
    total, _ = spot_balance(vault, m.token)
    return total // 10 ** (m.wei - m.sz), total


def token_value(vault, m):
    """(value of the whole balance, value of its whole lots) at the oracle, 6 decimals."""
    lots, total = sellable_lots(vault, m)
    oracle, _ = prices(m)
    return total * oracle // 10 ** (m.wei + 2), lots * oracle // 10 ** (m.sz + 2)


def fills(vault, coin, n=2):
    """The vault's latest fills on `coin` from the info API (empty when the API has none, as locally)."""
    try:
        got = post(ENV.info, {"type": "userFills", "user": vault})
        return [f for f in got if f["coin"] == coin][:n]
    except (Stop, TypeError, KeyError):
        return []


# ---------------------------------------------------------------- steps


def fund():
    "W1 gives D1, D2 and R their USDC and gas, once it has enough for the whole run"
    need_usdc, need_hype = budget(quiet=True)
    have_usdc, have_hype = usdc(ENV.addr["W1"]), hype(ENV.addr["W1"])
    if "start" not in RUN:
        RUN["start"] = {"usdc": have_usdc, "hype": have_hype}
    for who, (u, h) in GIVE.items():
        need_usdc -= min(u, usdc(ENV.addr[who]))
        need_hype -= min(h, hype(ENV.addr[who]))
    if have_usdc < need_usdc or have_hype < need_hype:
        raise Stop(f"W1 {ENV.addr['W1']} has {have_usdc / U:.2f} USDC and {have_hype / HYPE:.4f} HYPE on HyperEVM; it needs "
                   f"{need_usdc / U:.0f} USDC and {need_hype / HYPE:.3f} HYPE more. Nothing was sent")
    for who, (u, h) in GIVE.items():
        if (lack := u - usdc(ENV.addr[who])) > 0:
            send("W1", USDC, "transfer(address,uint256)", ENV.addr[who], lack)
        if (lack := h - hype(ENV.addr[who])) > 0:
            send("W1", ENV.addr[who], value=lack)
    balances()
    return True


def referral():
    "R registers a referral code"
    router = platform("referralRouter")
    key = f"0x{get(router, 'codeOf(address)', ENV.addr['R']):064x}"
    if int(key, 16) == 0:
        code = RUN.get("code") or f"ovrun-{secrets.token_hex(3)}"
        send("R", router, "register(string)", code)
        key = f"0x{get(router, 'codeOf(address)', ENV.addr['R']):064x}"
    else:
        code = bytes.fromhex(key[2:]).rstrip(b"\0").decode()
    RUN["code"], RUN["codeKey"] = code, key
    ok(f"R owns the code {code}", get(router, "codeOwner(bytes32)", key) == int(ENV.addr["R"], 16))
    return True


def create(part, markets, code, min_leader, lockup):
    """W1 creates vault `part` (strict), activates it and writes its profile."""
    factory, router, fee_router = platform("factory"), platform("referralRouter"), platform("feeRouter")
    name, symbol = VAULTS[part]
    fee, core_gas = get(factory, "creationFee()"), get(factory, "minCoreGas()")
    creation_bps = call(factory, "referralShares()")[0]
    r_hype, fr_hype = get(router, "hypeBalance(address)", ENV.addr["R"]), hype(fee_router)
    params = f"({name},{symbol},1,1000,0,0,{min_leader},10000,100,200,10000,{ZERO},{json.dumps([m.asset for m in markets])},{lockup},0,30000)"
    say(f"  {name}: {len(markets)} markets, estimated creation gas {creation_gas(markets):,}")
    send("W1", USDC, "approve(address,uint256)", factory, SEED)
    receipt = send("W1", factory, CREATE, params, SEED, code or "0x" + "0" * 64, value=fee + core_gas)
    vault = next("0x" + e["topics"][1][-40:] for e in events(receipt, VAULT_CREATED, factory))
    RUN["vaults"][part] = {"name": name, "address": vault, "markets": [m.label for m in markets], "createdAt": receipt["block"],
                           "tx": receipt["transactionHash"], "gas": next(t["gas"] for t in TXS if t["tx"] == receipt["transactionHash"])}
    save()
    say(f"  vault {part} {vault}, creation gas {RUN['vaults'][part]['gas']:,}")
    ok("the leader referrer is R", get(vault, "leaderReferrer()") == int(ENV.addr["R"], 16))
    until = get(vault, "leaderReferrerUntil()")
    ok("the leader referrer's binding is the router's", until == call(router, "referralOf(address)", ENV.addr["W1"])[1] and until > chain_time(), until)
    part_hype = fee * creation_bps // BPS
    ok(f"R is credited {creation_bps} bps of the creation fee on the router", get(router, "hypeBalance(address)", ENV.addr["R"]) - r_hype == part_hype, f"{part_hype / HYPE:g} HYPE")
    ok("the FeeRouter got the rest of the creation fee", hype(fee_router) - fr_hype == fee - part_hype)
    # Activation: the vault's HyperCore account exists once the seed has landed; anyone's call activates it.
    time.sleep(5)
    if not poll("activation", lambda: not refusal("D1", vault, "activate()"), 30):
        answer = refusal("D1", vault, "activate()")
        if "AlreadyActivated" not in answer:
            raise Stop(f"the vault cannot be activated: {answer}")
    else:
        send("D1", vault, "activate()")
    value, _ = dex_value(vault, 0)
    ok("the whole seed is perp margin", poll("seed", lambda: dex_value(vault, 0)[0] == SEED, 20), f"{dex_value(vault, 0)[0] / U:.2f}")
    ok("HYPE left on HyperCore for transfers", spot_balance(vault, HYPE_TOKEN)[0] > 10**6, f"{spot_balance(vault, HYPE_TOKEN)[0] / 1e8:.4f}")
    ok("share price 1 at the start", get(vault, "sharePrice()") == 10**18, get(vault, "sharePrice()") / 1e18)
    registry = platform("profileRegistry")
    key = lambda s: "0x" + s.encode().hex().ljust(64, "0")
    entries = f"[({key('name')},0x{name.encode().hex()}),({key('headline')},0x{HEADLINE.encode().hex()})]"
    send("W1", registry, "set(address,(bytes32,bytes)[])", vault, entries)
    got = rpc("eth_call", {"to": registry, "data": cast("calldata", "get(address,bytes32)", vault, key("headline"))}, "latest")
    ok("the profile headline is in the VaultProfileRegistry", HEADLINE.encode().hex() in got)
    return vault


def createA():
    "W1 creates vault A with R's code: the HIP-3 perps and the spot pairs that fit a small block"
    create("A", partition()["A"], RUN["codeKey"], MIN_LEADER_A, 0)
    return True


def depositsA():
    "D1 deposits 30 without a code, D2 with R's code exactly up to the leader's floor"
    vault, fee_router, router = V("A"), platform("feeRouter"), platform("referralRouter")
    ppm = get(vault, "platformEntryFeePpm()")
    fr, r_usdc, price = usdc(fee_router), get(router, "usdcBalance(address)", ENV.addr["R"]), get(vault, "sharePrice()")
    approve_and_deposit("D1", "A", 30 * U)
    ok("D1's deposit left the share price unchanged", abs(get(vault, "sharePrice()") / price - 1) < 1e-9, get(vault, "sharePrice()") / 1e18)
    fee = 30 * U * ppm // 10**6
    ok(f"the platform got D1's entry fee ({ppm} ppm)", usdc(fee_router) - fr == fee, f"{fee / U:.6f} USDC")
    ok("R got nothing from D1's fee (D1 has no referrer)", get(router, "usdcBalance(address)", ENV.addr["R"]) == r_usdc)
    ok("D1 has no referrer", get(router, "referrerOf(address)", ENV.addr["D1"]) == 0)
    # D2's deposit, with the code, is sized to the unit so that W1 lands on its floor (MIN_LEADER_A of the supply):
    # shares = d × supply / NAV and W1 × BPS >= (supply + shares) × floor must still hold.
    time.sleep(4)
    fr = usdc(fee_router)
    s, l, n = supply(vault), shares_of(vault, ENV.addr["W1"]), nav(vault) + get(vault, "totalHeld()")
    most = l * BPS // MIN_LEADER_A - s
    d = most * n // s
    while d * s // n > most:
        d -= 1
    want = d * s // n
    say(f"  D2 deposits {d / U:.6f} USDC for {want / 1e18:.9f} shares: W1 at {l / (s + want) * 100:.6f}% of the vault")
    approve_and_deposit("D2", "A", d, RUN["codeKey"])
    ok("D2's referrer is R", get(router, "referrerOf(address)", ENV.addr["D2"]) == int(ENV.addr["R"], 16))
    until = call(router, "referralOf(address)", ENV.addr["D2"])[2]
    ok("D2 pays no platform entry fee for the referee discount", until > chain_time() and usdc(fee_router) == fr, f"discount until {until}")
    ok("R got nothing from D2's deposit (the fee was waived)", get(router, "usdcBalance(address)", ENV.addr["R"]) == r_usdc)
    ok("D2's shares are the deposit at the price, no fee off", shares_of(vault, ENV.addr["D2"]) == want, f"{shares_of(vault, ENV.addr['D2']) / 1e18:.9f}")
    s2 = supply(vault)
    free = l - -(-s2 * MIN_LEADER_A // BPS)
    ok("W1 is at its floor", 0 <= free < 10**13, f"{free / 1e18:.12f} shares free")
    RUN["vaults"]["A"]["depositBlockD2"] = block_number()
    # D2's shares wait coreCreditBlocks after the deposit (the lock-up comes first on vault B).
    answer = refusal("D2", vault, WITHDRAW, shares_for(vault, 16 * U), 0, "[]")
    ok("a withdrawal within coreCreditBlocks of the deposit waits (NotReady)", "NotReady" in answer, answer[:60])
    return True


def floor():
    "At the floor: an opening order is refused, a reduce-only order pays nothing, D2 then withdraws 16"
    vault, m, h = V("A"), first_spot("A"), first_hip3("A")
    px = limit_px(m, True)
    answer = refusal("W1", vault, PLACE, m.asset, "true", px, lots_e8(m, spot_lots_to_buy(m)), "false", IOC, 0)
    ok("an opening market order at the floor reverts LeaderStakeTooLow", "LeaderStakeTooLow" in answer, answer[:80])
    before = holders_shares(vault)
    order("A", h, False, size_lots(h, 12), limit_px(h, False), reduce_only=True, label="attack at the floor: ")
    ok("the reduce-only order with no position left every holder's shares as they were", holders_shares(vault) == before)
    ok("HyperCore opened nothing", poll("flat", lambda: position(vault, h) == 0, 8) is not None and position(vault, h) == 0)
    wait_blocks(tunables()["coreCreditBlocks"] + 1, RUN["vaults"]["A"]["depositBlockD2"])
    r = withdraw("D2", "A", shares_for(vault, 16 * U), "W1")
    ok("D2 received 16 USDC from a vault without positions", abs(r.received - 16 * U) < U // 100, f"{r.received / U:.6f}")
    s, l = supply(vault), shares_of(vault, ENV.addr["W1"])
    ok("W1 is above its floor again", l * BPS > s * MIN_LEADER_A + 10**18, f"{l / s * 100:.3f}%")
    return True


def prices_step():
    "Orders the contract refuses, and the ones it sends but HyperCore cannot fill"
    vault, m, h = V("A"), first_spot("A"), first_hip3("A")
    oracle, _ = prices(m)
    band = get(vault, "priceBandBps()")
    px = tick(oracle * (BPS + band + 100) // BPS, m.max_dec, up=True)
    answer = refusal("W1", vault, PLACE, m.asset, "true", px, lots_e8(m, spot_lots_to_buy(m)), "false", IOC, 0)
    ok(f"a buy {(band + 100) / 100:g}% above the oracle reverts PriceOutOfBand", "PriceOutOfBand" in answer, answer[:60])
    n = nav(vault)
    too_many = size_lots(m, n / U * 1.5)
    answer = refusal("W1", vault, PLACE, m.asset, "true", limit_px(m, True), lots_e8(m, too_many), "false", IOC, 0)
    ok("an order above the order cap reverts OrderTooLarge", "OrderTooLarge" in answer, answer[:60])
    # The reviewer's attack: a reduce-only market order far above the cap, with no position. HyperCore refuses it;
    # the leader pays their share of one capped fee, nobody else anything.
    before = holders_shares(vault)
    rec = order("A", h, False, size_lots(h, n / U * 2), limit_px(h, False), reduce_only=True, label="attack above the floor: ")
    after = holders_shares(vault)
    ok("the attack cost the depositors nothing: D1 and D2 hold the same shares, R only gained", all(after[w] == before[w] for w in ("D1", "D2")) and after["R"] >= before["R"])
    cap_fee = n * tunables()["tradeFeeBps"] * before["W1"] // (BPS * supply(vault))
    ok("W1 paid at most its share of one capped fee", round(rec["fee"] * U) <= cap_fee + 1, f"{rec['fee']:.6f} of at most {cap_fee / U:.6f} USDC")
    ok("HyperCore opened nothing", poll("flat", lambda: position(vault, h) == 0, 8) is not None and position(vault, h) == 0)
    # An IOC inside the band that cannot cross the book: nothing fills, the fee is paid all the same.
    ensure_spot_usdc("A", 12 * U)
    lots, (total0, _) = spot_lots_to_buy(m), spot_balance(vault, m.token)
    n0 = nav(vault)
    rec = order("A", m, True, lots, limit_px(m, True, -1.5), label="cannot fill: ")
    time.sleep(6)
    ok("the IOC under the bid filled nothing", spot_balance(vault, m.token)[0] == total0)
    joined = round(rec["joinedUsd"] * U)
    ok("the NAV is unchanged" + (" but for the token balance that joined it" if joined else ""), abs(nav(vault) - n0 - joined) <= U // 100, f"{(nav(vault) - n0) / U:+.6f}")
    return True


def market_check(what, good, got=""):
    """A market's own result: a miss is noted, not a failure of the step (the run goes on; the table shows it)."""
    if good:
        ok(what, True, got)
    else:
        note(f"FAILED {what} ({got})")


def round_trip(part, m, band_edge=False):
    """Buys about 11 USD of market `m` on vault `part`, checks the fill and the NAV, sells it back. Records it all."""
    vault = V(part)
    rec = {"market": m.label, "kind": m.kind, "filled": False, "closed": False, "navChange": None, "fills": [], "orders": []}
    n0 = nav(vault)
    oracle, other = prices(m)
    if m.kind == "spot":
        lots = spot_lots_to_buy(m)
        ensure_spot_usdc(part, int(lots * lot_value(m) * U) + 2 * U)
        before_lots, _ = sellable_lots(vault, m)
        px = tick(oracle * (BPS + get(vault, "priceBandBps()")) // BPS, m.max_dec) if band_edge else limit_px(m, True)
        rec["orders"].append(order(part, m, True, lots, px, label="band edge: " if band_edge else ""))
        # HyperCore takes the taker fee in the token: a few lots short of the size is a whole fill.
        got = poll("fill", lambda: sellable_lots(vault, m)[0] - before_lots >= lots * 998 // 1000 - 1 and sellable_lots(vault, m)[0] - before_lots or 0)
        rec["filled"] = bool(got)
        rec["bought"] = (sellable_lots(vault, m)[1]) / 10**m.wei
        n1 = nav(vault)
        rec["navAfterBuy"] = (n1 - n0) / U
        market_check(f"{m.label}: the buy filled whole", rec["filled"], f"{rec['bought']:g} {m.label.split('/')[0]} for {lots} lots")
        if not rec["filled"]:
            RUN["markets"][m.label] = rec
            return rec
        sell_lots, _ = sellable_lots(vault, m)
        if sell_lots * lot_value(m) < 10.2:
            note(f"{m.label}: the whole lots left ({sell_lots}) are under HyperCore's 10 USD minimum, not sold back")
            RUN["markets"][m.label] = rec
            return rec
        rec["orders"].append(order(part, m, False, sell_lots, limit_px(m, False)))
        rec["closed"] = bool(poll("sale", lambda: sellable_lots(vault, m)[0] < 1 and True))
        rest, _ = token_value(vault, m)
        rec["dustLeft"] = rest / U
        market_check(f"{m.label}: sold back, under one lot left", rec["closed"], f"{rest / U:.4f} USD left")
    else:
        lots = size_lots(m, 12 if m.kind == "perp" else 11)
        if position(vault, m) != 0:
            note(f"{m.label}: the vault holds a position already (the position step's short): no round trip on top of it")
            rec.update(filled=True, closed=True, skipped=True)
            RUN["markets"][m.label] = rec
            return rec
        if m.kind == "hip3":
            margin = 15 * U
            send("W1", vault, "moveDexUsdc(uint32,uint64,bool)", m.dex, margin, "true")
            market_check(f"{m.label}: USDC moved to dex {m.dex} ({m.dex_name})", poll("dex", lambda: dex_value(vault, m.dex)[0] >= margin), f"{dex_value(vault, m.dex)[0] / U:.2f}")
        rec["orders"].append(order(part, m, True, lots, limit_px(m, True)))
        rec["filled"] = bool(poll("fill", lambda: position(vault, m) == lots))
        rec["navAfterBuy"] = (nav(vault) - n0) / U
        market_check(f"{m.label}: the long filled whole", rec["filled"], f"{position(vault, m) / 10**m.sz:g} of {lots / 10**m.sz:g}")
        if rec["filled"]:
            rec["orders"].append(order(part, m, False, lots, limit_px(m, False), reduce_only=True))
            rec["closed"] = bool(poll("close", lambda: position(vault, m) == 0 and True))
            market_check(f"{m.label}: closed", rec["closed"], f"position {position(vault, m)}")
        if m.kind == "hip3" and rec["closed"]:
            value, _ = dex_value(vault, m.dex)
            if value > 0:
                send("W1", vault, "moveDexUsdc(uint32,uint64,bool)", m.dex, value, "false")
                market_check(f"{m.label}: USDC back from dex {m.dex}", poll("back", lambda: dex_value(vault, m.dex)[0] <= U // 100 and True), f"{dex_value(vault, m.dex)[0] / U:.4f} left")
    rec["navChange"] = (nav(vault) - n0) / U
    rec["fills"] = [{"px": f["px"], "sz": f["sz"], "side": f["side"], "fee": f.get("fee")} for f in fills(vault, m.coin if m.kind == "spot" else m.label)]
    if rec["fills"]:
        ref = (other if m.kind == "spot" else oracle) / 1e8
        rec["slippageBps"] = [round((float(f["px"]) / ref - 1) * 10_000, 1) for f in rec["fills"]]
    say(f"  {m.label}: round trip cost {-rec['navChange']:.4f} USD, fills {rec['fills'] or 'not available here'}")
    RUN["markets"][m.label] = rec
    save()
    return rec


def markets_loop(part):
    done = [m for m in vault_markets(part) if m.label in RUN["markets"] and RUN["markets"][m.label].get("closed")]
    failed = []
    for i, m in enumerate(vault_markets(part)):
        if m in done or m.label in SKIP:
            continue
        say(f"  -- {m.label}")
        rec = round_trip(part, m, band_edge=(part == "A" and m is first_spot("A")))
        if not rec["filled"] or not rec["closed"]:
            failed.append(m.label)
        save()
    if failed:
        note(f"markets that did not fill or close: {', '.join(failed)} (see the market table)")
    else:
        ok(f"every market of vault {part} filled and closed", True)
    return True


def marketsA():
    "Every spot pair and HIP-3 perp of vault A, one by one: buy about 11 USD, check, sell back"
    return markets_loop("A")


def gtc():
    "A resting order pays no fee, holds USDC, and is released by cancelOrder only after the floors"
    vault, m = V("A"), first_spot("A")
    ensure_spot_usdc("A", 12 * U)
    cloid = RUN.setdefault("cloid", 100) + 1
    RUN["cloid"] = cloid
    lots = spot_lots_to_buy(m)
    order("A", m, True, lots, limit_px(m, True, -1.5), tif=GTC, cloid=cloid)
    ok("the order rests on HyperCore", poll("rests", lambda: m.coin in resting(vault)), resting(vault))
    ok("the spot USDC on hold is the resting buy's", spot_balance(vault, 0)[1] > 0, f"{spot_balance(vault, 0)[1] / 1e8:.4f}")
    counted = lambda: call(vault, "activeMarkets(uint32)", m.asset)[2]
    ok("the market counts one resting order", counted() == 1, counted())
    send("W1", vault, "cancelOrder(uint32,uint128)", m.asset, cloid)
    ok("a cancel before 30 blocks and 30 s keeps the order counted", counted() == 1, counted())
    ok("HyperCore cancelled it all the same", poll("gone", lambda: m.coin not in resting(vault) and True), resting(vault))
    placed_block, placed_at = call(vault, "cloidPlaced(uint128)", cloid)
    wait_blocks(31, placed_block)
    while chain_time() < placed_at + 31:
        time.sleep(2)
    send("W1", vault, "cancelOrder(uint32,uint128)", m.asset, cloid)
    ok("the second cancel releases it", counted() == 0, counted())
    ok("no USDC on hold", spot_balance(vault, 0)[1] == 0, spot_balance(vault, 0)[1])
    return True


def dust():
    "A token balance under 10 USD is left out of the withdrawal price and does not block D1's full exit"
    vault, m = V("A"), first_spot("A")
    lv = lot_value(m)
    sell = -(-int(10.5 * U) // int(lv * U))
    buy = sell + max(1, int(8.5 / lv))
    total, lots = token_value(vault, m)
    if shares_of(vault, ENV.addr["D1"]) == 0:
        note("D1 left vault A in an earlier attempt of this step (see run_v3.log for its checks); nothing to do again")
        return True
    if not 0 < lots < 10 * U:  # a step run again finds the dust in place
        ensure_spot_usdc("A", int(buy * lv * U) + 2 * U)
        before_lots, _ = sellable_lots(vault, m)
        order("A", m, True, buy, limit_px(m, True))
        ok("bought", poll("fill", lambda: sellable_lots(vault, m)[0] - before_lots >= buy * 998 // 1000 - 1 and True))
        order("A", m, False, sell, limit_px(m, False))
        ok("sold most of it", poll("sale", lambda: sellable_lots(vault, m)[0] - before_lots <= buy - sell and True))
        total, lots = token_value(vault, m)
    ok("what is left is dust: its whole lots are under 10 USD", 0 < lots < 10 * U, f"{total / U:.4f} USD, whole lots {lots / U:.4f}")
    # The price leaves out what no sale can take of every tracked token: this dust, and the sub-lot rests the market
    # loop left (CoreValuation.unsellable).
    stuck = sum(t - l if l >= 10 * U else t for t, l in (token_value(vault, x) for x in vault_markets("A") if x.kind == "spot"))
    n, s, wp = nav(vault), supply(vault), quotes(vault)[1]
    priced = wp * s // 10**30
    ok("the withdrawal price leaves the dust out", abs(n - stuck - priced) <= U // 20, f"NAV {n / U:.4f}, priced {priced / U:.4f}, unsellable {stuck / U:.4f} of which this token {total / U:.4f}")
    held = shares_of(vault, ENV.addr["D1"])
    worth = held * wp // 10**30
    r = withdraw("D1", "A", held, "W1")
    ok("D1 left whole, paid what the price said", shares_of(vault, ENV.addr["D1"]) == 0 and abs(r.received - worth) <= worth // 500 + 1, f"{r.received / U:.4f} of {worth / U:.4f}")
    # The dust is bought up to a saleable balance and sold, so the run does not leave it behind.
    more = -(-int(11 * U) // int(lv * U))
    ensure_spot_usdc("A", int(more * lv * U) + 2 * U)
    order("A", m, True, more, limit_px(m, True))
    poll("fill", lambda: sellable_lots(vault, m)[0] >= more and True)
    lots_now, _ = sellable_lots(vault, m)
    order("A", m, False, lots_now, limit_px(m, False))
    ok("the dust was bought up and sold with the rest", poll("sale", lambda: sellable_lots(vault, m)[0] == 0 and True), f"{token_value(vault, m)[0] / U:.4f} USD left")
    return True


def stop(part, opens):
    """Positions on `opens`, a resting order, then W1 stops the vault; anyone closes the rest and distributes."""
    vault = V(part)
    # Spot USDC for every buy below at once: a buy's debit lands after its block, so a check per order would read
    # the balance before the last buy took its part.
    spot_buys = [m for m in opens if m.kind == "spot"]
    rest = next(m for m in vault_markets(part) if m not in opens and m.kind == "spot")
    ensure_spot_usdc(part, sum(int(spot_lots_to_buy(m) * lot_value(m) * U) for m in [*spot_buys, rest]) + 3 * U)
    for m in opens:
        if m.kind == "spot":
            order(part, m, True, spot_lots_to_buy(m), limit_px(m, True), fee_check=False)
        else:
            if m.kind == "hip3":
                send("W1", vault, "moveDexUsdc(uint32,uint64,bool)", m.dex, 15 * U, "true")
                poll("dex", lambda: dex_value(vault, m.dex)[0] >= 15 * U)
            order(part, m, True, size_lots(m, 12), limit_px(m, True), fee_check=False)
    # A resting buy on a spot pair the stop must cancel first (1.5% under the oracle: inside the band, under the bid).
    cloid = RUN.setdefault("cloid", 100) + 1
    RUN["cloid"] = cloid
    order(part, rest, True, spot_lots_to_buy(rest), limit_px(rest, True, -1.5), tif=GTC, cloid=cloid, fee_check=False)
    time.sleep(6)
    open_now = [m for m in opens if (m.kind == "spot" and sellable_lots(vault, m)[0] > 0) or (m.kind != "spot" and position(vault, m) != 0)]
    ok("positions are open before the stop", len(open_now) == len(opens), ", ".join(m.label for m in open_now))
    orders = resting(vault)
    coin_asset = {m.coin if m.kind == "spot" else m.label: m.asset for m in vault_markets(part)}
    ok("one resting order", len(orders) == 1, orders)
    holders = holders_shares(vault)
    before = {w: usdc(ENV.addr[w]) for w in ("W1", "D1", "D2", "R")}
    before["FeeRouter"] = usdc(platform("feeRouter"))
    receipt = send("W1", vault, "triggerEmergency(uint256,uint32[],uint32[],uint64[])", 0, "[]",
                   json.dumps([coin_asset[c] for c in orders]), json.dumps(list(orders.values())))
    ok("stopped", get(vault, "emergency()") == 1)
    RUN["vaults"][part]["stopTx"] = receipt["transactionHash"]
    time.sleep(8)

    def left():
        perps = [m for m in vault_markets(part) if m.kind != "spot" and position(vault, m) != 0]
        tokens = [m for m in vault_markets(part) if m.kind == "spot" and token_value(vault, m)[1] >= 10 * U]
        return perps + tokens

    rounds = 0
    while left() and rounds < 8:
        rounds += 1
        time.sleep(60 if rounds > 1 else 20)
        send("D2", vault, "emergencyClose(uint32[])", "[]")
        time.sleep(8)
    ok("no positions and no saleable token balance left", not left(), f"{rounds} rounds of emergencyClose, left {[m.label for m in left()]}")
    ok("no resting orders", not resting(vault), resting(vault))
    paid, distributed = False, {}
    for _ in range(10):
        b = usdc(ENV.addr["W1"])
        for e in events(send("D2", vault, "distribute(uint256)", 25), DISTRIBUTED, vault):
            shares, assets = data_words(e)
            holder = "0x" + e["topics"][1][-40:]
            distributed[holder] = (distributed.get(holder, (0, 0))[0] + assets * 10**18 // shares, shares)
        time.sleep(3)
        moved = usdc(ENV.addr["W1"]) != b
        if paid and not moved:
            break
        paid = paid or moved
    after = {w: usdc(ENV.addr[w]) for w in ("W1", "D1", "D2", "R")}
    after["FeeRouter"] = usdc(platform("feeRouter"))
    names = {ENV.addr["W1"].lower(): "W1", ENV.addr["D2"].lower(): "D2", ENV.addr["R"].lower(): "R", platform("feeRouter").lower(): "FeeRouter"}
    each = {names.get(a.lower(), a): x for a, (x, _) in distributed.items()}
    # Each payout is a whole number of USDC units: one unit over the holder's shares is the rounding room.
    room = {names.get(a.lower(), a): 2 * 10**18 // sh + 1 for a, (_, sh) in distributed.items()}
    # Distributed(holder, shares, assets): the same per share for everyone, less the performance fee a depositor pays
    # on a gain above their entry price (W1 and the FeeRouter pay none). The FeeRouter's USDC also grows by the
    # platform's part of those fees, so the events are compared, not the balances.
    perf = get(vault, "performanceFeeBps()")
    base = each.get("W1", 0)
    ok("every holder was paid the same per share (less a depositor's performance fee), FeeRouter and R included",
       base > 0 and {"W1", "D2", "R", "FeeRouter"} <= set(each) and abs(each["FeeRouter"] - base) <= room["FeeRouter"]
       and all(base * (BPS - perf) // BPS - room[w] <= x <= base + room[w] for w, x in each.items()),
       ", ".join(f"{w} {x / U:.6f}" for w, x in each.items()))
    dust_left = sum(token_value(vault, m)[0] for m in vault_markets(part) if m.kind == "spot")
    ok("nothing but unsellable dust left in the vault", nav(vault) - dust_left < U // 5, f"{nav(vault) / U:.4f} USD, dust {dust_left / U:.4f}")
    RUN["vaults"][part]["distributed"] = {w: (after[w] - before[w]) / U for w in after}
    RUN["vaults"][part]["sharesAtStop"] = {w: x / 1e18 for w, x in holders.items()}
    RUN["vaults"][part]["dustLeftUsd"] = dust_left / U
    return True


def stopA():
    "Vault A is stopped with a HIP-3 position, two tokens and a resting order; distribute pays everyone"
    spots = [m for m in vault_markets("A") if m.kind == "spot" and m.label in RUN["markets"] and RUN["markets"][m.label].get("closed")][:2]
    return stop("A", [first_hip3("A"), *spots])


def createB():
    "W1 creates vault B without a code: the four perps and the rest of the spot pairs, a 90-second lock-up"
    create("B", partition()["B"], None, 0, LOCKUP_B)
    return True


def depositsB():
    "D1 deposits 100 and D2 30 into B: the lock-up and the wait after a deposit, then D2 takes 10 out"
    vault, fee_router = V("B"), platform("feeRouter")
    fr = usdc(fee_router)
    send("D2", USDC, "approve(address,uint256)", vault, 30 * U)
    approve_and_deposit("D1", "B", 100 * U)
    until = get(vault, "lockedUntil(address)", ENV.addr["D1"])
    ok(f"D1's shares are locked for {LOCKUP_B} s from the deposit", 0 < until - chain_time() <= LOCKUP_B, f"{until - chain_time()} s left")
    answer = refusal("D1", vault, WITHDRAW, shares_for(vault, 10 * U), 0, "[]")
    ok("a withdrawal within the lock-up reverts SharesLocked", "SharesLocked" in answer, answer[:60])
    answer = refusal("D2", vault, "deposit(uint256,uint256)", 30 * U, 2 * 10**18)
    note(f"a deposit in the next block after D1's: {answer[:50] or 'accepted (HyperCore shows the credit already)'}")
    ok("the platform got D1's entry fee", usdc(fee_router) - fr == 100 * U * get(vault, "platformEntryFeePpm()") // 10**6)
    approve_and_deposit("D2", "B", 30 * U)
    ok("D2 is still referred by R (no code needed)", get(platform("referralRouter"), "referrerOf(address)", ENV.addr["D2"]) == int(ENV.addr["R"], 16))
    d2_block = block_number()
    wait_blocks(tunables()["coreCreditBlocks"] + 1, d2_block)
    answer = refusal("D2", vault, WITHDRAW, shares_for(vault, 10 * U), 0, "[]")
    ok("after coreCreditBlocks the lock-up still holds", "SharesLocked" in answer, answer[:60])
    until = get(vault, "lockedUntil(address)", ENV.addr["D2"])
    while chain_time() < until:
        time.sleep(3)
    r = withdraw("D2", "B", shares_for(vault, 10 * U), "R")
    ok("after the lock-up D2 takes 10 USDC out", abs(r.received - 10 * U) < U // 100, f"{r.received / U:.6f}")
    return True


def position_step():
    "W1 shorts 80 USD of the HYPE perp"
    vault, m = V("B"), MARKETS["HYPE"]
    lots = size_lots(m, 80)
    order("B", m, False, lots, limit_px(m, False))
    ok("the short filled whole", poll("fill", lambda: position(vault, m) == -lots), f"{position(vault, m) / 10**m.sz:g}")
    return True


def local(*args):
    """A command of local.py's chain (the model's depth, for partial fills)."""
    if LOCAL:
        subprocess.run([sys.executable, os.path.join(HERE, "local.py"), *map(str, args)], check=True)


def withdraw_close():
    "D1 withdraws 40: its share of the short is closed; paid in full even when the close fills in part"
    vault, m = V("B"), MARKETS["HYPE"]
    if not LOCAL and (left := 60 - time.gmtime().tm_min) <= 4:
        say(f"  {left} min to the full hour: a closing cost is measured within one hour, waiting")
        time.sleep(left * 60 + 10)
    size0 = position(vault, m)
    local("depth", m.pid, 10)  # the model fills 10 lots per order: the first round comes up short
    r = withdraw("D1", "B", shares_for(vault, 40 * U), "R")
    local("depth", m.pid, 0)
    closed = size0 - position(vault, m)
    share = -size0 * 40 * U / (nav(vault) + 40 * U)
    # Locally the model fills 10 lots of the close: the rest of D1's share stays open and D1 is still paid in full,
    # since free margin covers it. Retry rounds (round > 1) come only when free USDC is short of the payout, which a
    # 3x-capped vault of this size never is; the rounds are recorded for the mainnet run.
    ok("its share of the short was closed (as far as the book filled)", abs(closed - share) <= max(2, abs(share) * 0.1) or (LOCAL and closed == 10),
       f"{closed / 10**m.sz:g} of about {share / 10**m.sz:.3f} HYPE")
    ok("about 40 USDC received", abs(r.received - 40 * U) < U // 2, f"{r.received / U:.4f}")
    note(f"{r.rounds} closing round(s), {r.calls} processWithdrawal calls, measured cost {None if r.cost is None else r.cost / U}"
         + (" (the close filled 10 lots only: the payout did not wait for the rest)" if LOCAL else ""))
    RUN["vaults"]["B"]["withdrawClose"] = {"rounds": r.rounds, "calls": r.calls, "cost": r.cost, "held": r.held}
    return True


def full_exit():
    "D1 withdraws everything"
    vault, m = V("B"), MARKETS["HYPE"]
    held = shares_of(vault, ENV.addr["D1"])
    worth = held * quotes(vault)[1] // 10**30
    size0 = position(vault, m)
    r = withdraw("D1", "B", held, "R")
    ok("D1 has no shares left", shares_of(vault, ENV.addr["D1"]) == 0)
    ok("paid its shares' value less at most 0.5%", worth * 995 // 1000 <= r.received <= worth * 1005 // 1000, f"{r.received / U:.4f} of {worth / U:.4f}")
    ok("part of the short closed", abs(position(vault, m)) < abs(size0), f"{position(vault, m) / 10**m.sz:g} after {size0 / 10**m.sz:g}")
    return True


def marketsB():
    "Every perp and the rest of the spot pairs on vault B: open about 12 USD, check, close"
    return markets_loop("B")


def stopB():
    "Vault B is stopped with the HYPE short, three perps and a resting order; distribute pays everyone"
    return stop("B", [MARKETS["BTC"], MARKETS["ETH"], MARKETS["SOL"]])


def closeout():
    "R claims its referral balances; D1, D2 and R send everything back to W1"
    router = platform("referralRouter")
    if get(router, "usdcBalance(address)", ENV.addr["R"]) or get(router, "hypeBalance(address)", ENV.addr["R"]):
        send("R", router, "claim(address)", ENV.addr["R"])
    price = int(rpc("eth_gasPrice"), 16)
    for who in ("D1", "D2", "R"):
        if amount := usdc(ENV.addr[who]):
            send(who, USDC, "transfer(address,uint256)", ENV.addr["W1"], amount)
        rest = hype(ENV.addr[who]) - 500_000 * (3 * price + 2 * 10**8)
        if rest > 0:
            send(who, ENV.addr["W1"], value=rest)
    end = {"usdc": usdc(ENV.addr["W1"]), "hype": hype(ENV.addr["W1"])}
    RUN["end"] = end
    start = RUN.get("start", end)
    say(f"  W1 ends with {end['usdc'] / U:.6f} USDC and {end['hype'] / HYPE:.6f} HYPE; "
        f"the run cost {(start['usdc'] - end['usdc']) / U:.4f} USDC and {(start['hype'] - end['hype']) / HYPE:.6f} HYPE")
    ok("D1, D2 and R are empty", all(usdc(ENV.addr[w]) == 0 for w in ("D1", "D2", "R")))
    return True


STEPS = [("fund", fund), ("referral", referral), ("createA", createA), ("depositsA", depositsA), ("floor", floor), ("prices", prices_step),
         ("marketsA", marketsA), ("gtc", gtc), ("dust", dust), ("stopA", stopA), ("createB", createB), ("depositsB", depositsB),
         ("position", position_step), ("withdrawClose", withdraw_close), ("fullExit", full_exit), ("marketsB", marketsB), ("stopB", stopB),
         ("closeout", closeout)]
CURRENT = ""


def gas_ok():
    gwei = int(rpc("eth_gasPrice"), 16) / 1e9
    return gwei < MAX_GWEI, gwei


def run_step(name, action, again=False):
    """Runs one step once: a passed one is skipped (not with `step NAME`), a failed one stops everything until --retry."""
    global CURRENT
    CURRENT = name
    s = RUN["steps"].get(name, {})
    if s.get("status") == "passed" and not again:
        return True
    if s.get("status") == "failed" and "--retry" not in ARGS:
        sys.exit(f"{name} failed before. Read run_v3.log; run again with --retry only then (its transactions may have gone through)")
    for _ in range(60):
        good, gwei = gas_ok()
        if good or LOCAL or name in ("stopA", "stopB", "closeout"):
            break
        say(f"  gas {gwei:.2f} gwei, waiting a minute")
        time.sleep(60)
    CHECKS.clear()
    TXS.clear()
    SPENT.clear()
    say(f"\n== {name}  {time.strftime('%Y-%m-%d %H:%M:%S', time.gmtime())} UTC  {action.__doc__}")
    RUN["steps"][name] = {"status": "running", "startedAt": time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime())}
    save()
    try:
        action()
        failed = [c["what"] for c in CHECKS if c["ok"] is False]
    except Stop as e:
        say(f"STOPPED: {e}")
        failed = [str(e)]
        CHECKS.append({"what": str(e), "ok": False, "got": ""})
    RUN["steps"][name].update(checks=list(CHECKS), txs=list(TXS), gasHype=sum(SPENT) / HYPE, status="failed" if failed else "passed")
    RUN["txs"].extend(TXS)
    save()
    if failed:
        say(f"{name} FAILED: {'; '.join(failed)}. Read run_v3.log before going on.")
        return False
    say(f"{name} passed, gas {sum(SPENT) / HYPE:.6f} HYPE")
    # Some of the contract's rules look coreCreditBlocks back: the next step must not see this one.
    if TXS:
        wait_blocks(tunables()["coreCreditBlocks"] + 2, TXS[-1]["block"])
    return True


# ---------------------------------------------------------------- budget, status, export, setup


def budget(quiet=False):
    """What W1 needs on HyperEVM, and what the run spends for good. Returns (USDC, HYPE) W1 must hold."""
    snap = SNAP or load_markets()
    factory = platform("factory")
    fee, core_gas = get(factory, "creationFee()"), get(factory, "minCoreGas()")
    hype_usd = snap["hypeUsd"]
    give_usdc, give_hype = sum(u for u, _ in GIVE.values()), sum(h for _, h in GIVE.values())
    creation_hype = 2 * (fee + core_gas)
    gas_hype = int(0.02 * HYPE)
    need_usdc = SEED + give_usdc + RESERVE_USDC
    need_hype = creation_hype + give_hype + gas_hype + RESERVE_HYPE
    spots = [s for s in snap["spots"] if s["pair"] not in SKIP]
    dust = sum((s["mid"] or s["oracleMid"]) / 10**s["szDecimals"] for s in snap["spots"] if s["pair"] not in SKIP)
    turnover = len(spots) * 22 + 32 + 3 * 22 + 4 * 24 + 80 + 66 + 3 * 24 + 160
    rows = [("HyperCore's fee for a new account", "two vaults, 1 USD each", 2.0),
            ("HYPE that stays on the vaults' HyperCore accounts", f"2 × ({core_gas / HYPE:g} HYPE less the account fee)", 2 * (core_gas / HYPE * hype_usd - 1)),
            ("creation fees", f"2 × {fee / HYPE:g} HYPE, 75% to the platform (R's 25% comes back)", 2 * fee / HYPE * hype_usd * 0.75),
            ("spot dust that cannot be sold back", f"up to one lot of each of {len(spots)} tokens (XMR2, HTAO, HYPE and UBTC are most of it)", dust),
            ("trading fees and spread", f"about {turnover:.0f} USD of orders at about 0.2%", turnover * 0.002),
            ("platform fees", "entry fees on D1's deposits, the trading fee's platform part", 0.05),
            ("gas", "about 200 transactions, 0.1 gwei", 120e6 * 0.1e-9 * hype_usd),
            ("price moves", "at most 120 USD of positions open for minutes", 0.0)]
    if not quiet:
        say(f"\nW1 needs on HyperEVM: {need_usdc / U:.0f} USDC and {need_hype / HYPE:.3f} HYPE (about {need_usdc / U + need_hype / HYPE * hype_usd:.0f} USD at HYPE {hype_usd:.2f}).")
        say(f"  seed {SEED / U:.0f} (twice, the second time with the first one back), D1 {GIVE['D1'][0] / U:.0f}, D2 {GIVE['D2'][0] / U:.0f}, reserve {RESERVE_USDC / U:.0f} USDC;")
        say(f"  HYPE: creation {creation_hype / HYPE:.4f} (fee {fee / HYPE:g} + HyperCore gas {core_gas / HYPE:g}, twice), gas for D1, D2, R {give_hype / HYPE:.2f}, W1's gas {gas_hype / HYPE:.2f}, reserve {RESERVE_HYPE / HYPE:.2f}")
        say(f"\nSpent for good, about {sum(r[2] for r in rows):.1f} USD:")
        for what, how, usd in rows:
            say(f"  {usd:6.2f}  {what}: {how}")
        say("  The rest comes back to W1 at the close-out.")
    RUN["budget"] = {"needUsdc": need_usdc / U, "needHype": need_hype / HYPE, "hypeUsd": hype_usd, "spent": [{"what": w, "how": h, "usd": round(u, 2)} for w, h, u in rows]}
    return need_usdc, need_hype


def balances():
    who = {"W1": ENV.addr["W1"], "D1": ENV.addr["D1"], "D2": ENV.addr["D2"], "R": ENV.addr["R"], "FeeRouter": platform("feeRouter")}
    r = read([c for a in who.values() for c in ((USDC, "70a08231" + word(a)), (MULTICALL, "4d2301cc" + word(a)))])
    say("  " + ", ".join(f"{name} {r[2 * i][0] / U:.4f} USDC {r[2 * i + 1][0] / HYPE:.4f} HYPE" for i, name in enumerate(who)))


def setup():
    """D1, D2 and R as keystores with a random password beside them; the run file; the budget."""
    if LOCAL:
        sys.exit("locally local.py makes the wallets: python3 run_v3.py --local run")
    os.makedirs(RUN_HOME, mode=0o700, exist_ok=True)
    password = os.path.join(RUN_HOME, "password")
    if not os.path.exists(password):
        with open(os.open(password, os.O_WRONLY | os.O_CREAT, 0o600), "w") as f:
            f.write(secrets.token_hex(16))
    RUN.setdefault("wallets", {})
    for who in ("D1", "D2", "R"):
        path = os.path.join(RUN_HOME, who.lower())
        if not os.path.exists(path):
            cast("wallet", "new", RUN_HOME, who.lower(), "--unsafe-password", open(password).read())
        ENV.signer[who] = ["--keystore", path, "--password-file", password]
        ENV.addr[who] = RUN["wallets"][who] = cast("wallet", "address", *ENV.signer[who])
    RUN["leaderKeystore"] = flag("--leader", os.environ.get("LEADER_KEYSTORE"))
    RUN["factory"] = platform("factory")
    RUN["startedAt"] = time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime())
    platform_check()
    budget()
    save()
    say(f"\nThe wallets are in {RUN_HOME}, the run file is {RUN_FILE}.")
    say(f"Send W1 {ENV.addr['W1']} the USDC and HYPE above on HyperEVM (chain 999), then: python3 run_v3.py run --leader {RUN['leaderKeystore']}")


def status():
    for name, _ in STEPS:
        s = RUN["steps"].get(name, {})
        say(f"  {name:14} {s.get('status', '-'):8} {sum(1 for c in s.get('checks', []) if c['ok'] is False)} failed checks, {len(s.get('txs', []))} txs")
    for part, v in RUN["vaults"].items():
        say(f"  vault {part} {v['name']} {v['address']}: {len(v['markets'])} markets")
    if ENV.addr.get("D1"):
        balances()


def export():
    """docs/mainnet-runs/<date>.md: the run's record for the site's test-runs tab, with no wallet address in it."""
    os.makedirs(EXPORTS, exist_ok=True)
    date = RUN.get("startedAt", time.strftime("%Y-%m-%d"))[:10]
    path = os.path.join(EXPORTS, f"{'local-' if LOCAL else ''}{date}.md")
    hide = {a.lower(): name for name, a in {**RUN.get("wallets", {}), **ENV.addr}.items() if a}

    def clean(text):
        text = str(text)
        for a, name in hide.items():
            text = re.sub(re.escape(a), name, text, flags=re.IGNORECASE)
        return text

    out = [f"# Run on the deployed factory, {date}", "",
           f"Factory `{RUN.get('factory', platform('factory'))}` on HyperEVM {'(local model)' if LOCAL else 'mainnet'}; "
           f"script `web/scripts/mainnet-run/run_v3.py`; markets of `markets_v3.json`. Wallets are named by role (W1 leader, D1 and D2 depositors, R referrer).", ""]
    out += ["## Vaults", "", "| Vault | Name | Address | Markets | Created | Stopped | Dust left (USD) |", "| --- | --- | --- | --- | --- | --- | --- |"]
    for part, v in RUN["vaults"].items():
        out.append(f"| {part} | `{v['name']}` | `{v['address']}` | {len(v['markets'])}: {', '.join(v['markets'])} | `{v.get('tx', '')}` | `{v.get('stopTx', '')}` | {v.get('dustLeftUsd', '')} |")
    out += ["", "## Steps", "", "| Step | What | Result | Checks | Transactions |", "| --- | --- | --- | --- | --- |"]
    for name, action in STEPS:
        s = RUN["steps"].get(name)
        if not s:
            continue
        checks = "; ".join(f"{'OK' if c['ok'] else 'NOTE' if c['ok'] is None else 'FAIL'} {clean(c['what'])}" + (f" ({clean(c['got'])})" if c["got"] else "") for c in s.get("checks", []))
        txs = ", ".join(f"`{t['tx']}`" for t in s.get("txs", []))
        out.append(f"| {name} | {action.__doc__} | {s['status']} | {checks} | {txs} |")
    out += ["", "## Markets", "", "| Market | Kind | Filled | Sold or closed | Round-trip cost (USD) | Fill prices and slippage (bps) | Dust left (USD) | Trading fee (USD) and shares to FeeRouter / R |", "| --- | --- | --- | --- | --- | --- | --- | --- |"]
    for label, m in RUN["markets"].items():
        fees = "; ".join(f"{o['fee']:.6f}: {o['sharesToFeeRouter']:.9f} / {o['sharesToReferrer']:.9f}" for o in m.get("orders", []))
        slip = ", ".join(f"{f['px']} ({s} bps)" for f, s in zip(m.get("fills", []), m.get("slippageBps", []))) or "-"
        cost = "" if m["navChange"] is None else f"{-m['navChange']:.4f}"
        out.append(f"| {label} | {m['kind']} | {'yes' if m['filled'] else 'no'} | {'yes' if m['closed'] else 'no'} | {cost} | {slip} | {m.get('dustLeft', '')} | {fees} |")
    if "budget" in RUN:
        out += ["", "## Money", "", f"W1 needed {RUN['budget']['needUsdc']:.0f} USDC and {RUN['budget']['needHype']:.3f} HYPE (HYPE at {RUN['budget']['hypeUsd']:.2f} USD).", "",
                "| Spent for good | How | USD |", "| --- | --- | --- |"]
        out += [f"| {r['what']} | {r['how']} | {r['usd']:.2f} |" for r in RUN["budget"]["spent"]]
        if "start" in RUN and "end" in RUN:
            out += ["", f"Measured: {(RUN['start']['usdc'] - RUN['end']['usdc']) / U:.4f} USDC and {(RUN['start']['hype'] - RUN['end']['hype']) / HYPE:.6f} HYPE from W1's balances before and after."]
    open(path, "w").write(clean("\n".join(out)) + "\n")
    say(f"written {path}")


# ---------------------------------------------------------------- main


def main():
    command, skip = None, False
    for a in ARGS:
        if skip or a.startswith("-"):
            skip = a in ("--leader", "--password-file", "--skip", "--rpc", "--run")
            continue
        command = a
        break
    if command == "markets":
        return markets_snapshot()
    tools()
    if command not in ("setup", "budget", "run", "step", "status", "export"):
        sys.exit(__doc__)
    settings(need_leader=command in ("setup", "run", "step"))
    load_markets()
    try:
        if command == "setup":
            return setup()
        if command == "budget":
            return budget()
        if command == "status":
            return status()
        if command == "export":
            return export()
        if not all(ENV.addr.get(w) for w in ("W1", "D1", "D2", "R")):
            sys.exit("no wallets yet: python3 run_v3.py setup --leader NAME")
        platform_check()
        names = [name for name, _ in STEPS]
        wanted = names if command == "run" else [a for a in ARGS[ARGS.index("step") + 1:] if a in names]
        if not wanted:
            sys.exit(f"name a step: {', '.join(names)}")
        if command == "run" and "fund" not in RUN["steps"]:
            budget()
        for name, action in STEPS:
            if name in wanted and not run_step(name, action, again=command == "step"):
                sys.exit(1)
        if command == "run":
            say("\nThe run is over. python3 run_v3.py export writes docs/mainnet-runs/<date>.md from the run file.")
    except Stop as e:
        say(f"STOPPED: {e}")
        sys.exit(1)


if __name__ == "__main__":
    main()
