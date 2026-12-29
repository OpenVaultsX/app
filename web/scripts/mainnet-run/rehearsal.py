#!/usr/bin/env python3
"""The mainnet rehearsal of docs/MAINNET_RUN.md. A step sends its transactions, reads the vault every 2 s and checks the result.

  python3 rehearsal.py check             may a step start now: gas price, mark against oracle, time to the full hour;
                                         the balances of W1 and W2
  python3 rehearsal.py A1 [A2 ...]       steps A1-A12, B1-B9, C1-C3, end; A or B alone means the whole part; the first
                                         failed check ends the run
  python3 rehearsal.py watch VAULT [S]   only reads: a line for every change of the vault during S seconds
  python3 rehearsal.py --local A1 ...    the same on the chain of local.py
  python3 rehearsal.py --wait A1 ...     a step whose start checks fail (gas, the full hour, mark against oracle)
                                         waits for them, up to an hour, instead of failing

It takes every setting from rehearsal.env beside it (--local: local.env, written by local.py) and nothing from the
shell; it stops if one is missing, the RPC is another chain, or W1 does not own the factory. The vaults A1 and B1 create
are kept in rehearsal.vaults.json.
Everything printed also goes to rehearsal.log.
"""
import collections, http.client, json, os, shlex, subprocess, sys, threading, time, urllib.request
from types import SimpleNamespace as Record

HERE = os.path.dirname(os.path.abspath(__file__))
LOCAL = "--local" in sys.argv
SETTINGS = os.path.join(HERE, "local.env" if LOCAL else "rehearsal.env")
# Every setting comes from the file, none from a default or the shell: a missing local.env must not fall back to
# mainnet with whatever is still exported.
if not os.path.exists(SETTINGS):
    sys.exit(f"{SETTINGS} is missing" + (": start local.py first" if LOCAL else ": see docs/MAINNET_RUN.md section 3"))
ENV = {}
with open(SETTINGS) as settings:
    for name, _, value in (row.partition("=") for row in settings if row[:1].isalpha()):
        ENV[name] = os.path.expandvars(" ".join(shlex.split(value, comments=True)))
NEEDED = ("CHAIN_ID", "RPC", "INFO", "EXCHANGE", "DEPLOYMENT", "SIGNER_W1", "SIGNER_W2", "CLIENT", "GAS_CAP", "MAX_GWEI",
          "W1", "W2", "K1", "K1_KEY", "K2", "K2_KEY", "TARGET")
if missing := [n for n in NEEDED if not ENV.get(n)]:
    sys.exit(f"set {', '.join(missing)} in {SETTINGS}")
if LOCAL and not ENV["RPC"].startswith("http://127.0.0.1:"):
    sys.exit(f"--local, but RPC is {ENV['RPC']}")
RPC, INFO, DEPLOYMENT = ENV["RPC"], ENV["INFO"], ENV["DEPLOYMENT"]
SIGNER = {name: ENV[f"SIGNER_{name.upper()}"].split() for name in ("w1", "w2")}
CLIENT = shlex.split(ENV["CLIENT"])
GAS_CAP = int(ENV["GAS_CAP"])  # a small block holds 3M
MAX_GWEI = float(ENV["MAX_GWEI"])
CHAIN_ID = int(ENV["CHAIN_ID"])

USDC = "0xb88339CB7199b77E23DB6E890353E22632Ba630f"
MULTICALL = "0xcA11bde05977b3631167028862bE2a173976CA11"
ZERO = "0x" + "0" * 40
U = 10**6  # one USDC
HYPE_TOKEN, HYPE_PAIR = 150, 107
# Perps: asset id, size decimals. The precompiles know a HIP-3 perp by its asset id less 100000.
PERPS = {"BTC": (0, 5), "ETH": (1, 4), "SOL": (5, 2), "HYPE": (159, 2), "NVDA": (110002, 3)}
CREATE = "createVault((string,string,uint8,uint16,uint16,uint16,uint16,uint16,uint16,uint16,uint16,address,uint32[],uint32,uint16,uint32),uint256)"
VAULT_CREATED = "0xadd56275a85d666eab60f087c890fa45e08e81e31ebfa0466557618c64e5c48b"  # VaultCreated(address,address,string,uint8,uint256)
COST_SETTLED = "0x20f3b16d867beae43a387d4ae5bf8016398007452dd82b89739db4c16709b028"  # CloseCostSettled
WITHDRAWAL = "835fc6ca"  # withdrawal(uint256)
SPENT, FAILED, REQUESTS, LOCK, LAST = [], [], collections.deque(), threading.Lock(), Record(block=0, time=0.0)


class Stop(Exception):
    pass


def say(*words):
    line = " ".join(str(w) for w in words)
    print(line, flush=True)
    with open(os.path.join(HERE, "rehearsal.log"), "a") as log:
        log.write(line + "\n")


def ok(what, good, got=""):
    say("  OK  " if good else "  FAIL", what, f"({got})" if got != "" else "")
    if not good:
        FAILED.append(what)


# ---------------------------------------------------------------- reading


