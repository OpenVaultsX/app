#!/usr/bin/env bash
# DEV ONLY. Local devnet: anvil + a simulated HyperCore on Hyperliquid's system addresses + the real platform
# contracts. Prices of a few perps follow Hyperliquid mainnet every 10 s. Ctrl+C stops everything.
#
#   ./scripts/devnet.sh            then, in another terminal:   cd web && npm run dev:local
#   DEMO=1 ./scripts/devnet.sh     same, plus three vaults with a month of history (scripts/devnet-demo.py)
#
# Wallet: add network "Localhost 8545" (chain id 31337) and import anvil account #0
# (private key 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 — a public test key).
set -euo pipefail

export PATH="$PATH:$HOME/.foundry/bin"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RPC=http://127.0.0.1:8545
# anvil's well-known test account #0 (never use outside a local chain)
PK=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
ADMIN=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
# Perps the simulated HyperCore lists: every listed perp of mainnet's main dex (MARKET_COUNT=N keeps the N most
# traded; BTC, ETH, SOL and HYPE always included).
MARKET_COUNT=${MARKET_COUNT:-1000}

cd "$ROOT/contracts"
mkdir -p deployments

# ANVIL_HOST=0.0.0.0 inside a container so the site's /rpc proxy can reach it.
# The simulated HyperCore (LocalCore) is over the 24 KB limit; the platform contracts are checked by forge build.
ANVIL_ARGS=(--chain-id 31337 --port 8545 --host "${ANVIL_HOST:-127.0.0.1}" --silent --disable-code-size-limit)
rm -f deployments/.ready
# The demo replays 30 days, so the chain starts 31 days ago and ends near the present.
[ "${DEMO:-0}" = "1" ] && ANVIL_ARGS+=(--timestamp $(( $(date +%s) - 31 * 86400 )))
anvil "${ANVIL_ARGS[@]}" &
ANVIL_PID=$!
cleanup() { kill "$ANVIL_PID" "${PRICES_PID:-}" 2>/dev/null || true; }
trap cleanup EXIT INT TERM
until cast chain-id --rpc-url "$RPC" >/dev/null 2>&1; do sleep 0.3; done
echo "anvil up"

# 1. Simulated HyperCore, then its code copied onto the fixed system addresses.
forge script script/local/LocalDevnet.s.sol --rpc-url "$RPC" --broadcast --private-key "$PK" --silent --non-interactive --disable-code-size-limit
MOCKS=deployments/local-mocks.json
etch() { cast rpc anvil_setCode "$1" "$(cast code "$2" --rpc-url "$RPC")" --rpc-url "$RPC" >/dev/null; }
etch 0x3333333333333333333333333333333333333333 "$(jq -r .writer $MOCKS)"
etch 0x6B9E773128f453f5c2C60935Ee2DE2CBc5390A24 "$(jq -r .wallet $MOCKS)"
etch 0x2222222222222222222222222222222222222222 "$(jq -r .sink $MOCKS)"
etch 0xb88339CB7199b77E23DB6E890353E22632Ba630f "$(jq -r .usdc $MOCKS)"
for kind in $(jq -r '.forwarders | keys[]' $MOCKS); do
  etch "$(printf '0x%040x' $((0x800 + kind)))" "$(jq -r ".forwarders[\"$kind\"]" $MOCKS)"
done
CORE=$(jq -r .localCore $MOCKS)
echo "HyperCore simulated, LocalCore at $CORE"

# 2. Perp markets with mainnet ids, size decimals and prices.
prices() {
  python3 - "$MARKET_COUNT" <<'PY'
import json, sys, urllib.request
def info(body):
    req = urllib.request.Request("https://api.hyperliquid.xyz/info", json.dumps(body).encode(), {"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req, timeout=10))
meta, ctxs = info({"type": "metaAndAssetCtxs"})
listed = [(i, a, c) for i, (a, c) in enumerate(zip(meta["universe"], ctxs)) if not a.get("isDelisted") and c.get("markPx")]
top = sorted(listed, key=lambda x: -float(x[2]["dayNtlVlm"]))[: int(sys.argv[1])]
keep = {i for i, _, _ in top} | {i for i, a, _ in listed if a["name"] in ("BTC", "ETH", "SOL", "HYPE")}
for index, asset, ctx in listed:
    if index in keep:
        raw = round(float(ctx["markPx"]) * 10 ** (6 - asset["szDecimals"]))
        print(index, asset["name"], asset["szDecimals"], asset["maxLeverage"], raw)
PY
}
LISTED=()
while read -r index coin sz lev px; do
  cast send "$CORE" "registerPerp(uint32,string,uint8,uint8,uint64)" "$index" "$coin" "$sz" "$lev" "$px" \
    --private-key "$PK" --rpc-url "$RPC" >/dev/null
  LISTED+=("$coin")
done < <(prices)
echo "markets: ${LISTED[*]}"

# 3. Test USDC for the first three anvil accounts.
for account in $ADMIN 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC; do
  cast send 0xb88339CB7199b77E23DB6E890353E22632Ba630f "mint(address,uint256)" "$account" 100000000000 \
    --private-key "$PK" --rpc-url "$RPC" >/dev/null
done
echo "minted 100,000 USDC to anvil accounts #0-#2"

# 4. The real platform contracts.
# Demo fees as planned for launch: 0.0015 HYPE to create a vault (about 0.10 USD), 0.05% on deposits into our vaults,
# 0.2% on deposits into Hyperliquid vaults through us.
OWNER=$ADMIN CREATION_FEE=1500000000000000 PLATFORM_FEE_SHARE_BPS=2000 PLATFORM_ENTRY_FEE_BPS=5 ACCOUNT_ENTRY_FEE_BPS=20 \
  forge script script/Deploy.s.sol --rpc-url "$RPC" --broadcast --private-key "$PK" --silent
jq --arg core "$CORE" --arg markets "${LISTED[*]}" '. + {localCore: $core, localMarkets: ($markets | split(" "))}' deployments/31337.json > deployments/31337.tmp && mv deployments/31337.tmp deployments/31337.json
(cd "$ROOT/web" && node scripts/sync-contracts.mjs)
echo "platform deployed: factory $(jq -r .factory deployments/31337.json)"

# HYPE the account factory gives each depositor's new Hyperliquid account for Core gas.
AF=$(jq -r .accountFactory deployments/31337.json)
cast send "$AF" --value 5ether --private-key "$PK" --rpc-url "$RPC" >/dev/null

[ "${DEMO:-0}" = "1" ] && python3 "$ROOT/scripts/devnet-demo.py"

# 5. Keep prices following mainnet (FOLLOW_PRICES=0 keeps them fixed, for tests that compare exact numbers).
(
  [ "${FOLLOW_PRICES:-1}" = "1" ] || exit 0
  while sleep 10; do
    assets=(); pxs=()
    while read -r index _ _ _ px; do assets+=("$index"); pxs+=("$px"); done < <(prices 2>/dev/null || true)
    [ ${#assets[@]} -gt 0 ] || continue
    cast send "$CORE" "setPrices(uint32[],uint64[])" "[$(IFS=,; echo "${assets[*]}")]" "[$(IFS=,; echo "${pxs[*]}")]" \
      --private-key "$PK" --rpc-url "$RPC" >/dev/null 2>&1 || true
  done
) &
PRICES_PID=$!

touch deployments/.ready
echo
echo "Devnet ready at $RPC (chain 31337). Now: cd web && npm run dev:local"
wait "$ANVIL_PID"
