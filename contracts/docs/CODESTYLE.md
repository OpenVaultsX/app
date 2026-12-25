# Solidity — Code Style (OpenVaults contracts)

> Inherits `../../docs/codestyle/README.md`. Documents what this package already does — match it.

## Toolchain
- Foundry, solc **0.8.28**, `evm_version = cancun`, optimizer 200 runs, **`via_ir = false`**
  (with via-IR, `block.number` is cached inside tests and the simulator's `vm.roll` goes backwards).
- `forge fmt` with `foundry.toml [fmt]`: line length 120, double quotes, `uint256` not `uint`, sorted imports.
- Dependencies are git submodules in `lib/`: `forge-std`, `openzeppelin-contracts` (v5.4.0), `hyper-evm-lib`.

## Layout
```
src/
  OpenVault.sol        one vault (clone)
  libraries/            CoreValuation (NAV, exposure), CoreOrders (pro-rata close, price band) — external,
                        linked at deploy, keep OpenVault under the size limit
  VaultFactory.sol      creation + platform settings
  FeeRouter.sol         platform revenue
  interfaces/           IOpenVault: events, errors, external API
  types/VaultTypes.sol  shared structs and enums
test/
  utils/VaultTestBase.sol   offline simulator + USDC/CoreDepositWallet mocks
  mocks/                    MockUSDC, MockCoreDepositWallet
  *.t.sol                   one contract per concern; fuzz in Accounting.t.sol
script/Deploy.s.sol         writes deployments/<chainId>.json
```

## Patterns
- **HyperCore access only via `hyper-evm-lib`** (`CoreWriterLib.*`, `PrecompileLib.*`, `HLConstants.*`).
- **Events and errors live in the interface**, so the web ABI and tests share one definition.
- **Custom errors carry the numbers** the caller needs (`OrderTooLarge(notional, maxNotional)`).
- **Section banners** (`/*////// Name //////*/`) group functions: creation, deposits, settlement, funds, trading,
  emergency, views, internal.
- NatSpec on every external function: what it does and who may call it. `@dev` for units and Hyperliquid quirks.
- Units in names or comments at every boundary (see the money section of the shared standards).
- `nonReentrant` on every function that moves USDC or shares.

## Contract size
`OpenVault` runtime is ~23.7 KB, `OpenVaultQueue` ~24.4 KB, `OpenVaultOps` ~23.5 KB and `OpenVaultStop` ~24.0 KB (limit
24.576 KB). Deposits, `prune` and `approveBuilder` run in `OpenVaultStop`, the distribution in `OpenVaultQueue` and the
checks of `sellUntrackedSpot` in `CoreOrders.sellOffList` for size only; non-Ops modules activate the vault by calling
its own `activate` (the code lives in Ops). New logic goes into `libraries/`; check with `forge build src --sizes`.

## Tests
- Offline simulator: `CoreSimulatorLib.init()` + `hyperCore.setUseRealL1Read(false)` — no RPC, CI-safe.
- Advance blocks with `_nextBlocks(n)`. `_createVault` already waits out the creation transfer.
- Simulate the leader's API key trading with `_openHypeLong(vault, size)` (CoreWriter order from the vault address).
- Oracle prices: `vm.mockCall` on `ORACLE_PX_PRECOMPILE_ADDRESS` (the simulator has no oracle setter).
- `FOUNDRY_PROFILE=ci forge test` runs 1024 fuzz runs.
