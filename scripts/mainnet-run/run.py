#!/usr/bin/env python3
"""The whole mainnet rehearsal of docs/MAINNET_RUN.md from one funded wallet.

  python3 run.py setup            once: wallets W1 and W2, API keys K1 and K2, rehearsal.env, npm install, forge build;
                                  prints W1, the only address to fund
  python3 run.py day1             W1 funds W2, deploys the platform and the allowlist, then parts A, B and C1
  python3 run.py day2 [ADDRESS]   a day after C1: C2, C3 and closing; W2 sends everything to W1, then W1 to ADDRESS
  python3 run.py status           what is done, the balances
  python3 run.py production       the real platform from contracts/deploy.env: OWNER (the multisig) owns it, W1 only pays
                                  the gas; then allowlist.safe.json for the multisig to sign
  --local                         against local.py: no setup and no deploy, local.py does them
  --retry                         runs again the step that failed. Only once the log has been read: some of its
                                  transactions may have gone through

Every step is a run of rehearsal.py. The ones that passed are kept in rehearsal.state.json, so day1 or day2 started again
go on from the first one that did not. Everything printed also goes to rehearsal.log.
"""
import json, os, re, secrets, shutil, subprocess, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
CONTRACTS = os.path.normpath(os.path.join(HERE, "../../contracts"))
LOCAL = "--local" in sys.argv
SETTINGS = os.path.join(HERE, "local.env" if LOCAL else "rehearsal.env")
STATE_FILE = os.path.join(HERE, "local.state.json" if LOCAL else "rehearsal.state.json")
WALLETS = os.path.expanduser("~/.openvaults-rehearsal")
PASSWORD = os.path.join(WALLETS, "password")

U = 10**6
HYPE = 10**18
# What W1 starts with, and what it gives W2 (docs/MAINNET_RUN.md section 2), with room for gas and price moves.
FUND_USDC, FUND_HYPE = 230, 0.4
W2_USDC, W2_HYPE = 110, 0.05
W1_LEAST_USDC, W1_LEAST_HYPE = 220, 0.33
HYPE_TO_CORE = "0x2222222222222222222222222222222222222222"
# Locally the deploy, the allowlist and W1's HyperCore account are local.py's.
DAY1 = ["fund"] + ([] if LOCAL else ["core", "deploy", "allowlist"])
LOCK = 86400 + 60  # Hyperliquid's lock on a deposit into TARGET, one day, and a minute for clocks


def say(*words):
    line = " ".join(str(w) for w in words)
    print(line, flush=True)
    with open(os.path.join(HERE, "rehearsal.log"), "a") as log:
        log.write(line + "\n")


def run(command, cwd=HERE, env=None, quiet=False):
    return subprocess.run(command, cwd=cwd, env=env, text=True, capture_output=quiet)


def cast(*args):
    out = run(["cast", *map(str, args)], quiet=True)
    if out.returncode:
        sys.exit(f"cast {args[0]} {args[1] if len(args) > 1 else ''}: {out.stderr.strip()}")
    return out.stdout.strip()


# ---------------------------------------------------------------- setup


