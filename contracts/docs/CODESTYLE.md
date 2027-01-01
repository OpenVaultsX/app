# Solidity — Code Style (OpenVaults contracts)

> Inherits the engineering rules in `../../CONTRIBUTING.md`. Documents what this package already does — match it.

## Toolchain
- Foundry, solc **0.8.28**, `evm_version = cancun`, optimizer 200 runs, **`via_ir = false`**
  (with via-IR, `block.number` is cached inside tests and the simulator's `vm.roll` goes backwards).
- `forge fmt` with `foundry.toml [fmt]`: line length 120, double quotes, `uint256` not `uint`, sorted imports.
- Dependencies are git submodules in `lib/`: `forge-std`, `openzeppelin-contracts` (v5.4.0), `hyper-evm-lib`.

## Layout
```
src/
  OpenVault.sol         one vault (clone): views, creation, forwarding stubs
  OpenVaultBase.sol     storage, constants and helpers every module inherits (append-only storage)
  OpenVaultQueue.sol    withdrawals: the exit quote, the one closing round, resolution  (DELEGATECALL module)
  OpenVaultOps.sol      leader and trading functions (orders pay the platform's trading fee) (DELEGATECALL module)
  OpenVaultStop.sol     stop, recovery, prune/reactivate, approveBuilder, the NAV lists  (DELEGATECALL module)
  OpenVaultHolders.sol  deposits (referral codes), distribution after a stop, claimHeld  (DELEGATECALL module)
  libraries/            VaultMath (every formula, pure; golden vectors in ../vectors), CoreValuation (one walk of
                        the account, lists), CoreOrders (closes, stop steps, price band, what filled), CoreRecovery —
                        external, linked at deploy, keep the vault and its modules under 24 KB
  VaultFactory.sol      creation + platform settings and tunables
  FeeRouter.sol         platform revenue
  ReferralRouter.sol    referral codes, referrers (bindings with a term), referrers' balances
  VaultAccount(Factory) per-depositor accounts; VaultProfileRegistry leader profiles (key–value, every factory); VaultProfiles the legacy per-factory store
  interfaces/           IOpenVault: events, errors, external API
  types/VaultTypes.sol  shared structs and enums
  types/Constants.sol   shared file-level constants
test/
  utils/VaultTestBase.sol   offline simulator + USDC/CoreDepositWallet mocks
  mocks/                    MockUSDC, MockCoreDepositWallet
  *.t.sol                   one contract per concern; fuzz in Accounting.t.sol
script/Deploy.s.sol         writes deployments/<chainId>.json
```

## Patterns
- **HyperCore access only via `hyper-evm-lib`** (`CoreWriterLib.*`, `PrecompileLib.*`, `HLConstants.*`).
- **Events and errors live in the interface**, so the web ABI and tests share one definition. A library that emits
  or reverts on the vault's behalf uses the interface's (`emit IOpenVault.SpotTracked(...)`), never its own copy.
- **Storage is declared only in `OpenVaultBase`** and only appended to once an implementation is deployed: OpenVault
  and the four modules must keep one layout (`forge inspect <C> storageLayout`, identical but for the contract name).
  A variable no longer used stays.
- **No arithmetic in the modules**: every formula is a `VaultMath` function (pure); the modules read, compare, write
  and send. A new formula goes there with a case in `test/vectors/VaultMathVectors.t.sol`.
- **Shared values live once**, as file-level constants in `types/Constants.sol`, imported by contracts and libraries;
  a public getter is `= Constants.X`. No copies in libraries, no bare `10_000` / `100_000` asset offsets.
- **Units:** USDC and USD amounts 6 decimals; CoreWriter prices and sizes and `*E8` prices 1e8 × human; spot token
  balances in wei; share prices 18 decimals (`PRICE_SCALE` 1e30 over 18-decimal shares); `*Bps` basis points; the
  builder fee rate tenths of a basis point (HyperCore's unit).
- **Custom errors carry the numbers** the caller needs (`OrderTooLarge(notional, maxNotional)`).
- **Section banners** (`/*////// Name //////*/`) group functions: creation, deposits, settlement, funds, trading,
  emergency, views, internal.
- NatSpec on every external function: what it does and who may call it. `@dev` for units and Hyperliquid quirks.
- Units in names or comments at every boundary (see the money section of the shared standards).
- `nonReentrant` on every function that moves USDC or shares.

## Contract size
`OpenVault` runtime is 24,206 B, about 370 B under the 24,576 B limit (EIP-170): a new public getter or stub costs
40–60 B, so anything bigger goes into a module or a library. `OpenVaultQueue` ~24.1 KB, `OpenVaultOps` ~23.0 KB,
`OpenVaultStop` ~21.6 KB and `OpenVaultHolders` ~21.5 KB. `claimHeld`, `checkpoint` and the distribution run in
`OpenVaultHolders`, `emergencyCancel`, `prune`, `approveBuilder` and the leader's NAV-list functions (`addPerpDex`,
`trackSpot`, `trackCoreVault` and their reverse) and a draft's `listMarkets` in `OpenVaultStop`, `start` in `OpenVaultOps`, the
listing checks in `CoreValuation.listMarkets` (the creation's and a draft's), and the checks of
`sellUntrackedSpot` in `CoreOrders.sellOffList` for size only; non-Ops modules activate the vault by calling its own
`activate` (the code lives in Ops). New logic goes into `libraries/` or the module with room; check with
`forge build --skip test --sizes` (production contracts only; the test harnesses are over the limit by design).

## Tests
- Offline simulator: `CoreSimulatorLib.init()` + `hyperCore.setUseRealL1Read(false)` — no RPC, CI-safe.
- Advance blocks with `_nextBlocks(n)`. `_createVault` already waits out the creation transfer.
- Simulate the leader's API key trading with `_openHypeLong(vault, size)` (CoreWriter order from the vault address).
- Oracle prices: `vm.mockCall` on `ORACLE_PX_PRECOMPILE_ADDRESS` (the simulator has no oracle setter).
- `FOUNDRY_PROFILE=ci forge test` runs 1024 fuzz runs.
