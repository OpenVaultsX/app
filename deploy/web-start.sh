#!/usr/bin/env bash
# Builds and serves the site against NETWORK (deploy/.env): mainnet or testnet, or the demo devnet (local), for which it
# waits until the devnet has deployed (deployments/.ready) and syncs its ABIs and addresses into the app. Builds the
# app with the public URLs baked in and starts it.
set -euo pipefail
cd /app
if [ "$NETWORK" = local ]; then
  until [ -f contracts/deployments/.ready ]; do echo "waiting for the devnet…"; sleep 5; done
  export NEXT_PUBLIC_LOCAL_RPC_URL="$PUBLIC_URL/rpc"
fi
# The commit this build comes from, read from the checkout the image mounts (it has no git): shown next to the GitHub
# link so anyone can open the exact source.
ref=$(sed -n 's/^ref: //p' .git/HEAD 2>/dev/null || true)
if [ -n "$ref" ]; then
  commit=$(cat ".git/$ref" 2>/dev/null || awk -v r="$ref" '$2 == r { print $1 }' .git/packed-refs 2>/dev/null || true)
else
  commit=$(cat .git/HEAD 2>/dev/null || true)
fi
export NEXT_PUBLIC_BUILD_COMMIT="${commit:-}"
# The site's own address: the pictures and links of link previews are absolute.
export NEXT_PUBLIC_SITE_URL="$PUBLIC_URL"
cd web
npm ci --no-audit --no-fund
# The devnet's addresses and ABIs come from its own build; mainnet and testnet use the generated files committed with
# the code (the server's contracts/out may be from an older build).
if [ "$NETWORK" = local ]; then node scripts/sync-contracts.mjs; fi
NEXT_TELEMETRY_DISABLED=1 NEXT_PUBLIC_NETWORK="$NETWORK" npm run build
exec npx next start -p 3000 -H 0.0.0.0