def setup():
    if os.path.exists(SETTINGS):
        sys.exit(f"{SETTINGS} is there already; W1 is {settings()['W1']}. Delete it only for a new run with new wallets")
    os.makedirs(WALLETS, mode=0o700, exist_ok=True)
    if not os.path.exists(PASSWORD):
        with open(os.open(PASSWORD, os.O_WRONLY | os.O_CREAT, 0o600), "w") as f:
            f.write(secrets.token_hex(16))
    address = {}
    for name in ("w1", "w2"):
        if not os.path.exists(os.path.join(WALLETS, name)):
            cast("wallet", "new", WALLETS, name, "--unsafe-password", open(PASSWORD).read())
        address[name] = cast("wallet", "address", "--keystore", os.path.join(WALLETS, name), "--password-file", PASSWORD)
    keys = [json.loads(cast("wallet", "new", "--json"))["data"][0] for _ in range(2)]
    signer = lambda name: f'"--keystore {WALLETS}/{name} --password-file {PASSWORD}"'
    text = f"""# Written by run.py setup. Holds the API keys K1 and K2: never commit or share it.
CHAIN_ID=999
RPC=https://rpc.hyperliquid.xyz/evm
INFO=https://api.hyperliquid.xyz/info
EXCHANGE=https://api.hyperliquid.xyz                 # keys.mjs signs to $EXCHANGE/exchange
EXPLORER=https://rpc.hyperliquid.xyz/explorer         # HyperCore's answer to each action, for the log
DEPLOYMENT={CONTRACTS}/deployments/999.json
SIGNER_W1={signer("w1")}
SIGNER_W2={signer("w2")}
CLIENT="node {HERE}/keys.mjs"
GAS_CAP=2900000                                      # a small block holds 3M
MAX_GWEI=2                                           # steps other than the ways out wait above this gas price
W1={address["w1"]}
W2={address["w2"]}
K1={keys[0]["address"]}
K1_KEY={keys[0]["private_key"]}
K2={keys[1]["address"]}
K2_KEY={keys[1]["private_key"]}
TARGET=0x07fd993f0fa3a185f7207adccd29f7a87404689d   # the Hyperliquid vault of part C, "L/S Grids", lock 1 day
# The rehearsal's platform: Deploy.s.sol takes these
CREATION_FEE=1500000000000000
MIN_CORE_GAS=50000000000000000
PLATFORM_ENTRY_FEE_PPM=100
PLATFORM_TRADE_FEE_BPS=1
PLATFORM_FEE_SHARE_BPS=500
REFERRAL_CREATION_SHARE_BPS=3000
REFERRAL_ENTRY_SHARE_BPS=3000
REFERRAL_PERF_SHARE_BPS=3000
REFERRAL_TRADE_SHARE_BPS=3000
REFERRAL_DURATION_DAYS=365
REFEREE_DISCOUNT_DAYS=30
ACCOUNT_ENTRY_FEE_BPS=1
BUILDER=0x0000000000000000000000000000000000000000
BUILDER_MAX_FEE_RATE=50
"""
    with open(os.open(SETTINGS, os.O_WRONLY | os.O_CREAT, 0o600), "w") as f:
        f.write(text)
    web = os.path.join(HERE, "../../web")  # keys.mjs loads its packages from web/node_modules
    if not os.path.isdir(os.path.join(web, "node_modules")) and run(["npm", "install"], cwd=web).returncode:
        sys.exit("npm install failed")
    if run(["forge", "build"], cwd=CONTRACTS).returncode:
        sys.exit("forge build failed")
    say(f"\nThe wallets are in {WALLETS}, the settings in {SETTINGS}.")
    say(f"Send to W1 {address['w1']} on HyperEVM (chain 999): {FUND_USDC} USDC and {FUND_HYPE} HYPE.")
    say("USDC is 0xb88339CB7199b77E23DB6E890353E22632Ba630f. Then: python3 run.py day1")


def settings():
    values = {}
    for line in open(SETTINGS):
        if line[:1].isalpha():
            name, _, value = line.partition("=")
            values[name] = value.split("#")[0].strip().strip('"')
    return values


# ---------------------------------------------------------------- state


def state():
    return json.load(open(STATE_FILE)) if os.path.exists(STATE_FILE) else {"done": [], "failed": None}


def save(s):
    json.dump(s, open(STATE_FILE, "w"), indent=1)


def stage(s, name, action):
    """Runs a stage once: one that passed is skipped, one that failed stops everything until --retry."""
    if name in s["done"]:
        return
    if s["failed"] == name and "--retry" not in sys.argv:
        sys.exit(f"{name} failed before. Send rehearsal.log; run with --retry only once it has been read")
    s["failed"] = name
    save(s)
    say(f"\n== {name}  {time.strftime('%Y-%m-%d %H:%M:%S', time.gmtime())} UTC")
    if not action():
        say(f"{name} FAILED. Send rehearsal.log; do not run it again before that")
        sys.exit(1)
    s["done"].append(name)
    s["failed"] = None
    save(s)


def step(name):
    """One step of rehearsal.py; --wait holds it while gas is dear or the hour is about to turn."""
    return lambda: run([sys.executable, "rehearsal.py", *(["--local"] if LOCAL else []), "--wait", name]).returncode == 0


