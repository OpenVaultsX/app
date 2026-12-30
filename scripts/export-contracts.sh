#!/usr/bin/env bash
# Copies the production contracts, their tests and docs into a standalone Foundry project, apart from the site,
# the devnet simulator and deploy outputs: for an auditor, a separate repository, or a clean read.
# Usage: scripts/export-contracts.sh [target dir]   (default: ../hypervaults-contracts next to this repo)
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
out="${1:-$root/../hypervaults-contracts}"
src="$root/contracts"

rm -rf "$out"
mkdir -p "$out/docs" "$out/script"
cp -R "$src/src" "$src/test" "$out/"
cp "$src/script/Deploy.s.sol" "$out/script/"
# Dependencies as plain copies (no submodules), without their git history (hyper-evm-lib keeps its HyperCore simulator, which the tests use).
rsync -a --exclude .git --exclude node_modules --exclude 'openzeppelin-contracts/test/' --exclude 'openzeppelin-contracts/scripts/' "$src/lib" "$out/"
# foundry.toml without the deploy-output permission the copy does not need.
grep -v '^fs_permissions' "$src/foundry.toml" > "$out/foundry.toml"
cp "$root/ARCHITECTURE.md" "$out/docs/"
cp "$root/docs/PARAMETERS.md" "$root/docs/TESTNET_CHECKLIST.md" "$out/docs/" 2>/dev/null || true
cp "$src/docs/CODESTYLE.md" "$out/docs/"
cat > "$out/.gitignore" <<'IGNORE'
out/
cache/
broadcast/
IGNORE

commit="$(git -C "$root" rev-parse --short HEAD)"
nsloc="$(find "$out/src" -name '*.sol' -exec cat {} + | grep -cvE '^\s*(//|/\*|\*|$)')"
cat > "$out/README.md" <<README
# OpenVaults contracts

Standalone copy of the OpenVaults smart contracts and their tests (exported from commit \`$commit\`).
Solidity 0.8.28, Foundry. About $nsloc lines of code in \`src/\`.

| Path | What |
|---|---|
| \`src/OpenVault.sol\` | A vault: ERC-20 shares at live NAV, owns its HyperCore account; API-key or rules-on-chain trading; withdrawals, fees, emergency stop |
| \`src/VaultFactory.sol\` | Creates vaults (clones), platform settings and limits for new vaults |
| \`src/VaultAccount.sol\`, \`src/VaultAccountFactory.sol\` | Personal accounts for investing in native Hyperliquid vaults |
| \`src/FeeRouter.sol\` | Platform treasury |
| \`src/libraries/\` | CoreOrders (orders, price band), CoreValuation (NAV from HyperCore precompiles) |
| \`test/\` | Unit, edge-case, fuzz and stateful invariant tests (HyperCore mocked with hyper-evm-lib's simulator) |
| \`script/Deploy.s.sol\` | Deployment |
| \`docs/\` | Architecture and trust model, every parameter, behaviours to verify on Hyperliquid testnet, code style |

\`\`\`sh
forge build
forge test                       # quick
FOUNDRY_PROFILE=ci forge test    # heavier fuzz and invariant runs
forge build --skip test --sizes  # production contracts only; OpenVault is close to the 24 KB limit
\`\`\`

Dependencies in \`lib/\` are plain copies: forge-std, OpenZeppelin Contracts, hyper-evm-lib.
README
echo "Exported to $(cd "$out" && pwd)"
