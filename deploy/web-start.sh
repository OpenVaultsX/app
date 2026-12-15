#!/usr/bin/env bash
# Builds and serves the site against the demo devnet. Waits for the devnet to deploy (deployments/.ready), then
# syncs ABIs and addresses into the app, builds it with the public URLs baked in, and starts it.
set -euo pipefail
cd /app
until [ -f contracts/deployments/.ready ]; do echo "waiting for the devnet…"; sleep 5; done
cd web
npm ci --no-audit --no-fund
node scripts/sync-contracts.mjs
NEXT_TELEMETRY_DISABLED=1 NEXT_PUBLIC_NETWORK=local NEXT_PUBLIC_LOCAL_RPC_URL="$PUBLIC_URL/rpc" npm run build
exec npx next start -p 3000 -H 0.0.0.0