# ---------------------------------------------------------------- day 1


def hype(who):
    return int(R.rpc("eth_getBalance", who, "latest"), 16)


def lacking():
    """What W2 lacks of 110 USDC and 0.05 HYPE. Stops, with nothing sent, if W1 would keep too little after giving it."""
    w1, w2 = R.ENV["W1"], R.ENV["W2"]
    usdc = max(0, W2_USDC * U - R.usdc(w2))
    gas = max(0, int(W2_HYPE * HYPE) - hype(w2))
    have_usdc, have_hype = R.usdc(w1), hype(w1)
    if have_usdc - usdc < (W1_LEAST_USDC - W2_USDC) * U or have_hype - gas < (W1_LEAST_HYPE - W2_HYPE) * HYPE:
        sys.exit(f"W1 {w1} has {have_usdc / U:.2f} USDC and {have_hype / HYPE:.4f} HYPE on HyperEVM; it needs "
                 f"{W1_LEAST_USDC} USDC and {W1_LEAST_HYPE} HYPE ({FUND_USDC} and {FUND_HYPE} leave room). Nothing was sent")
    return usdc, gas


def balances():
    """rehearsal.py's table, which needs the deployment; before it only the wallets."""
    if os.path.exists(R.DEPLOYMENT):
        return R.balances()
    for name in ("W1", "W2"):
        who = R.ENV[name]
        say(f"{name}: {R.usdc(who) / U} USDC, {int(R.rpc('eth_getBalance', who, 'latest'), 16) / HYPE} HYPE")


def fund():
    """W1 gives W2 what it lacks."""
    w2 = R.ENV["W2"]
    usdc, gas = lacking()
    if usdc:
        R.send("w1", R.USDC, "transfer(address,uint256)", w2, usdc)
    if gas:
        R.send("w1", w2, value=gas)
    balances()
    return True


def core():
    """W1's HyperCore account: big blocks cannot be switched on without it. The HyperCore fee for a new account comes
    out of this HYPE."""
    R.send("w1", HYPE_TO_CORE, value=2 * 10**16)
    return True


def private_key(name):
    out = cast("wallet", "decrypt-keystore", name, "-k", WALLETS, "--unsafe-password", open(PASSWORD).read())
    return re.search(r"0x[0-9a-fA-F]{64}", out).group(0)


def big_blocks(on):
    """W1's transactions go to big blocks (30M gas, one a minute) or back to small ones. HyperCore refuses it until W1's
    account exists there, which takes a few blocks after core()."""
    env = {"PATH": os.environ["PATH"], "KEY": private_key("w1"), "EXCHANGE": R.ENV["EXCHANGE"], "CHAIN_ID": str(R.CHAIN_ID)}
    for _ in range(18):
        out = run([*R.CLIENT, "bigblocks", "on" if on else "off"], env=env, quiet=True)
        say(f"  big blocks {'on' if on else 'off'}:", " ".join((out.stdout or out.stderr).split())[:200])
        if out.returncode == 0:
            break
        time.sleep(10)
    else:
        return False
    try:
        return bool(R.rpc("eth_usingBigBlocks", R.ENV["W1"])) == on
    except R.Stop:
        return True  # this RPC cannot tell; keys.mjs had HyperCore's yes


def forge(script, extra):
    """forge runs the script on its own copy of the chain first, with the gas limit of the latest block: a small block's
    3M, which no contract of the platform fits. The big blocks W1 sends to take 30M."""
    env = {**os.environ, **extra}
    signer = ["--keystore", os.path.join(WALLETS, "w1"), "--password-file", PASSWORD, "--sender", R.ENV["W1"]]
    out = run(["forge", "script", script, "--rpc-url", R.RPC, "--broadcast", "--slow", "--disable-block-gas-limit", "--legacy", "--start-fresh", "--verify", "--verifier", "sourcify", *signer],
              cwd=CONTRACTS, env=env)
    return out.returncode == 0