def post(url, body):
    request = urllib.request.Request(url, json.dumps(body).encode(), {"Content-Type": "application/json", "User-Agent": "curl/8"})
    for wait in (1, 3, 10, 20, 30, 0):
        try:
            with urllib.request.urlopen(request, timeout=15) as r:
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
    while not room(95):
        time.sleep(0.3)
    REQUESTS.append(time.time())
    answer = post(RPC, {"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
    if "error" in answer:
        raise Stop(f"{method}: {reason(answer['error'])}")
    return answer["result"]


def reason(error):
    """The name of a contract's own error, looked up in the compiled ABIs."""
    data = str(error.get("data") or "")
    folder = os.path.join(HERE, "../../../contracts/out")
    names = set()
    for contract in ("OpenVault", "OpenVaultOps", "OpenVaultQueue", "OpenVaultStop", "OpenVaultHolders", "ReferralRouter", "VaultFactory", "VaultAccount", "VaultAccountFactory"):
        path = f"{folder}/{contract}.sol/{contract}.json"
        if len(data) >= 10 and os.path.exists(path):
            for item in json.load(open(path))["abi"]:
                if item["type"] == "error":
                    names.add(f"{item['name']}({','.join(i['type'] for i in item['inputs'])})")
    for name in names:
        if cast("sig", name) == data[:10]:
            args = [int(data[i:i + 64], 16) for i in range(10, len(data), 64)]
            return " ".join([name, *(str(x) if x < 2**64 else hex(x) for x in args)])
    return error


def word(x):
    return f"{int(x, 16) if isinstance(x, str) else x:064x}"


def core(number, *args):
    return f"0x{number:040x}", "".join(map(word, args))


def signed(x):
    return x - (1 << 256) if x >> 255 else x


def read(calls):
    """One eth_call through Multicall3: every call read at the same moment. A failed one gives None."""
    items = []
    for to, data in calls:
        size = len(data) // 2
        items.append(word(to) + word(1) + word(96) + word(size) + data.ljust((size + 31) // 32 * 64, "0"))
    heads, at = "", 32 * len(items)
    for item in items:
        heads, at = heads + word(at), at + len(item) // 2
    data = "0x82ad56cb" + word(32) + word(len(items)) + heads + "".join(items)
    raw = rpc("eth_call", {"to": MULTICALL, "data": data}, "latest")[2:]
    w = [int(raw[i:i + 64], 16) for i in range(0, len(raw), 64)]
    out = []
    for i in range(w[1]):
        p = 2 + w[2 + i] // 32
        good, size = w[p], w[p + 2]
        out.append(w[p + 3:p + 3 + size // 32] if good and size else None)
    return out


def get(to, signature, *args):
    """A view that returns one word."""
    return int(rpc("eth_call", {"to": to, "data": cast("calldata", signature, *args)}, "latest"), 16)


def usdc(who):
    return get(USDC, "balanceOf(address)", who)


def snap(vault):
    """The vault in one block. Amounts in units of 1e-6 USD, balances of tokens in 1e-8, positions in lots."""
    views = ("0782d421", "87269729", "e7fa9f7d", "f43cc773", "caa6fea4")
    calls = [(vault, s) for s in views] + [
        (USDC, "70a08231" + word(vault)), core(0x801, vault, 0), core(0x801, vault, HYPE_TOKEN), core(0x803, vault),
        core(0x80F, 0, vault), core(0x80F, 1, vault), core(0x808, HYPE_PAIR), (MULTICALL, "42cbb15c")]
    r = read(calls + [core(0x800, vault, asset % 100000) for asset, _ in PERPS.values()])
    # A failed read is not a zero: "no positions" or "everything paid out" must not pass on it.
    if None in r:
        raise Stop(f"reading the vault: call {r.index(None)} failed")
    nav, price, owed, held, stopped, evm = (signed(x[0]) for x in r[:6])
    spot, hype, free, main, dex = r[6:11]
    position = {coin: signed(x[0]) for coin, x in zip(PERPS, r[13:])}
    return Record(block=r[12][0], nav=nav, price=price, owed=owed, held=held, stopped=bool(stopped),
                  evm=evm, spot=spot[0] // 100, hype=hype[0], hype_usd=hype[0] * r[11][0] // 10**8, free=free[0],
                  perp=signed(main[0]), dex=signed(dex[0]), position=position)


def line(s):
    held = "  ".join(f"{c} {x / 10 ** PERPS[c][1]:g}" for c, x in s.position.items() if x)
    return (f"NAV {s.nav / U:.4f} price {s.price / 1e18:.6f} | HyperEVM {s.evm / U:.4f} spot {s.spot / U:.4f} HYPE "
            f"{s.hype / 1e8:.5f} | perp {s.perp / U:.4f} free {s.free / U:.4f} | dex1 {s.dex / U:.4f} | owed "
            f"{(s.owed or 0) / U:.4f} held {(s.held or 0) / U:.4f} | {held}{'  STOPPED' if s.stopped else ''}")


def during(action=lambda: None, after=8, vault=None, every=2.0):
    """Runs `action`, reading the vault every `every` seconds from just before it until `after` seconds later."""
    vault = vault or V()
    samples, done = [snap(vault)], threading.Event()
    say(f"  {samples[0].block}  {line(samples[0])}")

    def poll():
        while not done.wait(every):
            if not room(75):  # the rest is for the transactions
                continue
            try:
                samples.append(snap(vault))
            except Stop as e:
                say(f"  (a reading failed: {e})")
                continue
            if line(samples[-1]) != line(samples[-2]):
                say(f"  {samples[-1].block}  {line(samples[-1])}")

    thread = threading.Thread(target=poll)
    thread.start()
    try:
        action()
        time.sleep(after)
    finally:
        done.set()
        thread.join()
    samples.append(snap(vault))
    if line(samples[-1]) != line(samples[-2]):
        say(f"  {samples[-1].block}  {line(samples[-1])}")
    return samples


def steady(what, samples, price, percent):
    """The share price stays within `percent`. One reading off it does not count: between blocks the RPC answers with
    HyperCore as it is at that moment and the EVM as of the last block, a mix no transaction ever sees."""
    off = [abs(s.price / price - 1) * 100 > percent for s in samples]
    worst = max(samples, key=lambda s: abs(s.price - price)).price / price - 1
    ok(f"{what}: price within {percent}% in {len(samples)} readings", not any(a and b for a, b in zip(off, off[1:])),
       f"largest move {worst * 100:+.4f}%")


# ---------------------------------------------------------------- sending


def cast(*args):
    run = subprocess.run(["cast", *map(str, args)], capture_output=True, text=True)
    if run.returncode:
        raise Stop(f"cast {args[0]}: {run.stderr.strip()}")
    return run.stdout.strip()


def send(who, to, signature="", *args, value=0):
    data = [cast("calldata", signature, *args)] if signature else []
    call = {"from": ENV[who.upper()], "to": to, "data": "".join(data) or "0x", "value": hex(value)}
    name = signature.split("(")[0] or f"{value / 1e18:g} HYPE"
    for wait in [3] * 12 + [0]:  # NotReady: the contract waits for the next block or for a round of closes, 30 s
        try:
            gas = int(rpc("eth_estimateGas", call), 16)
            break
        except Stop as e:
            if "NotReady" not in str(e) or not wait:
                raise Stop(f"{who} {name}: {e}")
            time.sleep(wait)
    if gas > GAS_CAP:
        raise Stop(f"{who} {name}: {gas} gas does not fit a small block")
    # More gas than estimated: a block later the same call can take a longer path. The tip: a block takes a transaction
    # by its gas limit, and others fill half of a busy small block. Signed once, so sending it again after a lost answer
    # cannot spend twice.
    limit, price, tip = min(gas + max(gas // 4, 400_000), GAS_CAP), int(rpc("eth_gasPrice"), 16), 2 * 10**8
    flags = ["--chain", CHAIN_ID, "--nonce", int(rpc("eth_getTransactionCount", call["from"], "latest"), 16), "--value", value,
             "--gas-limit", limit, "--gas-price", 3 * price + tip, "--priority-gas-price", tip, *SIGNER[who]]
    raw = cast("mktx", *flags, to, *data)
    tx = cast("keccak", raw)
    try:
        rpc("eth_sendRawTransaction", raw)
    except Stop as e:
        if "known" not in str(e):
            raise
    for _ in range(60):
        time.sleep(1)
        receipt = rpc("eth_getTransactionReceipt", tx)
        if receipt:
            break
    else:
        raise Stop(f"{who} {name}: {tx} is not in a block after 60 s")
    used = int(receipt["gasUsed"], 16)
    SPENT.append(used * int(receipt["effectiveGasPrice"], 16))
    LAST.block, LAST.time = int(receipt["blockNumber"], 16), time.time()
    say(f"  {LAST.block}  {who} {name}: {tx}, gas {used}")
    if receipt["status"] != "0x1":
        raise Stop(f"{name} reverted")
    return receipt


def key(number, *args):
    """An action signed by API key K1 or K2. Returns whether HyperCore took it: exit 0 took, 1 HyperCore answered
    with a refusal. Anything else (no answer, a 429, a bug) stops the step: it says nothing about the key."""
    env = {"PATH": os.environ["PATH"], "KEY": ENV[f"K{number}_KEY"], "VAULT": V(), "EXCHANGE": ENV["EXCHANGE"],
           "CHAIN_ID": str(CHAIN_ID)}
    run = subprocess.run([*CLIENT, *map(str, args)], capture_output=True, text=True, env=env)
    say(f"  K{number} {' '.join(map(str, args))}:", " ".join((run.stdout or run.stderr).split())[:300])
    if run.returncode not in (0, 1):
        raise Stop(f"K{number} {args[0]}: no answer from HyperCore ({run.returncode})")
    return run.returncode == 0


def quote(market, buy, usd, resting=False):
    """Asset id, limit price and size (both 1e8) of an order worth `usd`: the limit is 0.7% past the oracle, or, for a
    resting order, 0.7% on its own side of the book."""
    coin = market.split("/")[0]
    asset, lot = PERPS[coin]
    mark, oracle, spot = (r[0] for r in read([core(0x806, asset % 100000), core(0x807, asset % 100000), core(0x808, HYPE_PAIR)]))
    price, px, decimals = mark * 10 ** (2 + lot), oracle * 10 ** (2 + lot), 6 - lot
    if market != coin:
        asset, price, decimals = 10000 + HYPE_PAIR, spot * 100, 6
    px = px * (9930 if buy == resting else 10070) // 10000
    unit = 10 ** (8 - decimals)
    while px // unit >= 100000:  # 5 significant figures
        unit *= 10
    return asset, px // unit * unit, int(usd * 1e8) * 10**lot // price * 10 ** (8 - lot)


def order(market, buy, usd, tif=3, cloid=0):
    """placeOrder by W1; returns the size in lots, negative for a sale."""
    asset, px, size = quote(market, buy, usd, tif == 2)
    say(f"  {'buy' if buy else 'sell'} {size / 1e8:g} {market} at {px / 1e8:g}")
    send("w1", V(), "placeOrder(uint32,bool,uint64,uint64,bool,uint8,uint128)", asset, str(buy).lower(), px, size, "false", tif, cloid)
    return size // 10 ** (8 - PERPS[market.split("/")[0]][1]) * (1 if buy else -1)


def key_order(number, buy, usd, *flags, lots=None):
    """The same through an API key, on the HYPE perp; returns whether HyperCore took it and the size in lots."""
    asset, px, size = quote("HYPE", buy, usd)
    size = lots * 10**6 if lots else size
    return key(number, "order", asset, "buy" if buy else "sell", f"{px / 1e8:g}", f"{size / 1e8:g}", *flags), size // 10**6


# ---------------------------------------------------------------- the platform

# The vaults this run created, by part, taken from their VaultCreated events: anyone can create a vault, so the newest
# one on the factory need not be ours.
CREATED_FILE = os.path.join(HERE, "local.vaults.json" if LOCAL else "rehearsal.vaults.json")
CHECKED = {}


def platform(name):
    return json.load(open(DEPLOYMENT))[name]


def V():
    """The vault of the part (A, B or D), as its first step created it; checked to be led by W1."""
    created = json.load(open(CREATED_FILE)) if os.path.exists(CREATED_FILE) else {}
    if PART not in created:
        raise Stop(f"no vault {PART} yet: run {PART}1 first")
    vault = created[PART]
    if CHECKED.get(PART) != vault:
        if f"0x{get(vault, 'leader()'):040x}" != ENV["W1"].lower():
            raise Stop(f"{vault} is not led by W1")
        CHECKED[PART] = vault
    return vault


def create(name, mode, agent, markets, hype, lockup=0):
    settings = f"({name},{name},{mode},2000,0,0,0,10000,100,100,5000,{agent},{markets},{lockup},0,30000)"  # exposure cap 3x
    factory = platform("factory")
    fee = get(factory, "creationFee()")
    send("w1", USDC, "approve(address,uint256)", factory, 100 * U)
    receipt = send("w1", factory, CREATE, settings, 100 * U, value=fee + hype)
    vault = next("0x" + e["topics"][1][-40:] for e in receipt["logs"]
                 if e["address"].lower() == factory.lower() and e["topics"][0] == VAULT_CREATED)
    created = json.load(open(CREATED_FILE)) if os.path.exists(CREATED_FILE) else {}
    json.dump({**created, PART: vault}, open(CREATED_FILE, "w"))
    say("  vault", V())


# The guards as the site sets them (web/lib/config/constants.ts): a deposit refuses a share price more than 1% above the
# quote, a withdrawal pays at least the simulated amount less 0.5%.
DEPOSIT_PRICE_ROOM_BPS, WITHDRAW_SLIPPAGE_BPS = 100, 50


def deposit(usd):
    """W2 deposits `usd`: approves exactly that, with the site's price guard."""
    send("w2", USDC, "approve(address,uint256)", V(), usd * U)
    most = get(V(), "sharePrice()") * (10_000 + DEPOSIT_PRICE_ROOM_BPS) // 10_000
    send("w2", V(), "deposit(uint256,uint256)", usd * U, most)


def shares(usd):
    return usd * U * 10**30 // get(V(), "sharePrice()") + 1


def records():
    """Whether it is paid and the USDC owed, for every withdrawal record of the vault."""
    count = get(V(), "nextWithdrawalId()")
    return [(bool(r[2]), r[6]) for r in read([(V(), WITHDRAWAL + word(i)) for i in range(count)])] if count else []


def withdraw(who, amount, by, markets="[]"):
    """`who` withdraws `amount` shares; `by` calls processWithdrawal until every record is paid (the refund of a closing
    cost is a record of its own). Returns the USDC received, what was held back for the closes and their measured cost."""
    before, first, calls = usdc(ENV[who.upper()]), len(records()), 0
    r = Record(held=0, cost=None)

    def act():
        nonlocal calls
        n = amount()
        # The least it accepts, as the site: the amount the same call pays now (less the worst-case closing cost the
        # contract holds back), less 0.5%.
        call = {"from": ENV[who.upper()], "to": V(), "data": cast("calldata", "withdraw(uint256,uint256,uint32[])", n, 0, markets)}
        least = int(rpc("eth_call", call, "latest"), 16) * (10_000 - WITHDRAW_SLIPPAGE_BPS) // 10_000
        send(who, V(), "withdraw(uint256,uint256,uint32[])", n, least, markets)
        r.held = get(V(), "totalHeld()") / U
        for _ in range(20):
            left = [i for i, (paid, _) in enumerate(records()) if not paid]
            if not left:
                break
            for i in left:
                time.sleep(2)
                for e in send(by, V(), "processWithdrawal(uint256,uint32[])", i, markets)["logs"]:
                    if e["topics"][0] == COST_SETTLED:
                        r.cost = (r.cost or 0) + int(e["data"][2:66], 16) / U
                calls += 1

    r.samples = during(act, 3)
    owed = records()
    r.received = got(who.upper(), before)
    ok("every withdrawal record paid", all(paid for paid, _ in owed), f"{calls} calls of processWithdrawal")
    ok("received exactly what the records owe", r.received == sum(usd for _, usd in owed[first:]) / U, f"{r.received:.6f}")
    return r


def distribute():
    """distribute until a call after the first payment brings nobody anything."""
    paid = False
    for _ in range(8):
        before = usdc(ENV["W1"]), usdc(ENV["W2"])
        send("w2", V(), "distribute(uint256)", 25)
        time.sleep(2)
        moved = (usdc(ENV["W1"]), usdc(ENV["W2"])) != before
        if paid and not moved:
            return
        paid = paid or moved


def resting():
    """HyperCore ids of the vault's resting orders, by coin."""
    return {o["coin"]: o["oid"] for o in post(INFO, {"type": "openOrders", "user": V()})}


def stop():
    """triggerEmergency by W1, with a cancel for every resting order. Works at any moment of either vault."""
    asset = {"@107": 10107, "xyz:NVDA": PERPS["NVDA"][0], **{coin: PERPS[coin][0] for coin in PERPS}}
    orders = resting()
    if unknown := [coin for coin in orders if coin not in asset]:
        raise Stop(f"resting orders on {unknown}: cancel them by hand with the vault's cancelOrder, then run the step again")
    send("w1", V(), "triggerEmergency(uint256,uint32[],uint32[],uint64[])", 0, "[159]" if PART == "B" else "[]",
         json.dumps([asset[coin] for coin in orders]), json.dumps(list(orders.values())))


def close_rest(wait=60):
    """After the stop: a round of closes a minute while anything is left. Returns how many it took."""
    for rounds in range(6):
        s = snap(V())
        if not any(s.position.values()) and (PART == "B" or s.hype_usd < 10 * U):  # HyperCore's smallest spot order
            break
        time.sleep(wait)
        during(lambda: send("w2", V(), "emergencyClose(uint32[])", "[159]" if PART == "B" else "[]"), 3)
        wait = 60
    s = snap(V())
    ok("no positions", not any(s.position.values()), f"{rounds} rounds of emergencyClose")
    return s


def recover(kind, args="0x"):
    send("w2", V(), "recover(uint8,bytes)", kind, args)


def got(who, before):
    return (usdc(ENV[who]) - before) / U


# ---------------------------------------------------------------- vault A: Strict


def A1():
    "W1 creates vault A: Strict, the site's defaults, six markets, seed 100 USDC, 0.05 HYPE"
    create("RHA", 1, ZERO, "[0,1,5,159,110002,10107]", 5 * 10**16)
    s = during(after=12)
    ok("the whole seed is margin", s[-1].perp == 100 * U, s[-1].perp / U)
    ok("HYPE left for transfers", s[-1].hype > 2 * 10**6, s[-1].hype / 1e8)
    steady("creation", s, 10**18, 5)


def A2():
    "W2 deposits 100"
    price = snap(V()).price
    s = during(lambda: deposit(100), 12, every=1.1)
    steady("deposit", s, price, 0.1)
    worth = get(V(), "balanceOf(address)", ENV["W2"]) * price / 1e36
    ok("shares worth 99.99 at the price before", abs(worth - 99.99) < 0.1, f"{worth:.4f}")
    ok("all of it is margin", s[-1].perp == 199_990_000, s[-1].perp / U)


def A3():
    "W2 withdraws 20 from a vault without positions"
    received = withdraw("w2", lambda: shares(20), "w1").received
    ok("20 USDC", abs(received - 20) < 0.01, received)


def A4():
    "short 60 USD of the HYPE perp"
    size = []
    s = during(lambda: size.append(order("HYPE", False, 60)))
    ok("filled whole", s[-1].position["HYPE"] == size[0], s[-1].position["HYPE"] / 100)


def A5():
    "W2 withdraws 40: its share of the position is closed"
    r = withdraw("w2", lambda: shares(40), "w1")
    first, last = r.samples[0], r.samples[-1]
    closed, share = last.position["HYPE"] - first.position["HYPE"], -first.position["HYPE"] * 40 * U / first.nav
    ok("its share of the position closed", abs(closed - share) <= 1, f"{closed / 100} HYPE of {share / 100:.3f}")
    ok("charged the measured closing cost, not the worst case", r.cost is not None and r.cost < r.held / 2, f"{r.cost} of {r.held} held back")
    ok("about 40 USDC", abs(r.received - 40) < 0.3, r.received)


def A6():
    "W1 moves 5 USD more than is free: HyperCore must refuse the whole transfer"
    before = snap(V())
    s = during(lambda: send("w1", V(), "moveUsdc(uint64,bool)", before.free + 5 * U, "false"))
    ok("nothing moved", s[-1].spot == before.spot and abs(s[-1].perp - before.perp) < U, f"spot {s[-1].spot / U}")


def A7():
    "47 USDC to spot, 75 to dex 1; buy 45 USD of HYPE spot and 46 of NVDA"
    before = snap(V())

    def move():
        send("w1", V(), "moveUsdc(uint64,bool)", 47 * U, "false")
        send("w1", V(), "moveDexUsdc(uint32,uint64,bool)", 1, 75 * U, "true")

    s = during(move)
    steady("moves", s, before.price, 0.5)
    ok("USDC on spot and on dex 1", s[-1].spot - before.spot == 47 * U and s[-1].dex == 75 * U, f"{s[-1].spot / U}, {s[-1].dex / U}")
    size = []
    s = during(lambda: size.extend((order("HYPE/USDC", True, 45), order("NVDA", True, 46))))
    bought = (s[-1].hype - before.hype) / 1e6
    ok("HYPE spot filled whole", bought > size[0] * 0.998, f"{bought / 100:.4f} of {size[0] / 100}")
    ok("NVDA filled whole", s[-1].position["NVDA"] == size[1], s[-1].position["NVDA"] / 1000)


def A8():
    "W2 withdraws everything: its share of three markets on two dexes"
    held = get(V(), "balanceOf(address)", ENV["W2"])
    worth = held * get(V(), "sharePrice()") / 1e36
    r = withdraw("w2", lambda: held, "w1")
    ok("W2 has no shares left", get(V(), "balanceOf(address)", ENV["W2"]) == 0)
    ok("charged the measured closing cost, not the worst case", r.cost is not None and r.cost < r.held / 2, f"{r.cost} of {r.held} held back")
    ok("its shares' value less at most 0.3%", worth * 0.997 < r.received < worth * 1.003, f"{r.received:.4f} of {worth:.4f}")


def A9():
    "W2 deposits 60 while positions are open"
    price = snap(V()).price
    s = during(lambda: deposit(60), 12, every=1.1)
    steady("deposit", s, price, 0.5)


def A10():
    "12.4 USD each of BTC, ETH and SOL; a BTC buy and a HYPE spot sale that rest"
    size = []

    def orders():
        size.extend(order(coin, True, 12.4) for coin in ("BTC", "ETH", "SOL"))
        order("BTC", True, 12.4, 2, 1)
        order("HYPE/USDC", False, 12.8, 2, 2)

    s = during(orders)
    ok("three positions filled whole", [s[-1].position[c] for c in ("BTC", "ETH", "SOL")] == size, size)
    ok("two resting orders", set(resting()) == {"BTC", "@107"}, resting())


def A11():
    "W1 stops the vault: two cancels and six closes in one transaction"
    s = during(stop, 6)[-1]
    ok("stopped", s.stopped)
    # Checklist item 46 is whether the stop's own transaction does it all; noted, not failed: the way out goes on.
    say(f"  NOTE item 46: after the stop transaction, positions {s.position}, resting orders {resting()}")
    s = close_rest()
    ok("HYPE sold, less than 10 USD of it left", s.hype_usd < 10 * U, f"{s.hype / 1e8} HYPE")
    ok("no resting orders", not resting(), resting())


def A12():
    "distribute pays both holders"
    held = [get(V(), "balanceOf(address)", ENV[w]) for w in ("W1", "W2")]
    before = [usdc(ENV[w]) for w in ("W1", "W2")]
    s = during(distribute, 2)
    each = [got(w, b) / (h / 1e18) for w, b, h in zip(("W1", "W2"), before, held) if h]
    ok("the same per share to every holder", max(each) - min(each) < 1e-5 * max(each), ", ".join(f"{x:.6f}" for x in each))
    left = s[-1].evm + s[-1].spot + s[-1].perp + s[-1].dex
    ok("nothing but unsold HYPE left", left < U / 10, f"{left / U} USDC, {s[-1].hype / 1e8} HYPE")


# ---------------------------------------------------------------- vault B: Agent


def B1():
    "W1 creates vault B: Agent, key K1, seed 100 USDC, 0.05 HYPE; anyone activates it"
    create("RHB", 0, ENV["K1"], "[]", 5 * 10**16)
    during(after=5)
    s = during(lambda: send("w2", V(), "activate()"))
    ok("price is exactly 1", s[-1].price == 10**18, s[-1].price / 1e18)


def B2():
    "K1 sets 1x and buys 85 USD of the HYPE perp"
    result = []
    s = during(lambda: result.extend((key(1, "leverage", 159, 1), *key_order(1, True, 85))))
    ok("K1 trades for the vault", result[:2] == [True, True] and s[-1].position["HYPE"] == result[2], s[-1].position["HYPE"] / 100)
    ok("less than 20 USDC free", s[-1].free < 20 * U, s[-1].free / U)


def B3():
    "W1 withdraws 40, more than is free: positions close and pay"
    r = withdraw("w1", lambda: shares(40), "w2", "[159]")
    size = [x.position["HYPE"] for x in (r.samples[0], r.samples[-1])]
    ok("part of the position closed", 0 < size[1] < size[0], f"{(size[0] - size[1]) / 100} of {size[0] / 100}")
    ok("about 40 USDC", abs(r.received - 40) < 0.5, r.received)


def B4():
    "K2 replaces K1"
    size = snap(V()).position["HYPE"]
    during(lambda: send("w1", V(), "setAgent(address)", ENV["K2"]), 4)
    ok("K1 is refused", not key_order(1, False, 12, "ro")[0])
    took, sold = key_order(2, False, 25, "ro")
    time.sleep(2)
    ok("K2 trades", took and snap(V()).position["HYPE"] == size - sold, snap(V()).position["HYPE"] / 100)


def B5():
    "K2 tries to take 1 USDC out"
    before = snap(V())
    ok("agentSendAsset to W2, withdraw3 and usdSend refused", key(2, "steal", ENV["W2"], 1))
    time.sleep(3)
    now = snap(V())
    ok("nothing left the vault", abs(now.nav - before.nav) < U / 2, f"{now.nav / U:.4f} after {before.nav / U:.4f}")


def B6():
    "K2 switches the account to unified mode; anyone puts it back"
    before, flat = snap(V()), []

    def unify():
        if not key(2, "mode", "unified"):  # perhaps not with a position open
            flat.append(before.position["HYPE"])
            key_order(2, False, 0, "ro", lots=flat[0])
            time.sleep(2)
            ok("unified mode set without a position", key(2, "mode", "unified"))

    s = during(unify)
    steady("unified mode counts nothing twice", s, before.price, 0.7)
    s = during(lambda: recover(5))
    steady("standard mode", s, before.price, 0.7)
    mode = post(INFO, {"type": "userAbstraction", "user": V()})
    ok("the mode is standard, the vault works on", mode == "disabled" and not s[-1].stopped, mode)
    if flat:
        key(2, "send", "spot", "main", s[-1].spot // U)
        time.sleep(3)
        ok("K2 buys the position back", key_order(2, True, 0, lots=flat[0])[0])


def hide(usd, *action):
    """K2 puts money where the NAV does not count it. False: HyperCore refused, so there is nothing to bring back."""
    before, took = snap(V()), []
    s = during(lambda: took.append(key(2, *action)))
    if not took[0]:
        say("  NOTE: HyperCore refused, a key cannot do this; write it down, the steps go on without it")
        return None
    ok("the NAV no longer counts it", abs(before.nav - s[-1].nav - usd * U) < U / 2, f"{s[-1].nav / U:.4f} after {before.nav / U:.4f}")
    return before


def B7():
    "K2 hides 12 USDC on dex 1; anyone brings them back"
    before = hide(12, "send", "spot" if snap(V()).spot >= 12 * U else "main", "xyz", 12)
    if before:
        s = during(lambda: recover(1, "0x" + word(1)))
        ok("back in the NAV, the vault works on", abs(before.nav - s[-1].nav) < U / 2 and not s[-1].stopped, f"{s[-1].nav / U:.4f}")


def B8():
    "K2 lends 10 USDC; anyone recalls them, which stops the vault and the key"
    if snap(V()).spot < 10 * U:
        key(2, "send", "main", "spot", 10)
        time.sleep(3)
    before = hide(10, "lend", 10)
    if before:
        s = during(lambda: recover(4))
        ok("the money is back", abs(before.nav - s[-1].nav) < U / 2, f"{s[-1].nav / U:.4f}")
    else:
        s = during(stop)
    ok("stopped", s[-1].stopped)
    ok("K2 is refused", not key_order(2, False, 12, "ro")[0])


def B9():
    "anyone closes the position and pays the holder"
    b = usdc(ENV["W1"])
    if not snap(V()).stopped:
        during(stop)
    close_rest(wait=0)
    s = during(distribute, 2)
    ok("everything paid out", s[-1].nav < U / 20, f"{got('W1', b):.4f} to W1, {s[-1].nav / U:.4f} left")


# ---------------------------------------------------------------- part C: a deposit into a Hyperliquid vault


def account():
    return "0x" + rpc("eth_call", {"to": platform("accountFactory"), "data": cast("calldata", "accountOf(address)", ENV["W2"])}, "latest")[-40:]


def where():
    """Equity in the Hyperliquid vault, USDC on HyperCore outside it, USDC to claim on HyperEVM."""
    raw = rpc("eth_call", {"to": account(), "data": cast("calldata", "position(address)", ENV["TARGET"])}, "latest")[2:]
    equity, _, free, claimable = (int(raw[i:i + 64], 16) for i in range(0, 256, 64))
    say(f"  in the vault {equity / U:.4f}, on HyperCore {free / U:.4f}, to claim {claimable / U:.4f}")
    return equity, free, claimable


def until(what, test, seconds=60):
    """Reads the account every 2 s until `test` holds: HyperCore runs a vault transfer seconds after the block."""
    for _ in range(seconds // 2):
        position = where()
        if test(*position):
            return position
        time.sleep(2)
    raise Stop(f"{what} after {seconds} s{refused(account())}")


def refused(user):
    """HyperCore's answer to the user's latest action, from the explorer EXPLORER names (knowledge X13): the ledger shows
    only actions that ran. Empty without EXPLORER (the local chain)."""
    if not ENV.get("EXPLORER"):
        return ""
    try:
        txs = post(ENV["EXPLORER"], {"type": "userDetails", "user": user}).get("txs", [])
    except Exception:
        return ""
    error = next((tx.get("error") for tx in txs[:2] if tx.get("error")), None)
    return f"; HyperCore: {error}" if error else ""


def take_out(usd=0, units=None):
    """`usd` whole USDC out of the vault, or `units` of 1e-6 USDC."""
    b = usdc(ENV["W2"])
    on_core = where()[1]
    send("w2", account(), "withdraw(address,uint64)", ENV["TARGET"], usd * U if units is None else units)
    until("nothing out of the vault", lambda equity, free, claimable: free > on_core)
    send("w2", account(), "collect()")
    until("nothing on HyperEVM", lambda equity, free, claimable: claimable > 0 and free == 0)
    send("w1", account(), "claim()")
    return got("W2", b)


def C1():
    "W2 puts 20 USDC into the Hyperliquid vault TARGET through VaultAccountFactory"
    target = post(INFO, {"type": "vaultDetails", "vaultAddress": ENV["TARGET"]})
    ok("TARGET takes deposits", target["allowDeposits"] and not target["isClosed"], target["name"])
    if FAILED:
        return
    send("w1", platform("accountFactory"), "setGasPerAccount(uint256)", 3 * 10**16)
    send("w1", platform("accountFactory"), value=3 * 10**16)
    send("w2", USDC, "approve(address,uint256)", platform("accountFactory"), 20 * U)
    send("w2", platform("accountFactory"), "deposit(address,uint256)", ENV["TARGET"], 20 * U)
    until("the deposit has not arrived", lambda equity, free, claimable: free > 0)
    send("w1", account(), "investPending()")
    equity = until("nothing in the vault", lambda equity, free, claimable: equity > 0)[0]
    ok("20 USDC in the vault", abs(equity - 20 * U) < U / 5, equity / U)


def C2():
    "a day later: W2 takes 10 out"
    taken = take_out(10)
    ok("10 USDC received, less the vault leader's share of the profit", 9.8 < taken < 10.001, f"{taken:.4f}")


# HyperCore refuses a vault withdrawal that leaves less than $5 in the vault ("Vault deposits must be at least $5.") and
# one above the equity as it is when the transfer runs, about 4 s after the block ("Insufficient vault equity for
# withdrawal"). A contract cannot read the equity of that moment, so the whole equity goes out only if it matches to
# the micro-USDC; on mainnet 2026-12-24 none of 12 tries did (errors from the explorer's userDetails). C3 takes all but
# LEAVE, which works every time; the rest stays with the account until the vault holds no positions.
LEAVE = 5_500_000


def C3():
    "W2 takes out all but 5.5 USDC: HyperCore takes a whole exit only at the exact equity"
    rest = where()[0]
    taken = take_out(units=rest - LEAVE)
    equity, free, claimable = where()
    ok("all but 5.5 USDC received", (rest - LEAVE) / U * 0.98 < taken < (rest - LEAVE) / U * 1.01,
       f"{taken:.4f} of {(rest - LEAVE) / U:.4f}")
    ok("nothing on the way, about 5.5 USDC left in the vault", not free and not claimable and 5 * U < equity < 6 * U,
       f"{equity / U:.4f} left")


def end():
    "W1 closes the platform and takes its money"
    factory, accounts, router = (platform(n) for n in ("factory", "accountFactory", "feeRouter"))
    send("w1", factory, "setCreationPaused(bool)", "true")
    send("w1", accounts, "setDepositsPaused(bool)", "true")
    hype = {who: int(rpc("eth_getBalance", who, "latest"), 16) for who in (accounts, router)}
    if hype[accounts]:
        send("w1", accounts, "withdrawGas(address,uint256)", ENV["W1"], hype[accounts])
    if hype[router]:
        send("w1", router, "withdrawHype(address,uint256)", ENV["W1"], hype[router])
    if usdc(router):
        send("w1", router, "withdraw(address,address,uint256)", USDC, ENV["W1"], usdc(router))


# ---------------------------------------------------------------- vault D: a lock-up

LOCKUP = 120


def refusal(who, signature, *args):
    """The vault's answer to a call from `who`, without sending it: the contract's error, or "" if it would pass."""
    try:
        rpc("eth_call", {"from": ENV[who.upper()], "to": V(), "data": cast("calldata", signature, *args)}, "latest")
        return ""
    except Stop as e:
        return str(e)


def D1():
    "W1 creates vault D with a 2-minute lock-up; W2 deposits 20 and can take them out only when it ends"
    create("RHD", 0, ZERO, "[]", 5 * 10**16, lockup=LOCKUP)
    during(after=5)
    send("w2", V(), "activate()")
    deposit(20)
    held, until = get(V(), "balanceOf(address)", ENV["W2"]), get(V(), "lockedUntil(address)", ENV["W2"])
    now = int(rpc("eth_getBlockByNumber", "latest", False)["timestamp"], 16)
    ok("locked for the lock-up from the deposit", 0 < until - now <= LOCKUP, f"{until - now} s left")
    answer = refusal("w2", "withdraw(uint256,uint256,uint32[])", held, 0, "[]")
    ok("a withdrawal within the lock-up is refused", "SharesLocked" in answer, answer)
    # Chain time, not the clock: a block on or after `until` takes the withdrawal.
    time.sleep(until - now + 5)
    r = withdraw("w2", lambda: held, "w2")
    ok("after the lock-up W2 takes it all out", 19.9 < r.received <= 20, f"{r.received:.6f}")


def D2():
    "the lock-up keeps nobody in after a stop: W2 deposits 10, W1 stops vault D, distribute pays both at once"
    deposit(10)
    answer = refusal("w2", "withdraw(uint256,uint256,uint32[])", get(V(), "balanceOf(address)", ENV["W2"]), 0, "[]")
    ok("W2 is within the lock-up", "SharesLocked" in answer, answer)
    before = [usdc(ENV[w]) for w in ("W1", "W2")]
    s = during(stop, 3)
    ok("stopped", s[-1].stopped)
    s = during(distribute, 2)
    paid = [got(w, b) for w, b in zip(("W1", "W2"), before)]
    ok("W2 paid within its lock-up", 9.9 < paid[1] <= 10, f"{paid[1]:.6f}")
    ok("W1 has its seed back", 99.5 < paid[0] <= 100, f"{paid[0]:.6f}")
    left = s[-1].evm + s[-1].spot + s[-1].perp + s[-1].dex
    ok("nothing but HYPE left", left < U / 10, f"{left / U} USDC")


# ---------------------------------------------------------------- the command line


def check(step=""):
    # Dear gas or a wide gap must not keep anyone in: the ways out (A11, A12, B9, C3) do not depend on them.
    gwei, way_out = int(rpc("eth_gasPrice"), 16) / 1e9, step in ("A11", "A12", "B9", "C3")
    ok("gas price" if way_out else f"gas under {MAX_GWEI} gwei", way_out or gwei < MAX_GWEI, f"{gwei:.2f}")
    try:
        ok("W1 sends to small blocks", not rpc("eth_usingBigBlocks", ENV["W1"]))
    except Stop:
        say("  this RPC cannot say whether W1 sends to small blocks")
    # A withdrawal that closes measures its cost only within one clock hour: funding is paid on the hour.
    left = 60 - time.gmtime().tm_min
    if step in ("", "A5", "A8"):
        ok("over 3 minutes to the full hour", left > 3, f"{left} min")
    coins = {"": PERPS, "A1": PERPS, "A10": PERPS, **{f"A{i}": ["HYPE"] for i in (4, 5, 6)},
             **{f"A{i}": ["HYPE", "NVDA"] for i in (7, 8, 9)}, **{f"B{i}": ["HYPE"] for i in range(1, 9)}}.get(step, [])
    prices = read([core(p, PERPS[coin][0] % 100000) for coin in coins for p in (0x806, 0x807)]) if coins else []
    for coin, mark, oracle in zip(coins, prices[::2], prices[1::2]):
        gap = (mark[0] / oracle[0] - 1) * 100
        ok(f"{coin} mark within 0.3% of the oracle", abs(gap) <= 0.3, f"{gap:+.3f}%")


def balances():
    who = {"W1": ENV["W1"], "W2": ENV["W2"], "FeeRouter": platform("feeRouter")}
    r = read([call for a in who.values() for call in ((USDC, "70a08231" + word(a)), (MULTICALL, "4d2301cc" + word(a)))])
    say("  " + ", ".join(f"{name} {r[2 * i][0] / U:.6f} USDC {r[2 * i + 1][0] / 1e18:.6f} HYPE" for i, name in enumerate(who)))


def platform_check():
    """The chain and the platform are the ones the settings name: the chain id, code at the factory, W1 its owner."""
    chain = int(rpc("eth_chainId"), 16)
    if chain != CHAIN_ID:
        raise Stop(f"RPC is chain {chain}, the settings say {CHAIN_ID}")
    factory = platform("factory")
    if rpc("eth_getCode", factory, "latest") in ("0x", ""):
        raise Stop(f"no factory at {factory} ({DEPLOYMENT})")
    if f"0x{get(factory, 'owner()'):040x}" != ENV["W1"].lower():
        raise Stop(f"W1 does not own the factory at {factory}")


def main():
    global PART
    steps = {n: f for n, f in globals().items() if (n[0] in "ABCD" and n[1:].isdigit()) or n == "end"}
    names = [a for a in sys.argv[1:] if a not in ("--local", "--wait")]
    if names[:1] == ["watch"] and len(names) > 1:
        PART = "A"
        return during(after=float(names[2]) if len(names) > 2 else 20, vault=names[1])
    if names == ["check"]:
        check()
        return balances()
    names = [n for a in names for n in ([s for s in steps if s[0] == a] if a in ("A", "B") else [a])]
    if not names or any(n not in steps for n in names):
        sys.exit(__doc__)
    platform_check()
    for name in names:
        PART = name[0]
        say(f"\n{name}  {time.strftime('%Y-%m-%d %H:%M:%S', time.gmtime())} UTC  {steps[name].__doc__}")
        check(name)
        # The checks send nothing: waiting on them is safe.
        for _ in range(60 if "--wait" in sys.argv else 0):
            if not FAILED:
                break
            say(f"  waiting a minute: {'; '.join(FAILED)}")
            FAILED.clear()
            time.sleep(60)
            check(name)
        if not FAILED:
            steps[name]()
            balances()
            # Several of the contract's rules look 10 blocks back: the next step must not see this one.
            time.sleep(max(0, LAST.time + 12 - time.time()))
            while SPENT and int(rpc("eth_blockNumber"), 16) < LAST.block + 12:
                time.sleep(1)
        if FAILED:
            say(f"{name} FAILED: {'; '.join(FAILED)}. Look it up in docs/MAINNET_RUN.md before going on.")
            break
        say(f"{name} passed, gas {sum(SPENT) / 1e18:.6f} HYPE")
        SPENT.clear()


if __name__ == "__main__":
    try:
        main()
    except Stop as e:
        FAILED.append(str(e))
        say(f"STOPPED: {e}")
    sys.exit(1 if FAILED else 0)
