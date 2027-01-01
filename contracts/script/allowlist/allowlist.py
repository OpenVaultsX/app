#!/usr/bin/env python3
"""Markets a strict vault may list, for VaultFactory.setSpotMarket / setHip3Dex (script/Allowlist.s.sol).

Rules (open-risks R16, R17; facts H4, H8):
- Spot: pairs quoted in USDC whose base token is the coin of a listed main-dex perp ("HYPE"), its Unit wrapper
  ("UBTC" for BTC) or a reviewed bridge wrapper listed in the rules' spotAliases ("HXMR" for XMR); whose spot price is
  within maxDeviation of that perp's oracle; and that trade at least minVolumeUsd a day. Spot names are first come,
  first served: on 2026-12-13 "TRUMP", "PUMP", "BERA" and "MON" were other tokens priced 60-99% away from the perp,
  which a name match alone would have valued at the real coin's price. Orders are banded by, and the token valued at,
  the perp's oracle; a wrapper that later de-pegs is over-valued, so review the list before sending it. spotAliases
  holds only wrappers checked by hand (full name, issuer, price tracking the perp), never a guess from the name: a
  wrapper of another bridge may de-peg on its own.
- HIP-3: dexes in approvedDexes whose collateral is USDC and that have live markets.

The rules are shared with the site's hardcoded-values page: web/lib/config/allowlist-rules.json.

Usage: python3 contracts/script/allowlist/allowlist.py [mainnet|testnet]  -> <network>.json next to this file
"""
import json
import os
import sys
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
RULES_FILE = os.path.join(HERE, "../../../web/lib/config/allowlist-rules.json")
API = {"mainnet": "https://api.hyperliquid.xyz/info", "testnet": "https://api.hyperliquid-testnet.xyz/info"}

with open(RULES_FILE) as f:
    RULES = json.load(f)
APPROVED_DEXES = set(RULES["approvedDexes"])
MAX_DEVIATION = RULES["maxDeviation"]
MIN_VOLUME = RULES["minVolumeUsd"]
SPOT_ALIASES = RULES["spotAliases"]

network = sys.argv[1] if len(sys.argv) > 1 else "mainnet"
if network not in API:
    sys.exit(__doc__)
url = API[network]


def info(body):
    req = urllib.request.Request(url, json.dumps(body).encode(), {"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req, timeout=20))


def perp_coin(base, perps):
    """The main-dex perp coin a spot base token stands for, or None."""
    if base in perps:
        return base
    if base.startswith("U") and base[1:] in perps:  # Unit's wrapper: UBTC for BTC
        return base[1:]
    alias = SPOT_ALIASES.get(base)  # a bridge wrapper reviewed by hand
    return alias if alias in perps else None


meta, perp_ctxs = info({"type": "metaAndAssetCtxs"})
perps = {a["name"]: i for i, a in enumerate(meta["universe"]) if not a.get("isDelisted")}
spot, spot_ctxs = info({"type": "spotMetaAndAssetCtxs"})
ctx_by_coin = {c["coin"]: c for c in spot_ctxs}
tokens = {t["index"]: t for t in spot["tokens"]}
usdc = next(t["index"] for t in spot["tokens"] if t["name"] == "USDC")

spots, skipped = [], []
for pair in spot["universe"]:
    if pair["tokens"][1] != usdc:
        continue
    base = tokens[pair["tokens"][0]]["name"]
    coin = perp_coin(base, perps)
    if not coin:
        continue
    ctx = ctx_by_coin.get(pair["name"], {})
    px = float(ctx.get("midPx") or ctx.get("markPx") or 0)
    oracle = float(perp_ctxs[perps[coin]]["oraclePx"])
    volume = float(ctx.get("dayNtlVlm") or 0)
    deviation = abs(px / oracle - 1) if px and oracle else 1.0
    name = f"{base}/USDC"
    if deviation > MAX_DEVIATION:
        skipped.append(f"{name}: price {px:g} is {deviation:.0%} from {coin} at {oracle:g} (another token?)")
    elif volume < MIN_VOLUME:
        skipped.append(f"{name}: ${volume:,.0f} traded in 24h")
    else:
        spots.append({"spotIndex": pair["index"], "oraclePerp": perps[coin], "pair": name, "perp": coin})

dexes = []
for i, dex in enumerate(info({"type": "perpDexs"})):
    if not dex or i == 0 or dex["name"] not in APPROVED_DEXES:
        continue
    dmeta = info({"type": "meta", "dex": dex["name"]})
    live = sum(1 for a in dmeta["universe"] if not a.get("isDelisted"))
    if dmeta.get("collateralToken") == usdc and live > 0:
        dexes.append({"dex": i, "name": dex["name"], "fullName": dex["fullName"], "liveMarkets": live})

bands = []
for name, bps in sorted(RULES.get("closeBps", {}).items()):
    if name in perps:
        bands.append((perps[name], int(bps)))
        continue
    match = [s for s in spots if s["pair"] == name]
    if not match:
        print(f"  closeBps: {name} is neither a perp coin nor an allowed pair, skipped")
        continue
    bands.append((10_000 + match[0]["spotIndex"], int(bps)))

out = os.path.join(HERE, f"{network}.json")
with open(out, "w") as f:
    json.dump(
        {
            "network": network,
            # Flat lists for script/Allowlist.s.sol (vm.parseJson); the details below are for review.
            "spotIndexes": [s["spotIndex"] for s in spots],
            "oraclePerps": [s["oraclePerp"] for s in spots],
            "hip3DexIndexes": [d["dex"] for d in dexes],
            # Closing bands wider than the platform default, by order asset id (a perp's index; a spot pair's
            # 10000 + index), from the rules' `closeBps` ({"<perp coin or spot pair>": bps}).
            "closeBpsAssets": [a for a, _ in bands],
            "closeBpsValues": [b for _, b in bands],
            "spots": spots,
            "hip3Dexes": dexes,
            "skipped": skipped,
        },
        f,
        indent=2,
    )
    f.write("\n")
print(f"{os.path.relpath(out)}: {len(spots)} spot pairs, {len(dexes)} HIP-3 dexes")
for s in spots:
    print(f"  spot {s['spotIndex']:>4} {s['pair']:<14} oracle {s['perp']} (perp {s['oraclePerp']})")
for d in dexes:
    print(f"  hip3 dex {d['dex']} {d['name']} ({d['fullName']}), {d['liveMarkets']} live markets")
for reason in skipped:
    print(f"  skipped {reason}")
