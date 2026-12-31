# Deploy runbook

The first mainnet platform went out in one command: from a clone of `main`, after the mainnet rehearsal's setup
(`docs/MAINNET_RUN.md`), `python3 web/scripts/mainnet-run/run.py production` deploys with the values of
[`deploy/mainnet.env`](../deploy/mainnet.env), whose `OWNER` is the multisig: every contract is owned by it from its
constructor, and the deployer (the rehearsal's W1, funded with 0.05 HYPE) only pays the gas. It switches big blocks on
and off, verifies each contract on Sourcify, checks `owner()` of the factory, `FeeRouter` and `VaultAccountFactory`, and
writes `allowlist.safe.json`: the allowlist as one batch to load in the multisig's Transaction Builder and sign. It
refuses to run while `contracts/deployments/999.json` holds a platform that is not the rehearsal's, so it does not
redeploy production.

Sections 1–5 are the same steps by hand, the general flow (testnet, a rehearsal). Section 6 is the step-by-step for
a new mainnet factory: a new OpenVault implementation with four modules and a new VaultFactory, owned by the Safe,
next to the earlier mainnet factories, whose vaults stay listed on the site. Its first paragraph says what the draft
deploy changes and what in the section is not updated for it yet.

## 1. Prepare the deployer

1. Create a keystore: `cast wallet import hypervaults-deployer --interactive` (the key never touches a file in the repo).
2. Fund it with HYPE on HyperEVM (testnet faucet: https://app.hyperliquid-testnet.xyz/drip).
3. The implementation and its modules are ~24 KB each and do not fit a small HyperEVM block (3M gas). Switch the
   deployer to big blocks (30M gas, one per minute) by sending the HyperCore action
   `{"type": "evmUserModify", "usingBigBlocks": true}` from that address — e.g. with `@nktkas/hyperliquid`:
   `exchange.evmUserModify({ usingBigBlocks: true })`. The address must already exist on HyperCore (send it 1+ USDC
   on Core first). Unset it afterwards.

## 2. Deploy contracts

```sh
cd contracts
export OWNER=0x…                 # multisig that controls factory fees and FeeRouter
export CREATION_FEE=1500000000000000       # 0.0015 HYPE (18 decimals), about 0.10 USD at 64 USD per HYPE
export MIN_CORE_GAS=50000000000000000      # 0.05 HYPE for a new vault's HyperCore gas: ~1 USD opens the account, ~1700 payouts left
export PLATFORM_ENTRY_FEE_BPS=1            # 0.01% of each deposit into our vaults
export PLATFORM_FEE_SHARE_BPS=500          # 5% of the leader's performance fee
export ACCOUNT_ENTRY_FEE_BPS=1             # 0.01% of each deposit into Hyperliquid's own vaults through us
export BUILDER=0x…               # builder address, an EOA (needs ≥100 USDC perp account value on Core); 0x0…0 for none
export BUILDER_MAX_FEE_RATE=50   # 5 bp, tenths of a basis point, at most 100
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
and the script sends more than 8 (9 when it reuses FeeRouter and VaultAccountFactory).

The script has no defaults for these, so nothing is deployed with a value nobody chose. `FEE_ROUTER` and
`ACCOUNT_FACTORY` (unset here) reuse existing contracts when set; every variable is listed in
`docs/PARAMETERS.md` section 1. The script writes `deployments/<chainId>.json`. Commit it.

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
accumulate in `FeeRouter`. The deposit fee is off (0) until the owner calls `factory.setPlatformEntryFee(ppm)` (millionths, max
10000 = 1%); it applies to vaults created after the call. The owner moves the funds:
`feeRouter.withdrawHype(to, amount)`, `feeRouter.withdraw(token, to, amount)`,
`feeRouter.redeemVaultShares(vault, shares, minAssets, markets)` (it queues a withdrawal; `markets` as for `withdraw`).

## 5. After deploy

- Run `docs/TESTNET_CHECKLIST.md` end to end, then the mainnet rehearsal in `docs/MAINNET_RUN.md` on a separate
  rehearsal deployment.
- Ownership checks: `factory.owner()` and the owner of every contract the script deployed must equal `OWNER`; a
  reused FeeRouter, VaultAccountFactory or ReferralRouter keeps the owner it had, which the script printed and
  wrote to `deployments/detail/<chainId>.json`; `referralRouter.isFactory(factory)` must be true before anyone
  creates a vault (the batch written for the router's owner, or the script itself when the deployer is that owner).
- Allow the markets strict vaults may list and set the closing bands of the illiquid ones. `python3 -I
scripts/allowlist.py mainnet` (or `testnet`) writes `contracts/script/allowlist/<network>.json` (the pairs, the
  HIP-3 dexes and, from the rules' `closeBps` map, `closeBpsAssets` / `closeBpsValues`: a market's closing band where
  the platform default, 30 bps, is too narrow) and prints what it kept and skipped; review it (spot pairs must be the
  same coin as their perp: knowledge X15). An EOA owner runs
  `FACTORY=<factory> ALLOWLIST=script/allowlist/mainnet.json DRY_RUN=true forge script script/Allowlist.s.sol` and
  sends the printed calls to the factory (`cast send <factory> <calldata>`; `setCloseBps` calls included). Not with
  `--broadcast`: `setSpotMarket` and `setHip3Dex` check the market against HyperCore's precompiles, and forge's own
  copy of the chain, on which it runs the script first, has none. A Safe owner signs the Transaction Builder batch the deploy script writes
  (section 6.7).

## 6. New factory on mainnet

**Draft public vaults (branch `bot/draft-vault`) need a new factory.** `listMarkets`, `start`, `draft()` and the
draft rule (`NotStarted`) are new OpenVault code: a new implementation with new OpenVaultOps, OpenVaultStop,
OpenVaultHolders and OpenVaultQueue (every module inherits the changed `OpenVaultBase`), a relinked CoreValuation
(the listing moved there, `CoreValuation.listMarkets`), so a new VaultFactory (its `implementation` is immutable).
The factory's own code is unchanged; its constructor arguments, the Safe batches (allowlist, `setFactory` on the
ReferralRouter and the VaultProfileRegistry, the old factory's pause) are as below. Vaults of earlier factories keep
their code: a strict vault there still activates on anyone's first call and has no `draft()` (the site reads it with
a fallback to false, `useVaultDraft`). The site's create flow must start each public vault (section 6.10).

**Not yet updated for the draft deploy** (owner to confirm before running it): the rest of this section, the env
example and the 6.6 checks still describe the deploy at block 55277990 (factory `0xed4B…1e12`, the first
ReferralRouter and VaultProfileRegistry). The platform live since 31 December 2026 (block 55384611) has the FeeRouter
`0x538e…c607`, ReferralRouter `0xee17…e163`, VaultProfileRegistry `0xc52A…c0b1` and VaultAccountFactory `0x0a95…6284`
(`README.md`, "Deployed on HyperEVM mainnet"), while `deploy/mainnet.env.example` still names the FeeRouter
`0x7b49…6822`, the VaultAccountFactory `0x90B9…86e8`, `REFERRAL_ROUTER=0x0` (a new router) and only the first two
factories in `OLD_FACTORY`, and `Deploy.s.sol` always deploys a new VaultProfileRegistry (no variable to reuse one).
The block-55277990 deploy, for reference:

This deploy needed a new OpenVault implementation (referral codes on deposits, the platform entry fee in millionths,
the trading fee on public vaults' market orders), four modules (OpenVaultHolders is new) and relinked libraries, so a
new VaultFactory (its `implementation` is immutable), the first ReferralRouter and the first VaultProfileRegistry
(one profile store for the vaults of every factory, this one and the two earlier ones; it replaces the per-factory
VaultProfiles, whose profiles are imported in 6.9). FeeRouter is reused from the current platform (deployed 2026-12-26, `contracts/deployments/999.json`): the treasury
stays in one place. `FeeRouter.redeemVaultShares` changed (the band argument gave way to `markets`) and so did
`VaultAccount` (R10-14: `withdraw` and `collect` clear `pendingTarget`), so the 31 December deploy took a new FeeRouter and a
new VaultAccountFactory (its implementation is immutable); depositors' accounts in Hyperliquid's own vaults made through the
old factory stay where they are and keep working, new ones go through the new factory.

| Contract                                                                        | Action                                                                                                                                                           | Owner                                                   |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| CoreRecovery, CoreValuation, CoreOrders (libs)                                  | new (forge deploys and links them)                                                                                                                               | —                                                       |
| OpenVaultOps, OpenVaultQueue, OpenVaultStop, OpenVaultHolders                   | new                                                                                                                                                              | —                                                       |
| ReferralRouter                                                                  | new (`REFERRAL_ROUTER=0x0`, the first one)                                                                                                                       | Safe                                                    |
| OpenVault (implementation)                                                      | new                                                                                                                                                              | —                                                       |
| VaultFactory                                                                    | new, builder on, referral shares from the env, tunables at defaults                                                                                              | Safe                                                    |
| VaultProfileRegistry                                                            | new (factories and legacy stores set by the Safe batch)                                                                                                          | Safe                                                    |
| FeeRouter `0x7b49c12fb4A92ADAB613eF0C7C99345c05606822`                          | reused (current platform's)                                                                                                                                      | its own, read on-chain by the script and recorded (6.1) |
| VaultAccountFactory `0x90B9a305c94f06B6FbA9924DD535952ac94886e8`                | reused (current platform's)                                                                                                                                      | its own, read on-chain and recorded                     |
| VaultFactory `0xAdE7264De79DB1a2A096A811e9b615A4C4288a65` (current, 2026-12-26) | stays; creation paused by its owner's batch; its vaults stay listed                                                                                              | its own, read on-chain                                  |
| VaultFactory `0x0f222435F4e4AC23BeA0e8DCd24d6D41de59f732` (first, 2026-12-24)   | stays; owned by another Safe than the current platform's, so its pause goes to a batch of its own (6.7), skipped if it is paused already; its vaults stay listed | its own, read on-chain                                  |

Every contract the script deploys is created with the Safe (`OWNER`) as its owner (`Ownable2Step`, owner set in the
constructor), so there is no `transferOwnership` / `acceptOwnership` step. A reused contract keeps the owner it has:
the script reads `owner()` on each, refuses one without code on mainnet (`ALLOW_EOA_OWNER=true` only for a
rehearsal), prints it and writes it to `deployments/detail/999.json` (`feeRouterOwner`, `accountFactoryOwner`,
`referralRouterOwner`). The deploy sends FeeRouter and VaultAccountFactory no call; the calls it has for a contract
with another owner (an old factory's pause, a reused router's `setFactory`) go into a batch for that owner.

### 6.1 Prerequisites

| What                       | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deployer keystore          | `cast wallet import hypervaults-deployer --interactive` (or the one of the first deploy). Any EOA: it owns nothing afterwards.                                                                                                                                                                                                                                                                                                                                                                        |
| HYPE for gas               | The local rehearsal (6.3) estimated about 56M gas over 13 transactions, 2 of them its stand-ins: about 50M for the 11 of the deploy. At 1 gwei that is about 0.05 HYPE; keep 0.5 HYPE on the deployer for a high big-block fee and a retry.                                                                                                                                                                                                                                                           |
| Big blocks                 | Most of the 11 transactions need more than a small block (3M): the implementation and the modules are near 24 KB each. The deployer exists on HyperCore (1+ USDC there) and sends `evmUserModify {usingBigBlocks: true}` before, `false` after (section 1.3).                                                                                                                                                                                                                                         |
| Builder account            | The platform's fee address, an EOA (a plain wallet): builder fees are claimed with the user-signed `claimRewards`, which a contract such as FeeRouter or the Safe cannot send (knowledge V10). Standard account mode and ≥ 100 USDC of **perp** account value on HyperCore: `curl -s https://api.hyperliquid.xyz/info -d '{"type":"clearinghouseState","user":"<BUILDER>"}' \| jq .marginSummary.accountValue`. Vaults send `approveBuilderFee` at activation; it fails while the builder lacks this. |
| Builder fee                | `BUILDER_MAX_FEE_RATE` (≤ 100 tenths of a bp) and the site's `NEXT_PUBLIC_BUILDER_FEE` (≤ the max rate) agreed.                                                                                                                                                                                                                                                                                                                                                                                       |
| Safe signers               | Enough signers of `OWNER` (the Safe that will own the new factory) available for two batches (allowlist; owner calls), and HYPE on the signer that executes. For each `OLD_FACTORY` owned by another Safe, signers of that Safe for its pause batch, or drop it from `OLD_FACTORY` and pause it by hand later.                                                                                                                                                                                        |
| Owners of reused contracts | `cast call <address> "owner()(address)" --rpc-url hyperliquid` on `FEE_ROUTER`, `ACCOUNT_FACTORY` and each `OLD_FACTORY` (an existing `REFERRAL_ROUTER` too) tells who holds them; the script reads the same and prints it. They need not equal `OWNER`. Write them down for 6.6 and 6.7.                                                                                                                                                                                                             |
| Code                       | `feat/referral-codes` merged and the full test suite green (`forge test`); deploy from that commit and write it down. `forge build` must compile, tests included, before `forge verify-contract` runs.                                                                                                                                                                                                                                                                                                |
| Fee settings               | `REFERRAL_CREATION_SHARE_BPS`, `REFERRAL_ENTRY_SHARE_BPS`, `REFERRAL_PERF_SHARE_BPS` (bps, each ≤ 10000), `REFERRAL_TRADE_SHARE_BPS` (bps, ≤ 5000; the example sets all four to 2500 = 25%), `REFERRAL_DURATION_DAYS`, `REFEREE_DISCOUNT_DAYS` (a new router's terms, days), `PLATFORM_ENTRY_FEE_PPM` (millionths) and `PLATFORM_TRADE_FEE_BPS` (bps, ≤ 10) in the env file, confirmed by the owner.                                                                                                  |
| Earlier factories          | `OLD_FACTORY` lists the factories to pause (comma-separated); `LEGACY_PROFILES` their VaultProfiles stores (6.7, 6.9). `cast call <factory> "creationPaused()(bool)"` tells whether one is paused already (the script skips a paused one by itself).                                                                                                                                                                                                                                                  |
| Allowlist                  | `contracts/script/allowlist/mainnet.json` reviewed: 15 spot pairs (incl. the reviewed aliases HSEI, HTAO, ONEAR, XMR2, HXMR) and 3 HIP-3 dexes (xyz 1, para 8, io 10). Re-run `python3 -I scripts/allowlist.py mainnet` and diff if it is days old.                                                                                                                                                                                                                                                   |

### 6.2 Environment

```sh
cp deploy/mainnet.env.example deploy/.env.mainnet   # git-ignored (.env.*); no keys in it
$EDITOR deploy/.env.mainnet                          # BUILDER (the placeholder stops the script), BUILDER_MAX_FEE_RATE
cd contracts
set -a; . ../deploy/.env.mainnet; set +a
```

`deploy/mainnet.env` keeps the values the first platform was deployed with (`run.py production`); the new factory
takes its own from the example file. Values to fill or confirm (all in the example file, explained in
`docs/PARAMETERS.md` section 1): `OWNER` (the Safe that will own the new factory; a placeholder in the example, on
which the script stops), `CREATION_FEE`, `MIN_CORE_GAS`, `PLATFORM_FEE_SHARE_BPS`,
`PLATFORM_ENTRY_FEE_PPM` (millionths), `PLATFORM_TRADE_FEE_BPS` (bps, ≤ 10), `REFERRAL_CREATION_SHARE_BPS`,
`REFERRAL_ENTRY_SHARE_BPS`, `REFERRAL_PERF_SHARE_BPS` (bps), `REFERRAL_TRADE_SHARE_BPS` (bps, ≤ 5000; 2500 = 25% each in the example), `REFERRAL_DURATION_DAYS`,
`REFEREE_DISCOUNT_DAYS` (days, a new router's), **`BUILDER`** (an EOA),
`BUILDER_MAX_FEE_RATE`, `FEE_ROUTER`, `ACCOUNT_FACTORY`, `REFERRAL_ROUTER` (`0x0…0` deploys the first one),
`ALLOWLIST`, `OLD_FACTORY` (the earlier factories to pause, comma-separated; delete the line to leave them open),
`LEGACY_PROFILES` (their VaultProfiles stores, each bound to one of them). Optional: `TUNABLE_*` (non-default
tunables), `POST_BUILDER*`.

Guards on chain 999: `BUILDER=0x0…0` is refused unless `ALLOW_NO_BUILDER=true`; an `OWNER` without code, or a reused
contract whose owner has none, is refused unless `ALLOW_EOA_OWNER=true`; `FEE_ROUTER`, `ACCOUNT_FACTORY`,
`REFERRAL_ROUTER` and `ALLOWLIST` must be set; a reused FeeRouter, VaultAccountFactory or ReferralRouter must have
code and an owner (the script reads and prints it; it need not be `OWNER`), and the account factory must pay that
FeeRouter; `BUILDER_MAX_FEE_RATE` must be 1–100 with a builder.

### 6.3 Rehearse locally (optional, no network)

The mainnet path on a fresh local chain that calls itself 999, with stand-ins for the reused contracts:

```sh
anvil --chain-id 999 --port 8599 &
set -a; . ../deploy/mainnet.env.example; set +a
BUILDER=0x000000000000000000000000000000000000bEEF \
  forge script script/local/DeployRehearsal.s.sol --sig "rehearse()" \
  --rpc-url http://127.0.0.1:8599 --sender 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
rm -rf deployments/rehearsal broadcast/DeployRehearsal.s.sol; kill %1
```

It prints the gas of every transaction and writes the batches to `deployments/rehearsal/` (deleted above). Last run
(2026-12-29, this branch): 13 transactions (2 of them the rehearsal's stand-ins), about 56M gas in all; the
owner-calls batch holds `ReferralRouter.setFactory`, the registry's `setFactory` / `setLegacy` calls and one
`setCreationPaused` per `OLD_FACTORY` entry (the stand-ins have no `owner()`, so their pauses land in `OWNER`'s
batch), the allowlist batch 18.

Without anvil, `forge test --match-contract DeployScriptTest` (`contracts/test/script/DeployScript.t.sol`) runs the
same mainnet path offline against stand-ins with the example file's shape: a FeeRouter and VaultAccountFactory owned
by another Safe than `OWNER`, three old factories (one owned by `OWNER`, one by the other Safe, one paused already)
and two legacy stores. It checks the files the script writes: the recorded owners, `999-owner-calls.json` for
`OWNER` and `999-owner-calls-<owner>.json` for the other Safe, and that an owner without code stops the script.

### 6.4 Simulate against mainnet, then deploy

```sh
# 1. Simulation only (reads mainnet state, sends nothing): checks Safe code, FeeRouter / account factory owners.
forge script script/Deploy.s.sol --rpc-url hyperliquid --disable-block-gas-limit --account hypervaults-deployer

# 2. Big blocks on for the deployer (section 1.3), then:
forge script script/Deploy.s.sol --rpc-url hyperliquid --account hypervaults-deployer \
  --broadcast --slow --disable-block-gas-limit --legacy --verify --verifier sourcify

# 3. Big blocks off.
```

The flags are those of section 2. `--slow` sends one transaction at a time and waits for its receipt; with big blocks
once a minute the deploy takes about 10 minutes. Order (dry run): CoreRecovery, CoreValuation, CoreOrders,
OpenVaultOps, OpenVaultQueue, OpenVaultStop, OpenVaultHolders, ReferralRouter, OpenVault, VaultFactory,
VaultProfileRegistry. If it stops halfway, re-run the
same command with `--resume` instead of starting over (a fresh run would deploy a second set).

The script reads every wired value back (owner, no pending owner, implementation and its four modules, FeeRouter,
ReferralRouter and the referral shares, builder, fees, tunables at defaults, the registry's owner) and stops
before writing files on a mismatch. Then it writes (`docs/PARAMETERS.md` section 1): `deployments/999.json` (the
current platform's file moves to `deployments/previous/999-54971579.json`, next to the first platform's
`999-54767458.json`: the site keeps listing both factories' vaults from there), `deployments/detail/999.json`,
`deployments/safe/999-allowlist.json`, `deployments/safe/999-owner-calls.json` for `OWNER` (`setFactory` on a new
router is always in it) and one `deployments/safe/999-owner-calls-<owner>.json` per other owner with a call to
sign (an old factory owned by another Safe). Commit `deployments/` and `broadcast/Deploy.s.sol/999/run-latest.json`.

### 6.5 Verify on Sourcify

`--verify --verifier sourcify` in 6.4 submits every contract, libraries included. To check or redo one by one
(without `--libraries`, as in section 2):

```sh
J=deployments/detail/999.json; B=broadcast/Deploy.s.sol/999/run-latest.json
lib() { jq -r '.libraries[]' $B | grep ":$1:" | cut -d: -f3; }
V="forge verify-contract --chain 999 --verifier sourcify --watch"
$V $(lib CoreRecovery)  src/libraries/CoreRecovery.sol:CoreRecovery
$V $(lib CoreValuation) src/libraries/CoreValuation.sol:CoreValuation
$V $(lib CoreOrders)    src/libraries/CoreOrders.sol:CoreOrders
$V $(jq -r .openVaultOps $J)   src/OpenVaultOps.sol:OpenVaultOps
$V $(jq -r .openVaultQueue $J) src/OpenVaultQueue.sol:OpenVaultQueue
$V $(jq -r .openVaultStop $J)  src/OpenVaultStop.sol:OpenVaultStop
$V $(jq -r .openVaultHolders $J) src/OpenVaultHolders.sol:OpenVaultHolders
$V $(jq -r .referralRouter $J) src/ReferralRouter.sol:ReferralRouter
$V $(jq -r .implementation $J) src/OpenVault.sol:OpenVault
$V $(jq -r .factory $J)        src/VaultFactory.sol:VaultFactory
$V $(jq -r .profileRegistry $J) src/VaultProfileRegistry.sol:VaultProfileRegistry
```

Each must show "Perfect match" or "Partial match" on `https://repo.sourcify.dev/999/<address>`. FeeRouter,
VaultAccountFactory and the VaultAccount implementation are already verified (first deploy).

### 6.6 Ownership and settings checks (read calls)

```sh
R="--rpc-url hyperliquid"; F=$(jq -r .factory deployments/999.json); SAFE=$OWNER   # the env file's OWNER
cast call $F "owner()(address)" $R                      # == SAFE
cast call $F "pendingOwner()(address)" $R               # == 0x0
cast call $F "implementation()(address)" $R             # == .implementation
cast call $F "feeRouter()(address)" $R                  # == 0x7b49c12fb4A92ADAB613eF0C7C99345c05606822
cast call $F "builder()(address)" $R                    # == BUILDER
cast call $F "builderMaxFeeRate()(uint64)" $R           # == BUILDER_MAX_FEE_RATE
cast call $F "creationFee()(uint256)" $R; cast call $F "minCoreGas()(uint256)" $R
cast call $F "platformFeeShareBps()(uint16)" $R; cast call $F "platformEntryFeePpm()(uint32)" $R   # 500, 100
cast call $F "referralRouter()(address)" $R             # == .referralRouter
cast call $F "referralShares()((uint16,uint16,uint16,uint16))" $R   # == the env's REFERRAL_*_SHARE_BPS
RR=$(jq -r .referralRouter deployments/999.json)
cast call $RR "owner()(address)" $R                     # == SAFE
cast call $RR "referralDuration()(uint32)" $R; cast call $RR "refereeDiscount()(uint32)" $R   # == the env's days × 86400
cast call $RR "isFactory(address)(bool)" $F $R          # false until the owner-calls batch runs, then true
cast call $F "tunables()((uint32,uint16,uint32,uint16,uint16,uint16))" $R   # (10000000, 5, 15552000, 10, 1, 30)
cast call $F "limits()((uint16,uint16,uint16,uint16,uint16,uint256))" $R      # (5000, 100, 100, 200, 0, 100000000)
cast call $F "creationPaused()(bool)" $R                # false
I=$(jq -r .implementation deployments/999.json)
cast call $I "OPS()(address)" $R; cast call $I "QUEUE()(address)" $R; cast call $I "STOP()(address)" $R   # == detail
cast call $I "HOLDERS()(address)" $R                                                                    # == detail
cast call $(jq -r .profileRegistry deployments/999.json) "owner()(address)" $R                          # == SAFE
D=deployments/detail/999.json
cast call 0x7b49c12fb4A92ADAB613eF0C7C99345c05606822 "owner()(address)" $R   # == jq -r .feeRouterOwner $D (the owner it had)
cast call 0x90B9a305c94f06B6FbA9924DD535952ac94886e8 "owner()(address)" $R   # == jq -r .accountFactoryOwner $D
```

### 6.7 Safe batches

1. **Allowlist.** app.safe.global → the Safe on HyperEVM → Apps → Transaction Builder → drag
   `contracts/deployments/safe/999-allowlist.json` in. Check: 18 calls plus one `setCloseBps(asset, bps)` per entry
   of the file's `closeBpsAssets` (none at the time of writing), every `to` is the new factory, the values match
   `script/allowlist/mainnet.json` (15 `setSpotMarket(spotIndex, oraclePerp, true)`, 3 `setHip3Dex(dex, true)`).
   The builder warns that the file has no checksum: expected for a generated file. Sign, collect signatures, execute.
   The committed template `contracts/script/safe/allowlist-mainnet.template.json` holds the same 18 calls with the
   placeholder `0xFACTORY_ADDRESS_FILLED_AFTER_DEPLOY` as `to` (the builder refuses it, so it cannot be sent by
   mistake); review it before the deploy. To rebuild a batch without redeploying:
   `SAFE=<safe> ALLOWLIST=script/allowlist/mainnet.json forge script script/SafeBatch.s.sol` (factory from
   `deployments/999.json`; `FACTORY=0x…` to name one, `FACTORY=placeholder` for the template).
2. **Owner calls**, one batch per owner. `deployments/safe/999-owner-calls.json`, for `OWNER`:
   `ReferralRouter.setFactory(newFactory, true)` (raw calldata; without it `createVault` reverts `NotAllowed`, since
   the factory registers each vault with the router), `VaultProfileRegistry.setFactory(f, true)` for the new factory
   and each `OLD_FACTORY` (raw calldata; the leaders of those vaults may then write profiles) and
   `VaultProfileRegistry.setLegacy(store, true)` for each `LEGACY_PROFILES` store
   (`0xcDe30BcF5B73AF929A0A34a5f897aeC477852CfF` of the first factory, `0xe642F9b4e35c97E032bc0e8d0b7F75777Bc3e0ce`
   of the current one; the import of 6.9 reads them), `setCreationPaused(true)` on each factory of `OLD_FACTORY`
   that `OWNER` owns; `setTunables` with raw calldata when non-default tunables were set (the description field
   lists the six values); `setBuilder` when the builder comes after the deploy. Each call was tried as its owner
   in the script's simulation. Nobody can create a vault on the new factory before this batch runs, so execute it
   right after the allowlist. `deployments/safe/999-owner-calls-<owner>.json`, one per other owner: the
   `setCreationPaused(true)` of an `OLD_FACTORY` that another Safe owns (the first mainnet factory), loaded in that
   Safe's Transaction Builder by its signers; the new factory works without it, the old one just stays open until
   it runs. A reused router owned by another Safe puts its `setFactory` there too, and that one is needed before
   anyone creates a vault.
3. After execution: `cast call $F "spotMarkets()(uint64[])" $R` (15), `cast call $F "hip3Dexes()(uint32[])" $R`
   (`[1, 8, 10]`), `cast call $F "spotOracle(uint64)(uint32)" 107 $R` (160 = HYPE perp 159 + 1),
   `cast call $RR "isFactory(address)(bool)" $F $R` (true),
   `cast call 0xAdE7264De79DB1a2A096A811e9b615A4C4288a65 "creationPaused()(bool)" $R` and the same on
   `0x0f222435F4e4AC23BeA0e8DCd24d6D41de59f732` (true, each once its owner's batch ran); with
   `PR=$(jq -r .profileRegistry deployments/999.json)`:
   `cast call $PR "factories()(address[])" $R` (the three factories), `cast call $PR "isFactory(address)(bool)" $F $R`
   (true, and for both old factories), `cast call $PR "isLegacy(address)(bool)" <store> $R` (true for both stores).

### 6.8 Site switch

The site takes its addresses from `contracts/deployments/<chainId>.json`, not from `NEXT_PUBLIC_*` variables. The
deploy script already replaced `999.json` and moved the current platform's file to
`deployments/previous/999-54971579.json`, next to the first platform's `999-54767458.json`. `npm run contracts:sync`
reads the top folder and `previous/`, and writes the earlier factories into the deployment's `previous` list: the
site (`factories` in `web/lib/config/network.ts`) lists the vaults of every factory, opens their pages and reads
every profile from the one VaultProfileRegistry (`profileRegistry`), falling back to an earlier factory's
VaultProfiles (`previous[].vaultProfiles`) for a vault not imported yet (6.9); what an earlier vault lacks (referral codes, the leader referrer, the
fee in millionths, the trading fee) it finds out from the vault itself (`web/lib/vaults/features.ts`). No
placeholder to fill by hand: the script's `999.json` is the config.

```sh
cd web
npm run contracts:sync            # new ABIs (constants, errors, docs) + the new 999.json with `previous`
git diff --stat lib/contracts/generated   # abis, constants, deployments (previous: two factories), docs, sources
```

Server environment (`web/.env.local` on the host, `deploy/.env` for the hosted build): `NEXT_PUBLIC_NETWORK=mainnet`,
`NEXT_PUBLIC_BUILDER_FEE=<tenths of a bp, ≤ BUILDER_MAX_FEE_RATE>`, `NEXT_PUBLIC_REFERRAL_CODE` if one exists.
Update the addresses in `README.md` ("Deployed on HyperEVM mainnet") and `gitbook/reference/addresses.md`, with the
library addresses from the broadcast file and the date and block.

### 6.9 Import the existing profiles

After the owner-calls batch (6.7) has named the two legacy stores, copy every profile they hold into the registry,
one `importLegacy(store, vault)` per vault with a profile. Anyone may send these (the registry reads the store
itself, and a vault that already has a key in the registry is refused), so the deployer key does; each costs about
what the original `setProfile` cost (under 3M gas). Until this is done the site shows those vaults' profiles from
the legacy stores (`useVaultProfile.ts`, `LEGACY_FALLBACK`).

```sh
cd contracts
DRY_RUN=true forge script script/ImportProfiles.s.sol --rpc-url $R          # lists "would import <vault> <name>"
forge script script/ImportProfiles.s.sol --rpc-url $R --account <deployer> --broadcast
cast call $PR "hasProfile(address)(bool)" <vault> $R                        # true for each listed vault
```

The script takes the stores from `deployments/previous/*.json` (`vaultProfiles`) and the registry from
`deployments/999.json` (`profileRegistry`); `LEGACY_PROFILES` / `REGISTRY` name them by hand. Re-running it imports
only what is still missing. Afterwards set `LEGACY_FALLBACK` to false and drop `vaultProfiles` from the deployment
files in a follow-up: the site then reads the registry only.

### 6.10 Check the live site

After 6.6, 6.7 and 6.9 pass: build, then check on the live site that the admin page shows the new factory, builder,
tunables and 15 + 3 markets, that creating a vault prices the creation fee + `MIN_CORE_GAS`, and that an imported
showcase (`/vault/<address>/welcome`) reads as before. On the new factory a public vault is a draft until its leader
starts it: create one, add markets in a second transaction (`listMarkets`), check that a deposit reverts
`NotStarted`, start it (`start`) and deposit. Then the mainnet test cases (6.11).

### 6.11 Mainnet test cases

Run `docs/MAINNET_RUN.md` section 9 ("Run on the new factory") against the new factory. Every vault created for it
goes into `web/lib/config/testCases.ts` (`TEST_CASES`: address, scenario, note, transaction links); the site lists
those under Test cases and keeps them out of Discover.
