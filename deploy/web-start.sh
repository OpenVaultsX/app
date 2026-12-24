#!/usr/bin/env bash
# Builds and serves the site against NETWORK (deploy/.env): mainnet or testnet, or the demo devnet (local), for which it
# waits until the devnet has deployed (deployments/.ready). Syncs ABIs and addresses into the app, builds it with the
# public URLs baked in, and starts it.
set -euo pipefail
cd /app
if [ "$NETWORK" = local ]; then
  until [ -f contracts/deployments/.ready ]; do echo "waiting for the devnet…"; sleep 5; done
  export NEXT_PUBLIC_LOCAL_RPC_URL="$PUBLIC_URL/rpc"
fi
cd web
npm ci --no-audit --no-fund
node scripts/sync-contracts.mjs
NEXT_TELEMETRY_DISABLED=1 NEXT_PUBLIC_NETWORK="$NETWORK" npm run build
exec npx next start -p 3000 -H 0.0.0.0
