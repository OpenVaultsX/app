# Deploy runbook

## 1. Prepare the deployer
1. Create a keystore: `cast wallet import hypervaults-deployer --interactive` (the key never touches a file in the repo).
2. Fund it with HYPE on HyperEVM (testnet faucet: https://app.hyperliquid-testnet.xyz/drip).
3. The implementation is ~24 KB and does not fit a small HyperEVM block (3M gas). Switch the deployer to big blocks
   (30M gas, one per minute) by sending the HyperCore action `{"type": "evmUserModify", "usingBigBlocks": true}`
   from that address — e.g. with `@nktkas/hyperliquid`: `exchange.evmUserModify({ usingBigBlocks: true })`.
   The address must already exist on HyperCore (send it 1+ USDC on Core first). Unset it afterwards.

## 2. Deploy contracts
```sh
cd contracts
export OWNER=0x…                 # multisig that controls factory fees and FeeRouter
export CREATION_FEE=1500000000000000       # 0.0015 HYPE (18 decimals), about 0.10 USD at 64 USD per HYPE
export PLATFORM_ENTRY_FEE_BPS=5            # 0.05% of each deposit into our vaults
export PLATFORM_FEE_SHARE_BPS=2000
export BUILDER=0x…               # builder address (needs ≥100 USDC perp account value on Core)
export BUILDER_MAX_FEE_RATE=50   # 5 bp, tenths of a basis point
forge script script/Deploy.s.sol --rpc-url hyperliquid_testnet --broadcast --account hypervaults-deployer
```
The script writes `deployments/<chainId>.json`. Commit it.

## 3. Wire the web app
```sh
cd web
npm run contracts:sync           # ABIs + deployments into lib/contracts/generated
cp .env.example .env.local       # NEXT_PUBLIC_NETWORK=testnet, NEXT_PUBLIC_BUILDER_FEE=10
npm run build
```
`output: 'standalone'` — run with `node .next/standalone/server.js` (copy `public/` and `.next/static/` next to it).

## 4. Treasury
Creation fees (HYPE), the optional platform fee on deposits (USDC), the platform's performance-fee shares and the
optional trade-fee shares of public vaults accumulate in `FeeRouter`. The deposit fee is off (0) until the owner calls
`factory.setPlatformEntryFee(bps)` (max 100 = 1%), the trade fee until `factory.setPlatformTradeFee(bps)` (max 10 =
0.1% of each order's notional); both apply to vaults created after the call. The owner moves the funds:
`feeRouter.withdrawHype(to, amount)`, `feeRouter.withdraw(token, to, amount)`,
`feeRouter.redeemVaultShares(vault, shares, minAssets)`.

## 5. After deploy
- Run `docs/TESTNET_CHECKLIST.md` end to end.
- Transfer factory and FeeRouter ownership checks: `factory.owner()` and `feeRouter.owner()` must equal `OWNER`.
- Allow the markets strict vaults may list. `python3 -I scripts/allowlist.py mainnet` (or `testnet`) writes
  `contracts/script/allowlist/<network>.json` and prints what it kept and skipped; review it (spot pairs must be the
  same coin as their perp: knowledge X15), then the owner runs
  `FACTORY=<factory> ALLOWLIST=script/allowlist/mainnet.json forge script script/Allowlist.s.sol --broadcast`, or with
  `DRY_RUN=true` to print the calls for a multisig.
