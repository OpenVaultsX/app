# OpenVaults

[![CI](https://github.com/OpenVaultsX/app/actions/workflows/ci.yml/badge.svg)](https://github.com/OpenVaultsX/app/actions/workflows/ci.yml)
[![Pages](https://github.com/OpenVaultsX/app/actions/workflows/pages.yml/badge.svg)](https://github.com/OpenVaultsX/app/actions/workflows/pages.yml)
[![License: BUSL-1.1](https://img.shields.io/badge/license-BUSL--1.1-blue)](LICENSE)

Trading vaults on [Hyperliquid](https://hyperliquid.xyz), held by HyperEVM contracts as
[Hyperliquid's vault docs](https://hyperliquid.gitbook.io/hyperliquid-docs/hypercore/vaults) describe: spot and perps,
accounting on-chain. Anyone can open a vault, with no 10,000 USDC fee.

**Site:** [openvaultsx.github.io/app](https://openvaultsx.github.io/app/) · **Docs:**
[on the site](https://openvaultsx.github.io/app/en/docs/) or [in this repo](gitbook/README.md) · **Security:**
[review and fixes](docs/SECURITY_REVIEW.md), [reporting](SECURITY.md)

The screenshots are from the local demo chain (`DEMO=1 ./scripts/devnet.sh`): a local HyperEVM with a simulated
HyperCore, three demo vaults with a month of history, test money only.

![Vault list: OpenVaults vaults next to Hyperliquid's own, with 30-day return, value locked and the leader's stake](docs/images/vaults.jpg)

| A vault                                                                                         | The leader's terminal                                                                                               |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| ![Vault page: value, PnL, exposure, margin and fees read from the chain](docs/images/vault.jpg) | ![Trading terminal: Hyperliquid's chart and order book, the vault's positions and margin](docs/images/terminal.jpg) |

| The leader's showcase                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ![Showcase: the leader's own text, stored in a contract, next to figures the site reads from the chain and the leader cannot edit](docs/images/showcase.jpg)                          |
| A full-screen page a leader can share. The text is theirs, kept on-chain in `VaultProfiles`; the figures are read from the vault and Hyperliquid. [More](gitbook/leaders/showcase.md) |

| Creating a vault                                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ![Create flow: name, mode, markets and risk, fees and terms, seed; a live preview of the card and the terms depositors will see](docs/images/create.jpg) |

## How a vault works

- A vault is a contract with its own HyperCore account at the same address
  ([HyperEVM and HyperCore](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore)).
- Depositors get shares. Deposits and withdrawals are priced at once at the live share price, as on Hyperliquid's own
  vaults. Shares cannot be transferred.
- The leader trades the account but cannot withdraw it. Money leaves HyperCore only through the contract, pro rata to
  shares.
- Two modes:
  - **Public vault.** Every order goes through the contract and is checked on-chain: listed markets only, a price band
    around the oracle, a size cap per order and 3x the vault's value in total.
  - **API vault.** The leader trades through the Hyperliquid API with a key the contract registers. Meant only for
    people who trust the leader.
- Anyone can stop a vault whose withdrawal waits a day unpaid, or whose share price falls past the leader's drawdown
  limit. After a stop every position is closed and every holder is paid the same amount per share.

The site also puts USDC from HyperEVM into Hyperliquid's own vaults (HLP, a leader's vault) through a personal
`VaultAccount`: [Hyperliquid's own vaults](gitbook/using/hyperliquid-vaults.md).

## Where to look

| Topic                                                  | Page                                                                                                                                                             |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deposit, withdraw, lock-up, what you are paid          | [Deposit and withdraw](gitbook/using/deposit-and-withdraw.md)                                                                                                    |
| Open a vault, every setting                            | [Create a vault](gitbook/leaders/create-a-vault.md) · [Public vault or API vault](gitbook/leaders/trading-modes.md)                                              |
| Fees: creation, entry, performance, closing            | [Fees](gitbook/how-it-works/fees.md) · [All parameters](docs/PARAMETERS.md)                                                                                      |
| Contracts, money flows, NAV                            | [Architecture (site docs)](gitbook/how-it-works/architecture.md) · [Architecture (engineering)](ARCHITECTURE.md)                                                 |
| What happens on a stop                                 | [Emergency stop](gitbook/how-it-works/emergency-stop.md)                                                                                                         |
| What the code guarantees, what can go wrong            | [Guarantees](gitbook/security/guarantees.md) · [Risks](gitbook/security/risks.md) · [Open risks](docs/knowledge/open-risks.md)                                   |
| Tests and invariants                                   | [Tests and invariants](gitbook/security/tests.md) · [`contracts/test/`](contracts/test)                                                                          |
| Security review #1 and its fixes                       | [docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md) · [issues](https://github.com/OpenVaultsX/app/issues?q=is%3Aissue) · [regression tests](contracts/test/audit) |
| Hyperliquid behaviour the code relies on, with sources | [Knowledge base](docs/knowledge/README.md) · [Hyperliquid facts](docs/knowledge/hyperliquid-facts.md)                                                            |
| Trying the demo: what is simulated, what to check      | [Demo checklist](docs/DEMO_CHECKLIST.md)                                                                                                                         |
| What must be checked on testnet before mainnet         | [Testnet checklist](docs/TESTNET_CHECKLIST.md)                                                                                                                   |
| Deploying contracts and the site                       | [Deploy runbook](docs/DEPLOY.md) · [`deploy/`](deploy)                                                                                                           |
| Contract reference (functions, events, errors)         | [Contracts](gitbook/reference/contracts/README.md) · [Addresses](gitbook/reference/addresses.md)                                                                 |

## Deployed on HyperEVM mainnet

Chain 999, deployed on 24 December 2026 from `main` (block 54767458). Every contract's source is verified on
[Sourcify](https://sourcify.dev): each address below opens its verified code. The same addresses are in
[`contracts/deployments/999.json`](contracts/deployments/999.json).

| Contract                      | Address                                                                                                                  | Role                                             |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| VaultFactory                  | [`0x0f222435F4e4AC23BeA0e8DCd24d6D41de59f732`](https://repo.sourcify.dev/999/0x0f222435F4e4AC23BeA0e8DCd24d6D41de59f732) | creates vaults; platform settings for new vaults |
| OpenVault (implementation)    | [`0x03d912524590d718FC08503af5DF2a1921045b2E`](https://repo.sourcify.dev/999/0x03d912524590d718FC08503af5DF2a1921045b2E) | the code every vault runs                        |
| OpenVaultQueue                | [`0xcbd9062600a20DA98FbeC08214A3fbb801E7C284`](https://repo.sourcify.dev/999/0xcbd9062600a20DA98FbeC08214A3fbb801E7C284) | deposits and withdrawals                         |
| OpenVaultOps                  | [`0x29c8B301741359414E982384668b374fA22E3BC5`](https://repo.sourcify.dev/999/0x29c8B301741359414E982384668b374fA22E3BC5) | leader, orders, trading key                      |
| OpenVaultStop                 | [`0x42540a98e82B12d54a2C6eA26057443eE5fa6Fa5`](https://repo.sourcify.dev/999/0x42540a98e82B12d54a2C6eA26057443eE5fa6Fa5) | stop, distribution, recovery                     |
| FeeRouter                     | [`0x5c71270d858de1596fEE6aa4d3A1f824902c0139`](https://repo.sourcify.dev/999/0x5c71270d858de1596fEE6aa4d3A1f824902c0139) | platform treasury                                |
| VaultAccountFactory           | [`0xcbe6018bd0d8087a3DD9084834dE9CA3a736F91b`](https://repo.sourcify.dev/999/0xcbe6018bd0d8087a3DD9084834dE9CA3a736F91b) | deposits into Hyperliquid's own vaults           |
| VaultAccount (implementation) | [`0x721daB0708Bb4618ea19886a053e882523d5CadB`](https://repo.sourcify.dev/999/0x721daB0708Bb4618ea19886a053e882523d5CadB) | a depositor's own HyperCore account              |
| VaultProfiles                 | [`0xcDe30BcF5B73AF929A0A34a5f897aeC477852CfF`](https://repo.sourcify.dev/999/0xcDe30BcF5B73AF929A0A34a5f897aeC477852CfF) | leaders' public profiles                         |
| CoreOrders (library)          | [`0x5E2C074a819D83EBB493D7349db99eCe070FAeAa`](https://repo.sourcify.dev/999/0x5E2C074a819D83EBB493D7349db99eCe070FAeAa) | closes                                           |
| CoreValuation (library)       | [`0x83337D9989Bd6Ffa055b2B16BE5Cc424f2f41e53`](https://repo.sourcify.dev/999/0x83337D9989Bd6Ffa055b2B16BE5Cc424f2f41e53) | NAV                                              |
| CoreRecovery (library)        | [`0x041A1557A4eBCBE040c896aF56D97B413E9ED903`](https://repo.sourcify.dev/999/0x041A1557A4eBCBE040c896aF56D97B413E9ED903) | recovery                                         |

Every vault is an EIP-1167 clone of the `OpenVault` implementation: its own code is a 45-byte proxy that runs the
verified implementation above, so explorers show the implementation's source for it. A vault is genuine when
`VaultFactory.isVault(vault)` returns true; the site checks this before it shows a vault. A vault's Hyperliquid account
has the same address as its contract. Each depositor's `VaultAccount` is a clone of the `VaultAccount` implementation,
created by `VaultAccountFactory`.

Platform settings at launch, readable from the contracts ([`deploy/mainnet.env`](deploy/mainnet.env)):

| Setting                                                             | Value       |
| ------------------------------------------------------------------- | ----------- |
| Creation fee                                                        | 0.0015 HYPE |
| HYPE a new vault must bring for its HyperCore gas                   | 0.05 HYPE   |
| Platform fee on deposits into OpenVaults vaults                     | 0.01%       |
| Platform share of the leader's performance fee                      | 5%          |
| Platform fee on deposits into Hyperliquid's vaults through the site | 0.01%       |
| Builder fee                                                         | none        |

Settings change only for vaults created after the change; nobody can change a vault that exists.

## Contracts

| Contract                                                                              | Source                                  | Reference                                           |
| ------------------------------------------------------------------------------------- | --------------------------------------- | --------------------------------------------------- |
| `OpenVault`: one vault, shares, views; forwards to the three modules below            | [src](contracts/src/OpenVault.sol)      | [docs](gitbook/reference/contracts/OpenVault.md)    |
| `OpenVaultQueue`: deposits, withdrawals, closing for a withdrawal                     | [src](contracts/src/OpenVaultQueue.sol) |                                                     |
| `OpenVaultOps`: leader, orders, trading key                                           | [src](contracts/src/OpenVaultOps.sol)   |                                                     |
| `OpenVaultStop`: stop, closes after it, distribution, recovery                        | [src](contracts/src/OpenVaultStop.sol)  |                                                     |
| `VaultFactory`: creates vaults, platform settings for new vaults                      | [src](contracts/src/VaultFactory.sol)   | [docs](gitbook/reference/contracts/VaultFactory.md) |
| `FeeRouter`: platform treasury                                                        | [src](contracts/src/FeeRouter.sol)      | [docs](gitbook/reference/contracts/FeeRouter.md)    |
| `VaultAccount(Factory)`: a depositor's own HyperCore account for Hyperliquid's vaults | [src](contracts/src/VaultAccount.sol)   | [docs](gitbook/reference/contracts/VaultAccount.md) |
| `CoreValuation`, `CoreOrders`, `CoreRecovery`: NAV, closes, recovery                  | [src](contracts/src/libraries)          | [docs](gitbook/reference/contracts/README.md)       |

HyperCore is reached through [hyper-evm-lib](https://github.com/hyperliquid-dev/hyper-evm-lib) (CoreWriter actions
and precompile reads), USDC through Circle's
[CoreDepositWallet](https://github.com/circlefin/hyperevm-circle-contracts/blob/master/src/CoreDepositWallet.sol).

Hyperliquid documentation the design follows:
[vaults](https://hyperliquid.gitbook.io/hyperliquid-docs/hypercore/vaults),
[transfers between HyperCore and HyperEVM](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/hypercore-less-than-greater-than-hyperevm-transfers),
[interaction timings](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interaction-timings),
[oracle](https://hyperliquid.gitbook.io/hyperliquid-docs/hypercore/oracle),
[margining](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/margining),
[API wallets](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/nonces-and-api-wallets).

## Repository

| Folder                                     | What is there                                                                                                                                                             |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`contracts/`](contracts)                  | Foundry project: contracts, unit, fuzz and invariant tests, the audit regression tests, the deploy script; `script/local/` is the devnet's simulated HyperCore (dev only) |
| [`web/`](web)                              | Next.js site: vault list, create flow, vault page, trading terminal, docs at `/docs`; builds as a server (demo) or as static files (GitHub Pages)                         |
| [`gitbook/`](gitbook)                      | public docs in Markdown, rendered at `/docs`; contract reference and test list are generated                                                                              |
| [`docs/`](docs)                            | engineering docs: parameters, deploy runbook, testnet checklist, security review, knowledge base                                                                          |
| [`deploy/`](deploy), [`scripts/`](scripts) | hosted demo (Docker, nginx) and the local devnet                                                                                                                          |

Contributors start with [CONTRIBUTING.md](CONTRIBUTING.md): issues, labels, pull requests. Coding agents also read
[AGENTS.md](AGENTS.md) and [ARCHITECTURE.md](ARCHITECTURE.md).

## Run it

```sh
git clone --recurse-submodules https://github.com/OpenVaultsX/app.git && cd app

# contracts
cd contracts
forge test                         # offline, no RPC needed
FOUNDRY_PROFILE=ci forge test      # 1024 fuzz runs

# web against testnet
cd ../web
npm install
cp .env.example .env.local         # NEXT_PUBLIC_NETWORK=testnet
npm run contracts:sync             # ABIs and deployed addresses from ../contracts
npm run dev
```

Local demo, no testnet needed:

```sh
cp deploy/.env.example deploy/.env # devnet settings: port, markets, platform fees; every value required
./scripts/devnet.sh                # anvil + simulated HyperCore + platform contracts, prices follow mainnet
DEMO=1 ./scripts/devnet.sh         # the same, plus three vaults with a month of trading history
cd web && npm run dev:local        # http://localhost:3000
./scripts/devnet-smoke.sh          # optional: create, deposit, trade with the API key, withdraw
```

In the wallet add network `http://127.0.0.1:8545` (chain id 31337) and import anvil test account #0
(`0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80`, a public test key). "Get 10k test USDC" in the
header mints more. The simulated HyperCore fills orders at the mark price, rests limit orders until the price reaches
them and liquidates accounts below maintenance margin. Market data in the terminal is live from Hyperliquid.

The static site: `cd web && npm run build:pages` writes `web/out/`, which the
[Pages workflow](.github/workflows/pages.yml) publishes on every push to `main`. The chain it talks to comes from the
repository's Actions variables `PAGES_NETWORK` and `PAGES_RPC_URL`, not from the code.

## Status

- **Audit.** Not audited by an outside firm. A security review by a team member (0xKube, December 2026,
  [issues](https://github.com/OpenVaultsX/app/issues?q=is%3Aissue)) and its fixes are in
  [docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md).
- **Testing.** Contracts are tested against a simulator, and every function the platform offers ran on Hyperliquid
  mainnet in a rehearsal on 23-24 December 2026 ([docs/MAINNET_RUN.md](docs/MAINNET_RUN.md)).
- **Mainnet.** Deployed on 24 December 2026 (above). Not audited by an outside firm yet.

## Contracts on their own

`scripts/export-contracts.sh [dir]` copies the production contracts, tests, deploy script, dependencies and contract
docs into a standalone Foundry project (default `../hypervaults-contracts`). `forge test` runs there as is.

## Docs

`gitbook/` is the public documentation, shown on the site at `/docs` and readable here on GitHub. Pages under
`gitbook/reference/contracts/` and `gitbook/security/tests.md` are generated from the contracts' ABI, NatSpec and
tests by `cd web && npm run contracts:sync`. To change them, edit the NatSpec, not those files.

## License

[Business Source License 1.1](LICENSE).

- **Allowed:** using, changing and deploying OpenVaults for yourself and people you know.
- **Not allowed:** running it as a service for others, or charging its users platform fees.
- **Interfaces:** those in `contracts/src/interfaces/` are MIT now, so other contracts can import them.
- **Change date:** on 2030-12-15 the code becomes MIT.

Security reports: [SECURITY.md](SECURITY.md).