def deploy():
    """Deploy.s.sol with the platform settings of rehearsal.env, on big blocks: the contracts do not fit a small one."""
    names = ("CREATION_FEE", "MIN_CORE_GAS", "PLATFORM_ENTRY_FEE_PPM", "PLATFORM_TRADE_FEE_BPS", "PLATFORM_FEE_SHARE_BPS", "ACCOUNT_ENTRY_FEE_BPS",
             "BUILDER", "BUILDER_MAX_FEE_RATE", "REFERRAL_CREATION_SHARE_BPS", "REFERRAL_ENTRY_SHARE_BPS",
             "REFERRAL_PERF_SHARE_BPS", "REFERRAL_TRADE_SHARE_BPS", "REFERRAL_DURATION_DAYS", "REFEREE_DISCOUNT_DAYS")
    values = settings()
    if missing := [n for n in names if not values.get(n)]:
        sys.exit(f"set {', '.join(missing)} in {SETTINGS}")
    if os.path.exists(R.DEPLOYMENT):
        try:
            R.platform_check()
            say(f"  the platform of {R.DEPLOYMENT} is there and W1 owns it: not deployed again")
            return True
        except R.Stop as e:
            say(f"  {R.DEPLOYMENT} is not this run's platform ({e}): it is replaced")
    if not big_blocks(True):
        return False
    try:
        done = forge("script/Deploy.s.sol", {"OWNER": R.ENV["W1"], **{n: values[n] for n in names}})
    finally:
        off = big_blocks(False)
    if done and off:
        R.platform_check()
    return done and off


def allowlist():
    """The markets of script/allowlist/mainnet.json, as production allows them. Not through Allowlist.s.sol: setSpotMarket
    and setHip3Dex read HyperCore's precompiles, which forge's own copy of the chain does not have. Sent one by one,
    the node estimates them with the real ones."""
    factory, markets = R.platform("factory"), json.load(open(os.path.join(CONTRACTS, "script/allowlist/mainnet.json")))
    for spot, perp in zip(markets["spotIndexes"], markets["oraclePerps"], strict=True):
        R.send("w1", factory, "setSpotMarket(uint64,uint32,bool)", spot, perp, "true")
    for dex in markets["hip3DexIndexes"]:
        R.send("w1", factory, "setHip3Dex(uint32,bool)", dex, "true")
    return True


def day1():
    s = state()
    steps = [n for n in STEPS if n[0] in "AB"] + ["C1"]
    if "fund" not in s["done"]:
        lacking()
    for name, action in (("fund", fund), ("core", core), ("deploy", deploy), ("allowlist", allowlist)):
        if name in DAY1:
            stage(s, name, action)
    for name in steps:
        stage(s, name, step(name))
        if name == "C1" and "c1_time" not in s:
            s["c1_time"] = chain_time()
            save(s)
    opens = time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime(time.time() + s["c1_time"] + LOCK - chain_time()))
    say(f"\nDay 1 done. Day 2 from {opens}: python3 run.py day2 [address that gets everything back]")


# ---------------------------------------------------------------- day 2


def chain_time():
    """The latest block's time. The public RPC sometimes answers "invalid block height" for the block it just named
    latest: a read sends nothing, so it is asked again, for up to ten minutes."""
    for _ in range(20):
        try:
            return int(R.rpc("eth_getBlockByNumber", "latest", False)["timestamp"], 16)
        except R.Stop as e:
            say(f"  {e}: asking again in 30 s")
            time.sleep(30)
    return int(R.rpc("eth_getBlockByNumber", "latest", False)["timestamp"], 16)


def sweep(sender, to):
    """Everything `sender` holds on HyperEVM to `to`: the USDC, and the HYPE less what the transfer may cost."""
    if amount := R.usdc(R.ENV[sender.upper()]):
        R.send(sender, R.USDC, "transfer(address,uint256)", to, amount)
    price = int(R.rpc("eth_gasPrice"), 16)
    rest = hype(R.ENV[sender.upper()]) - 500_000 * (3 * price + 2 * 10**8)  # send() reserves at most this much gas
    if rest > 0:
        R.send(sender, to, value=rest)
    return True


