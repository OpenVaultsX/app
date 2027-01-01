# Deploy runbook: a new factory on mainnet

A vault's code is its factory's `implementation`, which is immutable. A change to `OpenVault`, its four modules
(`OpenVaultOps`, `OpenVaultQueue`, `OpenVaultStop`, `OpenVaultHolders`) or the linked libraries therefore ships as a
new implementation and a new `VaultFactory`, next to the earlier factories. Vaults of earlier factories keep their
code and stay listed on the site. This page is the step-by-step for that deploy on HyperEVM mainnet (chain 999).

The first mainnet deploy, the testnet flow and the earlier factories' runbooks are in
[docs/history/deploy-2026-12.md](history/deploy-2026-12.md). Every setting is explained in
[docs/PARAMETERS.md](PARAMETERS.md) section 1.

## What is new and what is reused

The live platform (since 31 December 2026, block 55384611; all addresses in the README and
[`contracts/deployments/999.json`](../contracts/deployments/999.json)) keeps these four contracts:

| Contract             | Address                                      | Env variable       |
| -------------------- | -------------------------------------------- | ------------------ |
| FeeRouter            | `0x538e520f4f4c73309c2940c097f98335736dc607` | `FEE_ROUTER`       |
| VaultAccountFactory  | `0x0a95e14C8Ef7B5b22d88F94499Bea6C51F5E6284` | `ACCOUNT_FACTORY`  |
| ReferralRouter       | `0xee17b3C005d02c1D0257BE80794BCed68f93e163` | `REFERRAL_ROUTER`  |
| VaultProfileRegistry | `0xc52A9273ADb81051019d9416647D665bf284c0b1` | `PROFILE_REGISTRY` |

