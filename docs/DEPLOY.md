# Deploy runbook

**Mainnet in one command.** From a clone of `main`, after the mainnet rehearsal's setup (`docs/MAINNET_RUN.md`):
`python3 web/scripts/mainnet-run/run.py production`. It deploys with the values of
[`deploy/mainnet.env`](../deploy/mainnet.env), whose `OWNER` is the multisig: every contract is owned by it from its
constructor, and the deployer (the rehearsal's W1, funded with 0.05 HYPE) only pays the gas. It switches big blocks on
and off, verifies each contract on Sourcify, checks `owner()` of the factory, `FeeRouter` and `VaultAccountFactory`, and
writes `allowlist.safe.json`: the allowlist as one batch to load in the multisig's Transaction Builder and sign. The
sections below are the same steps by hand.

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
export MIN_CORE_GAS=50000000000000000      # 0.05 HYPE for a new vault's HyperCore gas: ~1 USD opens the account, ~1700 payouts left
export PLATFORM_ENTRY_FEE_BPS=1            # 0.01% of each deposit into our vaults
export PLATFORM_FEE_SHARE_BPS=500          # 5% of the leader's performance fee
export ACCOUNT_ENTRY_FEE_BPS=1             # 0.01% of each deposit into Hyperliquid's own vaults through us
export BUILDER=0x…               # builder address (needs ≥100 USDC perp account value on Core); 0x0…0 for none
export BUILDER_MAX_FEE_RATE=50   # 5 bp, tenths of a basis point
forge script script/Deploy.s.sol --rpc-url hyperliquid_testnet --broadcast --slow --disable-block-gas-limit --legacy \
  --verify --verifier sourcify --account hypervaults-deployer
```

`--legacy`: the public HyperEVM RPC answers `eth_feeHistory` with "invalid block range", so forge cannot price an
EIP-1559 transaction; legacy pricing reads `eth_gasPrice`. `--verify --verifier sourcify`: each contract's sources go to
Sourcify, which checks them against the deployed bytecode (both HyperEVM chains are supported). A contract that was not
verified at deploy is verified later with `forge verify-contract <address> src/<Name>.sol:<Name> --chain 999 --verifier
sourcify`, without `--libraries`: the flag changes the compiler settings, and Sourcify then gives only a partial match.

`--disable-block-gas-limit`: forge runs the script on its own copy of the chain before it sends anything, with the gas
limit of the latest block, often a small one's 3M, which the contracts do not fit. Each transaction takes up to 7M.
`--slow` sends each transaction after the previous one is in a block: HyperEVM's mempool takes only the next 8 nonces of
an address ([docs](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/dual-block-architecture)),
and the script sends 12.
Every variable is required: the script has no defaults, so nothing is deployed with a value nobody chose.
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

Creation fees (HYPE), the optional platform fee on deposits (USDC) and the platform's performance-fee shares
accumulate in `FeeRouter`. The deposit fee is off (0) until the owner calls `factory.setPlatformEntryFee(bps)` (max
100 = 1%); it applies to vaults created after the call. The owner moves the funds:
`feeRouter.withdrawHype(to, amount)`, `feeRouter.withdraw(token, to, amount)`,
`feeRouter.redeemVaultShares(vault, shares, minAssets)`.

## 5. After deploy

- Run `docs/TESTNET_CHECKLIST.md` end to end, then the mainnet rehearsal in `docs/MAINNET_RUN.md` on a separate
  rehearsal deployment.
- Transfer factory and FeeRouter ownership checks: `factory.owner()` and `feeRouter.owner()` must equal `OWNER`.
- Allow the markets strict vaults may list. `python3 -I scripts/allowlist.py mainnet` (or `testnet`) writes
  `contracts/script/allowlist/<network>.json` and prints what it kept and skipped; review it (spot pairs must be the
  same coin as their perp: knowledge X15), then the owner runs
  `FACTORY=<factory> ALLOWLIST=script/allowlist/mainnet.json DRY_RUN=true forge script script/Allowlist.s.sol` and
  sends the printed calls to the factory (`cast send <factory> <calldata>`, or a multisig). Not with `--broadcast`:
  `setSpotMarket` and `setHip3Dex` check the market against HyperCore's precompiles, and forge's own copy of the chain,
  on which it runs the script first, has none.