def day2():
    s = state()
    if "C1" not in s["done"]:
        sys.exit("day1 is not done: python3 run.py day1")
    to = next((a for a in sys.argv[2:] if a.startswith("0x")), None)
    if to and (not re.fullmatch(r"0x[0-9a-fA-F]{40}", to) or to.lower() in (R.ENV["W1"].lower(), R.ENV["W2"].lower())):
        sys.exit(f"{to} is not an address to send the money back to")
    for name in ("D1", "D2"):
        stage(s, name, step(name))
    while (wait := s["c1_time"] + LOCK - chain_time()) > 0:
        say(f"Hyperliquid's lock on the deposit of C1: {wait // 3600} h {wait % 3600 // 60} min left, waiting")
        time.sleep(min(wait, 900))
    for name in ("C2", "C3", "end"):
        stage(s, name, step(name))
    stage(s, "W2 to W1", lambda: sweep("w2", R.ENV["W1"]))
    if to:
        stage(s, "W1 home", lambda: sweep("w1", to))
    R.balances()
    say("\nThe rehearsal is over. Send rehearsal.log: it has the transaction hashes for TESTNET_CHECKLIST.md.")


def status():
    s = state()
    say(f"done: {', '.join(s['done']) or 'nothing'}" + (f"; failed: {s['failed']}" if s["failed"] else ""))
    balances()


def tools():
    """cast, forge and node on PATH, before anything is sent; foundryup adds ~/.foundry/bin only to new shells."""
    if missing := [name for name in ("cast", "forge", "node") if not shutil.which(name)]:
        sys.exit(f"{', '.join(missing)} not found. Foundry: export PATH=\"$HOME/.foundry/bin:$PATH\"; Node: nodejs.org")


# ---------------------------------------------------------------- production

PRODUCTION = os.path.join(CONTRACTS, "deploy.env")
PLATFORM = ("OWNER", "CREATION_FEE", "MIN_CORE_GAS", "PLATFORM_ENTRY_FEE_PPM", "PLATFORM_TRADE_FEE_BPS", "PLATFORM_FEE_SHARE_BPS", "ACCOUNT_ENTRY_FEE_BPS",
            "BUILDER", "BUILDER_MAX_FEE_RATE", "REFERRAL_CREATION_SHARE_BPS", "REFERRAL_ENTRY_SHARE_BPS",
            "REFERRAL_PERF_SHARE_BPS", "REFERRAL_TRADE_SHARE_BPS", "REFERRAL_DURATION_DAYS", "REFEREE_DISCOUNT_DAYS")
PRODUCTION_GAS = HYPE // 20  # what W1 needs for the deploy on big blocks, with room: it took 0.0043 HYPE at 0.1 gwei


