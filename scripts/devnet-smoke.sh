#!/usr/bin/env bash
# DEV ONLY. End-to-end run against ./scripts/devnet.sh: create a vault with an API key, deposit, move USDC to Core,
# open a BTC long with the key so that free margin is short, withdraw (the vault closes the depositor's share of
# the position) and get paid.
set -euo pipefail

export PATH="$PATH:$HOME/.foundry/bin"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
R=http://127.0.0.1:8545
# anvil's well-known test accounts #0 (leader) and #1 (depositor)
PK0=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
PK1=0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d
A1=0x70997970C51812dc3A010C7d01b50e0d17dc79C8
USDC=0xb88339CB7199b77E23DB6E890353E22632Ba630f
D="$ROOT/contracts/deployments/31337.json"
F=$(jq -r .factory "$D")
CORE=$(jq -r .localCore "$D")

send() { cast send "$@" --rpc-url $R >/dev/null; }
call() { cast call "$@" --rpc-url $R; }
mine() { cast rpc anvil_mine "$1" --rpc-url $R >/dev/null; }
wait_s() { cast rpc evm_increaseTime "$1" --rpc-url $R >/dev/null; mine 2; }

WALLET=$(cast wallet new --json)
AGENT_PK=$(jq -r '.data[0].private_key' <<<"$WALLET")
AGENT=$(jq -r '.data[0].address' <<<"$WALLET")

send $USDC "approve(address,uint256)" "$F" 1000000000 --private-key $PK0
send "$F" "createVault((string,string,uint8,uint16,uint16,uint16,uint16,uint16,uint16,uint16,uint16,address,uint32[],uint32,uint16),uint256)" \
  "(Alpha,hvALPHA,0,2000,0,10,0,2500,200,100,5000,$AGENT,[],0,0)" 1000000000 --value 10.1ether --private-key $PK0
V=$(call "$F" "vaults()(address[])" | tr -d '[] ' | awk -F, '{print $NF}')
send "$V" "activate()" --private-key $PK0
echo "vault $V, API key $AGENT registered on Core: $(call "$CORE" 'agentOf(address)(address)' "$V")"
mine 2

send $USDC "approve(address,uint256)" "$V" 10000000000 --private-key $PK1
send "$V" "deposit(uint256,uint256)" 5000000000 $(cast max-uint) --private-key $PK1
echo "depositor shares (minted in the deposit): $(call "$V" 'balanceOf(address)(uint256)' $A1)"
mine 2

# The API key signs a 0.2 BTC market-style buy (limit 1% above the oracle). BTC has szDecimals 5, so the raw
# oracle price has 1 decimal and the CoreWriter price (1e8 x human) is raw x 10^7.
PX=$(( $(call 0x0000000000000000000000000000000000000807 "$(cast abi-encode 'f(uint32)' 0)") ))
LIMIT=$(( PX * 10000000 * 101 / 100 ))
NONCE=$(date +%s)
ORDER="($V,0,true,$LIMIT,20000000,false,3,0x0000000000000000000000000000000000000000,0,$NONCE)"
DIGEST=$(call "$CORE" "agentOrderDigest((address,uint32,bool,uint64,uint64,bool,uint8,address,uint64,uint256))(bytes32)" "$ORDER")
SIG=$(cast wallet sign --private-key "$AGENT_PK" "$DIGEST")
send "$CORE" "placeAgentOrderV2((address,uint32,bool,uint64,uint64,bool,uint8,address,uint64,uint256),bytes)" "$ORDER" "$SIG" --private-key $PK0
echo "BTC position (1e-5 BTC): $(call "$CORE" 'positions(address,uint32)(int64,uint64)' "$V" 0 | head -1)"
echo "NAV: $(call "$V" 'netAssets()(int256)')"
mine 2

SHARES=$(call "$V" 'balanceOf(address)(uint256)' $A1 | awk '{print $1}')
send "$V" "withdraw(uint256,uint256,uint32[])" "$SHARES" 0 "[0]" --private-key $PK1
echo "owed $(call "$V" 'totalOwed()(uint256)'); free margin was short, so the withdrawal closed its share of BTC"
echo "BTC position after the close: $(call "$CORE" 'positions(address,uint32)(int64,uint64)' "$V" 0 | head -1)"
for _ in 1 2 3; do
  mine 2
  [ "$(call "$V" 'payHead()(uint256)')" = "1" ] && break
  wait_s 31
  send "$V" "processWithdrawal(uint256,uint32[])" 0 "[0]" --private-key $PK1
done
echo "withdrawal paid: $([ "$(call "$V" 'payHead()(uint256)')" = "1" ] && echo true || echo false)"
echo "depositor USDC: $(call $USDC 'balanceOf(address)(uint256)' $A1)"
echo "FeeRouter HYPE (wei): $(cast balance "$(jq -r .feeRouter "$D")" --rpc-url $R)"