The deploy creates the libraries (`CoreRecovery`, `VaultMath`, `CoreValuation`, `CoreOrders`), the four modules, the
`OpenVault` implementation and the `VaultFactory`, each owned by the Safe (`OWNER`) from its constructor, so there is
no ownership transfer. A reused contract keeps its owner: the script reads `owner()` on each, prints it and records it
in `deployments/detail/999.json`. The calls a reused contract needs (`setFactory` on the router and the registry, the
old factory's pause) go into a Safe batch for its owner.

The profile registry is reused so the leaders' profiles stay: a new registry would start empty, and
`ImportProfiles.s.sol` copies only from the older per-factory `VaultProfiles` stores, not from a registry. The script
reads `isFactory` and `isLegacy` on the reused registry and writes only the calls it lacks, each once. The last
deploy's owner-calls batch allowed the four earlier factories and named both legacy stores on `0xc52A…c0b1`; if it
ran, the batch holds `setFactory(newFactory, true)` alone. The simulation in step 4 reads the real state.

The reused contracts' bytecode at the commit to deploy must equal the live one's, CBOR metadata aside: build that
commit and the one they were deployed from (b1e5767; `ReferralRouter` 8811ab0) with the same settings and compare
`bytecode` and `deployedBytecode` of `FeeRouter`, `VaultAccountFactory`, `VaultAccount`, `ReferralRouter` and
`VaultProfileRegistry` in `out/`. A contract whose code differs cannot be reused as is.

## 1. Before you start

| What              | Check                                                                                                                                                                                                                                                                                   |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Code              | The commit to deploy is merged to `main` and `forge test` passes on it. Write the commit down. `forge build` must compile the tests too before `forge verify-contract` runs.                                                                                                            |
| Deployer          | Any EOA in a Foundry keystore: `cast wallet import <keystore> --interactive`. It owns nothing afterwards. It must exist on HyperCore (send it 1 USDC there) to switch big blocks.                                                                                                       |
| HYPE for gas      | About 50M gas over 10 transactions, about 0.05 HYPE at 1 gwei. Keep 0.5 HYPE on the deployer for a high big-block fee and a retry.                                                                                                                                                      |
| Builder           | An EOA (builder fees are claimed with the user-signed `claimRewards`, which a contract cannot send; knowledge V10), in standard account mode with at least 100 USDC of perp account value on HyperCore. Vaults send `approveBuilderFee` at activation, which fails while it lacks this. |
| Builder fee       | `BUILDER_MAX_FEE_RATE` (at most 100 tenths of a bp) and the site's `NEXT_PUBLIC_BUILDER_FEE` (at most that) agreed with the owner.                                                                                                                                                      |
| Safe signers      | Enough signers of `OWNER` for two batches (allowlist; owner calls) and HYPE on the signer that executes. For an old factory owned by another Safe, that Safe's signers for its pause batch.                                                                                             |
| Owners of reused  | `cast call <address> "owner()(address)" --rpc-url hyperliquid` on each reused contract and each old factory. They need not equal `OWNER`; write them down for steps 6 and 7.                                                                                                            |
| Earlier factories | `OLD_FACTORY` lists every earlier factory whose vaults still exist: the live one in `deployments/999.json` and each in `deployments/previous/`. `cast call <factory> "creationPaused()(bool)"` tells whether one is paused already; the script skips a paused one.                      |
| Allowlist         | Re-run `python3 -I contracts/script/allowlist/allowlist.py mainnet` if `contracts/script/allowlist/mainnet.json` is days old, diff it and review it (a spot pair must be the same coin as its perp: knowledge X15).                                                                     |

Big blocks: the implementation and the modules are near 24 KB each and do not fit a small HyperEVM block (3M gas).
Switch the deployer to big blocks (30M gas, one a minute) by sending the HyperCore action
`{"type": "evmUserModify", "usingBigBlocks": true}` from it, for example with `@nktkas/hyperliquid`:
`exchange.evmUserModify({ usingBigBlocks: true })`. Send `false` after the deploy.

## 2. Settings

```sh
cd contracts
cp deploy.env.example deploy.env     # git-ignored; no key, seed phrase or password in it
$EDITOR deploy.env
set -a; . ./deploy.env; set +a
```

Set or confirm:

- `OWNER`: the Safe that will own the new factory. The example holds a placeholder on which the script stops.
- `FEE_ROUTER`, `ACCOUNT_FACTORY`, `REFERRAL_ROUTER`, `PROFILE_REGISTRY`: the live addresses in the table above. On
  mainnet all four must be set; `0x0…0` would deploy a new one.
- `BUILDER` (a placeholder in the example) and `BUILDER_MAX_FEE_RATE`.
- `CREATION_FEE`, `MIN_CORE_GAS`, `PLATFORM_FEE_SHARE_BPS`, `PLATFORM_ENTRY_FEE_PPM`, `PLATFORM_TRADE_FEE_BPS`, the
  four `REFERRAL_*_SHARE_BPS`: confirmed by the owner. The launch values are in [docs/PARAMETERS.md](PARAMETERS.md) section 1.
- `ALLOWLIST=script/allowlist/mainnet.json`.
- `OLD_FACTORY`: every earlier factory, comma-separated, newest first; today four, the live
  `0x42504c975C205Ce1846a9f86F684e1C6A7dbAdaD` and the three in `deployments/previous/`. The script reads only this
  list, not the files. Each still open is paused; the registry must allow each. `LEGACY_PROFILES`: the old
  `VaultProfiles` stores (the example's two); those the registry names already cost no call.
- Optional: `TUNABLE_*` for tunables other than the defaults, `POST_BUILDER*` for a builder set after the deploy.

Guards on chain 999: `BUILDER=0x0…0` is refused unless `ALLOW_NO_BUILDER=true`; an `OWNER` without code, or a reused
contract whose owner has none, is refused unless `ALLOW_EOA_OWNER=true` (a rehearsal only); a reused contract must have
code and an owner, and the account factory must pay that FeeRouter; `BUILDER_MAX_FEE_RATE` must be 1–100 with a
builder.

## 3. Rehearse offline

```sh
forge test --match-contract DeployScriptTest          # the mainnet path against stand-ins, no network
```

`contracts/test/script/DeployScript.t.sol` runs the script against stand-ins of the reused contracts, owned by another
Safe than `OWNER`, and old factories (one paused already), and checks the files it writes: the recorded owners, the
owner-calls batch for `OWNER`, one batch per other owner, and that an owner without code stops the script.

To see the gas of every transaction, run the same path on a local chain that calls itself 999, with the example's
settings. `DeployRehearsal.s.sol` deploys stand-ins for the four reused contracts first (owned by `OWNER`; the
registry stand-in already allows every `OLD_FACTORY` and names every `LEGACY_PROFILES` store, as the live one does),
so only the new contracts are the deploy's:

```sh
anvil --chain-id 999 --port 8599 &
set -a; . ./deploy.env.example; set +a
OWNER=0x70997970C51812dc3A010C7d01b50e0d17dc79C8 BUILDER=0x000000000000000000000000000000000000bEEF \
  forge script script/local/DeployRehearsal.s.sol:DeployRehearsal --sig "rehearse()" \
  --rpc-url http://127.0.0.1:8599 --sender 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266 --disable-block-gas-limit
rm -rf deployments/rehearsal broadcast/DeployRehearsal.s.sol cache/DeployRehearsal.s.sol; kill %1
```

Add `--unlocked --broadcast` to send it to anvil and read the factory back with `cast call` (step 6).

## 4. Simulate, then deploy

```sh
# 1. Simulation: reads mainnet, sends nothing; checks the Safe's code and the reused contracts' owners.
forge script script/Deploy.s.sol --rpc-url hyperliquid --disable-block-gas-limit --account <keystore>

# 2. Big blocks on for the deployer, then:
forge script script/Deploy.s.sol --rpc-url hyperliquid --account <keystore> \
  --broadcast --slow --disable-block-gas-limit --legacy --verify --verifier sourcify

# 3. Big blocks off.
```

Why the flags:

- `--legacy`: the public HyperEVM RPC answers `eth_feeHistory` with "invalid block range", so forge cannot price an
  EIP-1559 transaction; legacy pricing reads `eth_gasPrice`.
- `--disable-block-gas-limit`: forge first runs the script on its own copy of the chain with the latest block's gas
  limit, often a small block's 3M, which the contracts do not fit. Each transaction takes up to 7M.
- `--slow`: sends each transaction after the previous one is in a block. HyperEVM's mempool takes only the next 8
  nonces of an address
  ([dual-block architecture](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/dual-block-architecture)).
  With big blocks once a minute the deploy takes about 10 minutes.
- `--verify --verifier sourcify`: each contract's sources go to Sourcify, which checks them against the bytecode.

If the deploy stops halfway, re-run the same command with `--resume`; a fresh run would deploy a second set.

The script reads every wired value back (owner, no pending owner, implementation and its four modules, FeeRouter,
ReferralRouter and the referral shares, builder, fees, tunables) and stops before writing files on a mismatch. Then it
writes `deployments/999.json` (the live file moves to `deployments/previous/999-<startBlock>.json`),
`deployments/detail/999.json`, `deployments/safe/999-allowlist.json`, `deployments/safe/999-owner-calls.json` for
`OWNER` and one `deployments/safe/999-owner-calls-<owner>.json` per other owner with a call to sign. Commit
`deployments/` and `broadcast/Deploy.s.sol/999/run-latest.json`.

## 5. Verify on Sourcify

Step 4 submits every contract, libraries included. To check or redo one, without `--libraries` (the flag changes the
compiler settings and Sourcify then gives only a partial match):

```sh
J=deployments/detail/999.json; B=broadcast/Deploy.s.sol/999/run-latest.json
lib() { jq -r '.libraries[]' $B | grep ":$1:" | cut -d: -f3; }
V="forge verify-contract --chain 999 --verifier sourcify --watch"
$V $(lib CoreRecovery)  src/libraries/CoreRecovery.sol:CoreRecovery
$V $(lib VaultMath)     src/libraries/VaultMath.sol:VaultMath
$V $(lib CoreValuation) src/libraries/CoreValuation.sol:CoreValuation
$V $(lib CoreOrders)    src/libraries/CoreOrders.sol:CoreOrders
$V $(jq -r .openVaultOps $J)     src/OpenVaultOps.sol:OpenVaultOps
$V $(jq -r .openVaultQueue $J)   src/OpenVaultQueue.sol:OpenVaultQueue
$V $(jq -r .openVaultStop $J)    src/OpenVaultStop.sol:OpenVaultStop
$V $(jq -r .openVaultHolders $J) src/OpenVaultHolders.sol:OpenVaultHolders
$V $(jq -r .implementation $J)   src/OpenVault.sol:OpenVault
$V $(jq -r .factory $J)          src/VaultFactory.sol:VaultFactory
```

Each must show "Perfect match" or "Partial match" on `https://repo.sourcify.dev/999/<address>`. The reused contracts
are verified already.

## 6. Read checks

```sh
R="--rpc-url hyperliquid"; F=$(jq -r .factory deployments/999.json); SAFE=$OWNER
RR=0xee17b3C005d02c1D0257BE80794BCed68f93e163; PR=0xc52A9273ADb81051019d9416647D665bf284c0b1
cast call $F "owner()(address)" $R                      # == SAFE
cast call $F "pendingOwner()(address)" $R               # == 0x0
cast call $F "implementation()(address)" $R             # == .implementation
cast call $F "feeRouter()(address)" $R                  # == 0x538e520f4f4c73309c2940c097f98335736dc607
cast call $F "referralRouter()(address)" $R             # == RR
cast call $F "builder()(address)" $R                    # == BUILDER
cast call $F "builderMaxFeeRate()(uint64)" $R           # == BUILDER_MAX_FEE_RATE
cast call $F "creationFee()(uint256)" $R; cast call $F "minCoreGas()(uint256)" $R
cast call $F "platformFeeShareBps()(uint16)" $R; cast call $F "platformEntryFeePpm()(uint32)" $R
cast call $F "referralShares()((uint16,uint16,uint16,uint16))" $R   # == the REFERRAL_*_SHARE_BPS
cast call $F "tunables()((uint32,uint16,uint32,uint16,uint16,uint16))" $R
cast call $F "limits()((uint16,uint16,uint16,uint16,uint16,uint256))" $R
cast call $F "creationPaused()(bool)" $R                # false
I=$(jq -r .implementation deployments/999.json)
cast call $I "OPS()(address)" $R; cast call $I "QUEUE()(address)" $R   # == detail
cast call $I "STOP()(address)" $R; cast call $I "HOLDERS()(address)" $R # == detail
cast call $RR "isFactory(address)(bool)" $F $R          # false until the owner-calls batch runs, then true
cast call $PR "isFactory(address)(bool)" $F $R          # the same
```

The expected tunables and limits are in [docs/PARAMETERS.md](PARAMETERS.md) sections 2 and 2a.

## 7. Safe batches

1. **Allowlist.** app.safe.global → the Safe on HyperEVM → Apps → Transaction Builder → drag
   `contracts/deployments/safe/999-allowlist.json` in. Every `to` is the new factory; the calls match
   `script/allowlist/mainnet.json` (one `setSpotMarket(spotIndex, oraclePerp, true)` per pair, one
   `setHip3Dex(dex, true)` per dex, one `setCloseBps(asset, bps)` per entry of `closeBpsAssets`). The builder warns
   that the file has no checksum: expected for a generated file. Sign, collect signatures, execute. To rebuild a batch
   without redeploying: `SAFE=<safe> ALLOWLIST=script/allowlist/mainnet.json forge script script/SafeBatch.s.sol`.
2. **Owner calls**, one batch per owner, right after the allowlist: nobody can create a vault on the new factory before
   `ReferralRouter.setFactory(newFactory, true)` runs (`createVault` reverts `NotAllowed`). The batch also holds
   `VaultProfileRegistry.setFactory(newFactory, true)` (plus any `setFactory` / `setLegacy` the registry still
   lacks; the calls of a contract go to its own owner's batch), `setCreationPaused(true)` on each old factory the
   owner holds, and `setTunables` or `setBuilder` when those were asked for. An old factory owned by another Safe gets
   its pause in `999-owner-calls-<owner>.json`, signed by that Safe; the new factory works without it.
3. After execution: `cast call $F "spotMarkets()(uint64[])" $R` and `cast call $F "hip3Dexes()(uint32[])" $R` match
   the allowlist; `isFactory` on the router and the registry is true; `creationPaused()` is true on each old factory
   once its owner's batch ran.

## 8. Site switch

The site takes its addresses from `contracts/deployments/<chainId>.json`, not from environment variables.
`npm run contracts:sync` reads that file and `deployments/previous/`, and writes the earlier factories into the
deployment's `previous` list: the site lists every factory's vaults and reads what an earlier vault lacks from the vault
itself (`web/lib/vaults/features.ts`).

```sh
cd web
npm run contracts:sync
git diff --stat lib/contracts/generated   # abis, constants, deployments (with previous), docs, sources
```

Build settings: `NEXT_PUBLIC_NETWORK=mainnet`, `NEXT_PUBLIC_BUILDER_FEE` (at most `BUILDER_MAX_FEE_RATE`),
`NEXT_PUBLIC_REFERRAL_CODE` if there is one. The GitHub Pages build takes its chain from the repository's Actions
variables (README, "Run it"). Update the addresses in `README.md` and
[gitbook/reference/addresses.md](../gitbook/reference/addresses.md) with the library addresses from the broadcast
file, the date and the block.

## 9. Check the live site

The admin page shows the new factory, builder, tunables and the allowlisted markets; creating a vault prices the
creation fee plus `MIN_CORE_GAS`; a showcase (`/vault/<address>/welcome`) reads as before. A public vault is a draft
until its leader starts it: create one, add markets in a second transaction (`listMarkets`), check that a deposit
reverts `NotStarted`, start it (`start`) and deposit.

Then run [docs/MAINNET_RUN.md](MAINNET_RUN.md) section 9 against the new factory. Every vault created for it goes into
`web/lib/config/testCases.ts` (`TEST_CASES`: address, scenario, note, transaction links); the site lists those under
Test cases and keeps them out of Discover.

## Treasury

Creation fees (HYPE), platform fees on deposits (USDC) and the platform's shares of performance fees accumulate in
`FeeRouter`. Its owner moves them: `withdrawHype(to, amount)`, `withdraw(token, to, amount)`,
`redeemVaultShares(vault, shares, minAssets, markets)` (queues a withdrawal; `markets` as for `withdraw`).