def production():
    """The platform for real: Deploy.s.sol with contracts/deploy.env, from a fresh clone of main. W1 pays the gas and owns
    nothing; OWNER (the multisig) owns every contract from its constructor. Each contract goes to Sourcify. Then the
    allowlist is written as one batch for the multisig to sign (allowlist.safe.json)."""
    if not os.path.exists(PRODUCTION):
        sys.exit(f"{PRODUCTION} is missing: copy contracts/deploy.env.example there and fill it in")
    values = {}
    for line in open(PRODUCTION):
        if line[:1].isalpha():
            name, _, value = line.partition("=")
            values[name] = value.split("#")[0].strip()
    if missing := [n for n in PLATFORM if not values.get(n)]:
        sys.exit(f"set {', '.join(missing)} in {PRODUCTION}")
    owner = values["OWNER"]
    target = os.path.join(CONTRACTS, "deployments/999.json")
    if os.path.exists(target) and R.DEPLOYMENT == target:
        # The rehearsal's platform: W1 owns it. Kept beside, and rehearsal.env points there, so its VaultAccount can
        # still be reached (C3 left money in a Hyperliquid vault). Anything else is not ours to move.
        if R.get(json.load(open(target))["factory"], "owner()") != int(R.ENV["W1"], 16):
            sys.exit(f"{target} is not the rehearsal's platform: move it away by hand first")
        kept = target.replace(".json", ".rehearsal.json")
        os.replace(target, kept)
        text = open(SETTINGS).read().replace(f"DEPLOYMENT={target}", f"DEPLOYMENT={kept}")
        open(SETTINGS, "w").write(text)
        say(f"  the rehearsal's platform moved to {kept}; {os.path.basename(SETTINGS)} points there")
    elif os.path.exists(target):
        sys.exit(f"{target} exists and is not the rehearsal's: is production deployed already?")
    if int(R.rpc("eth_chainId"), 16) != 999:
        sys.exit("RPC is not HyperEVM mainnet")
    if R.rpc("eth_getCode", owner, "latest") in ("0x", ""):
        sys.exit(f"OWNER {owner} has no code: it must be the multisig")
    if (have := hype(R.ENV["W1"])) < PRODUCTION_GAS:
        sys.exit(f"W1 {R.ENV['W1']} has {have / HYPE:g} HYPE: send it {PRODUCTION_GAS / HYPE:g} HYPE on HyperEVM")
    say(f"\n== production  {time.strftime('%Y-%m-%d %H:%M:%S', time.gmtime())} UTC, owner {owner}")
    # The local chain has no small blocks to leave.
    if not LOCAL and not big_blocks(True):
        sys.exit("big blocks did not switch on: nothing was deployed")
    try:
        # The public RPC now and then answers "invalid block height" for the latest block, and forge stops before it
        # sends anything; tried again while W1 has sent nothing.
        nonce = int(R.rpc("eth_getTransactionCount", R.ENV["W1"], "latest"), 16)
        for attempt in range(1, 4):
            done = forge("script/Deploy.s.sol", values)
            if done or int(R.rpc("eth_getTransactionCount", R.ENV["W1"], "latest"), 16) != nonce:
                break
            say(f"  attempt {attempt}: forge sent nothing, trying again in 20 s")
            time.sleep(20)
    finally:
        if not LOCAL:
            big_blocks(False)
    if not done:
        sys.exit("the deploy failed: send rehearsal.log")
    deployed = json.load(open(os.path.join(CONTRACTS, "deployments/999.json")))
    for name in ("factory", "feeRouter", "accountFactory"):
        got = "0x" + R.rpc("eth_call", {"to": deployed[name], "data": cast("calldata", "owner()")}, "latest")[-40:]
        if got.lower() != owner.lower():
            sys.exit(f"{name} {deployed[name]} is owned by {got}, not {owner}")
        say(f"  {name} {deployed[name]}: owner {owner}")
    allowlist_batch(deployed["factory"], owner)


def allowlist_batch(factory, owner):
    """script/allowlist/mainnet.json as one Transaction Builder batch for the multisig: about 1.4M gas, one small block."""
    markets = json.load(open(os.path.join(CONTRACTS, "script/allowlist/mainnet.json")))
    calls = [("setSpotMarket(uint64,uint32,bool)", spot, perp, "true")
             for spot, perp in zip(markets["spotIndexes"], markets["oraclePerps"], strict=True)]
    calls += [("setHip3Dex(uint32,bool)", dex, "true") for dex in markets["hip3DexIndexes"]]
    batch = {"version": "1.0", "chainId": "999", "createdAt": int(time.time() * 1000),
             "meta": {"name": "OpenVaults allowlist", "description": "script/allowlist/mainnet.json",
                      "createdFromSafeAddress": owner},
             "transactions": [{"to": factory, "value": "0", "data": cast("calldata", *call)} for call in calls]}
    path = os.path.join(HERE, "allowlist.safe.json")
    json.dump(batch, open(path, "w"), indent=1)
    say(f"  {len(calls)} allowlist calls in {path}: load it in the multisig's Transaction Builder and sign")


def main():
    tools()
    global R, STEPS
    command = next((a for a in sys.argv[1:] if not a.startswith("-")), None)
    if command == "setup" and not LOCAL:
        return setup()
    if command not in ("day1", "day2", "status", "production"):
        sys.exit(__doc__)
    if not os.path.exists(SETTINGS):
        sys.exit(f"{SETTINGS} is missing: " + ("start local.py first" if LOCAL else "python3 run.py setup"))
    import rehearsal as R

    STEPS = [n for n, f in vars(R).items() if callable(f) and n[0] in "ABCD" and n[1:].isdigit()]
    try:
        {"day1": day1, "day2": day2, "status": status, "production": production}[command]()
    except R.Stop as e:
        say(f"STOPPED: {e}. Send rehearsal.log")
        sys.exit(1)


if __name__ == "__main__":
    main()
