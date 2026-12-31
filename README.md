# OpenVaults

[![CI](https://github.com/OpenVaultsX/app/actions/workflows/ci.yml/badge.svg)](https://github.com/OpenVaultsX/app/actions/workflows/ci.yml)
[![Pages](https://github.com/OpenVaultsX/app/actions/workflows/pages.yml/badge.svg)](https://github.com/OpenVaultsX/app/actions/workflows/pages.yml)
[![License: BUSL-1.1](https://img.shields.io/badge/license-BUSL--1.1-blue)](LICENSE)
[![Factory](https://img.shields.io/endpoint?url=https%3A%2F%2Findexer.openvaults.io%2Fv1%2Fstatus%2Ffactory&cacheSeconds=300)](https://openvaults.io)

Trading vaults on [Hyperliquid](https://hyperliquid.xyz), held by HyperEVM contracts as
[Hyperliquid's vault docs](https://hyperliquid.gitbook.io/hyperliquid-docs/hypercore/vaults) describe: spot and perps,
accounting on-chain. Anyone can open a vault, with no 10,000 USDC fee.

**Site:** [openvaults.io](https://openvaults.io) · **Built by GitHub from this repository:**
[gh.openvaults.io](https://gh.openvaults.io) · **Docs:** [on the site](https://openvaults.io/en/docs) or
[in this repo](gitbook/README.md) · **Security:**
[review and fixes](docs/SECURITY_REVIEW.md), [reporting](SECURITY.md)

The screenshots are from the local demo chain (`DEMO=1 ./scripts/devnet.sh`): a local HyperEVM with a simulated
HyperCore, three demo vaults with a month of history, test money only.

![Vault list: OpenVaults vaults next to Hyperliquid's own, with 30-day return, value locked and the leader's stake](docs/images/vaults.jpg)

| A vault                                                                                         | The leader's terminal                                                                                               |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| ![Vault page: value, PnL, exposure, margin and fees read from the chain](docs/images/vault.jpg) | ![Trading terminal: Hyperliquid's chart and order book, the vault's positions and margin](docs/images/terminal.jpg) |

| The leader's showcase                                                                                                                                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ![Showcase: the leader's own text, stored in a contract, next to figures the site reads from the chain and the leader cannot edit](docs/images/showcase.jpg)                                 |
| A full-screen page a leader can share. The text is theirs, kept on-chain in `VaultProfileRegistry`; the figures are read from the vault and Hyperliquid. [More](gitbook/leaders/showcase.md) |

| Creating a vault                                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ![Create flow: name, mode, markets and risk, fees and terms, seed; a live preview of the card and the terms depositors will see](docs/images/create.jpg) |

## How a vault works

- A vault is a contract with its own HyperCore account at the same address
  ([HyperEVM and HyperCore](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore)).
- Depositors get shares. Deposits are priced at once at the live share price, as on Hyperliquid's own vaults; a
  withdrawal joins a queue and is paid, in parts if need be, at the price of the moment it is paid. Shares cannot be
  transferred.
- The leader trades the account but cannot withdraw it. Money leaves HyperCore only through the contract, pro rata to
  shares.
- Two modes:
  - **Public vault.** Every order goes through the contract and is checked on-chain: listed markets only, a price band
    around the oracle, a size cap per order and an exposure cap the leader sets (1x to 50x the vault's value). A
    public vault is created as a draft: its leader lists markets, then starts it, and the list is fixed from then on.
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
| Security reviews and their fixes                       | [docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md) · [issues](https://github.com/OpenVaultsX/app/issues?q=is%3Aissue) · [regression tests](contracts/test/audit) |
| Hyperliquid behaviour the code relies on, with sources | [Knowledge base](docs/knowledge/README.md) · [Hyperliquid facts](docs/knowledge/hyperliquid-facts.md)                                                            |
| Trying the demo: what is simulated, what to check      | [Demo checklist](docs/DEMO_CHECKLIST.md)                                                                                                                         |
| What must be checked on testnet before mainnet         | [Testnet checklist](docs/TESTNET_CHECKLIST.md)                                                                                                                   |
| Deploying contracts and the site                       | [Deploy runbook](docs/DEPLOY.md) · [`deploy/`](deploy)                                                                                                           |
| Contract reference (functions, events, errors)         | [Contracts](gitbook/reference/contracts/README.md) · [Addresses](gitbook/reference/addresses.md)                                                                 |

## Deployed on HyperEVM mainnet

Chain 999, deployed on 31 December 2026 from `main` (block 55384611). Every contract's source is verified on
[Sourcify](https://sourcify.dev): each address below opens its verified code. The same addresses are in
[`contracts/deployments/999.json`](contracts/deployments/999.json).

| Contract                      | Address                                                                                                                  | Role                                             |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| VaultFactory                  | [`0x42504c975C205Ce1846a9f86F684e1C6A7dbAdaD`](https://repo.sourcify.dev/999/0x42504c975C205Ce1846a9f86F684e1C6A7dbAdaD) | creates vaults; platform settings for new vaults |
| OpenVault (implementation)    | [`0x45eDE8b33b635Bf12862AcCBF0fcb1d08AF54554`](https://repo.sourcify.dev/999/0x45eDE8b33b635Bf12862AcCBF0fcb1d08AF54554) | the code every vault runs                        |
| OpenVaultQueue                | [`0x977C98B04De6daB98ae005ebe2790E0603aBe777`](https://repo.sourcify.dev/999/0x977C98B04De6daB98ae005ebe2790E0603aBe777) | deposits and withdrawals                         |
| OpenVaultHolders              | [`0x024b4B21dDC4BDC987F934F2f6499b8855ba56bf`](https://repo.sourcify.dev/999/0x024b4B21dDC4BDC987F934F2f6499b8855ba56bf) | holders, fees, referral shares                   |
| OpenVaultOps                  | [`0x4FdD97A31c6b8a3c78ff59a5C18D98BdB9dFa92F`](https://repo.sourcify.dev/999/0x4FdD97A31c6b8a3c78ff59a5C18D98BdB9dFa92F) | leader, orders, trading key                      |
| OpenVaultStop                 | [`0x38d1631B30cB202b8432866D7d376b587c4dbEB7`](https://repo.sourcify.dev/999/0x38d1631B30cB202b8432866D7d376b587c4dbEB7) | stop, distribution, recovery                     |
| FeeRouter                     | [`0x538e520f4f4c73309c2940c097f98335736dc607`](https://repo.sourcify.dev/999/0x538e520f4f4c73309c2940c097f98335736dc607) | platform treasury                                |
| ReferralRouter                | [`0xee17b3C005d02c1D0257BE80794BCed68f93e163`](https://repo.sourcify.dev/999/0xee17b3C005d02c1D0257BE80794BCed68f93e163) | referral codes and bindings                      |
| VaultProfileRegistry          | [`0xc52A9273ADb81051019d9416647D665bf284c0b1`](https://repo.sourcify.dev/999/0xc52A9273ADb81051019d9416647D665bf284c0b1) | leaders' public profiles                         |
| VaultAccountFactory           | [`0x0a95e14C8Ef7B5b22d88F94499Bea6C51F5E6284`](https://repo.sourcify.dev/999/0x0a95e14C8Ef7B5b22d88F94499Bea6C51F5E6284) | deposits into Hyperliquid's own vaults           |
| VaultAccount (implementation) | [`0xFa6E470d470AB1eb64Ed136988E1d57CF725B99B`](https://repo.sourcify.dev/999/0xFa6E470d470AB1eb64Ed136988E1d57CF725B99B) | a depositor's own HyperCore account              |
| CoreOrders (library)          | [`0x6f9D30b0d518f3044cd299b5b9dE8C8905d5F528`](https://repo.sourcify.dev/999/0x6f9D30b0d518f3044cd299b5b9dE8C8905d5F528) | closes                                           |
| CoreValuation (library)       | [`0xFB83B0C31b7d14aB86cDDcAd18852b2Ed26BEB61`](https://repo.sourcify.dev/999/0xFB83B0C31b7d14aB86cDDcAd18852b2Ed26BEB61) | NAV                                              |
| CoreRecovery (library)        | [`0xB6A8D0C8e908A52E965a8b511100F01960C3056d`](https://repo.sourcify.dev/999/0xB6A8D0C8e908A52E965a8b511100F01960C3056d) | recovery                                         |
| VaultMath (library)           | [`0x8081Ae1aC3907A4d75aee726839184006a14b543`](https://repo.sourcify.dev/999/0x8081Ae1aC3907A4d75aee726839184006a14b543) | the vault's formulas                             |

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
| Builder fee, on top of Hyperliquid's fee (API orders)               | 0.05% max   |
| Hyperliquid referral code on vault accounts                         | OPENVAULTS  |

The referral code gives a vault's account 4% off its trading fees for its first $25M of volume and pays the code's
owner 10% of those fees, less the discount (Hyperliquid's referral programme). Most settings change only for vaults
created after the change; six operational limits are read live by every vault,
within bounds written in the factory. Nobody can change a vault's own fees, markets or limits once it exists.

The site at [openvaults.io](https://openvaults.io) reads the chain and Hyperliquid directly, and also a read-only
indexer for history, depositors and rankings. The indexer holds no keys, sends no transactions and cannot move funds;
the site works without it. The site is run by the project's contributors; there is no company behind it yet. Its
[Terms](https://openvaults.io/terms) say so and will name a legal entity when one takes over.

## Contracts

| Contract                                                                              | Source                                    | Reference                                             |
| ------------------------------------------------------------------------------------- | ----------------------------------------- | ----------------------------------------------------- |
| `OpenVault`: one vault, shares, views; forwards to the four modules below             | [src](contracts/src/OpenVault.sol)        | [docs](gitbook/reference/contracts/OpenVault.md)      |
| `OpenVaultQueue`: the withdrawal queue and its closing rounds                         | [src](contracts/src/OpenVaultQueue.sol)   |                                                       |
| `OpenVaultOps`: leader, orders, trading key                                           | [src](contracts/src/OpenVaultOps.sol)     |                                                       |
| `OpenVaultStop`: stop, closes after it, recovery                                      | [src](contracts/src/OpenVaultStop.sol)    |                                                       |
| `OpenVaultHolders`: deposits (referral codes), distribution after a stop              | [src](contracts/src/OpenVaultHolders.sol) |                                                       |
| `ReferralRouter`: referral codes, referrers, referrers' balances                      | [src](contracts/src/ReferralRouter.sol)   | [docs](gitbook/reference/contracts/ReferralRouter.md) |
| `VaultFactory`: creates vaults, platform settings for new vaults                      | [src](contracts/src/VaultFactory.sol)     | [docs](gitbook/reference/contracts/VaultFactory.md)   |
| `FeeRouter`: platform treasury                                                        | [src](contracts/src/FeeRouter.sol)        | [docs](gitbook/reference/contracts/FeeRouter.md)      |
| `VaultAccount(Factory)`: a depositor's own HyperCore account for Hyperliquid's vaults | [src](contracts/src/VaultAccount.sol)     | [docs](gitbook/reference/contracts/VaultAccount.md)   |
| `CoreValuation`, `CoreOrders`, `CoreRecovery`: NAV, closes, recovery                  | [src](contracts/src/libraries)            | [docs](gitbook/reference/contracts/README.md)         |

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
repository's Actions variables `PAGES_NETWORK` and `PAGES_RPC_URL`, not from the code; `PAGES_DOMAIN` (required for
mainnet) is the Pages site's own domain, so it does not share browser storage with other `<org>.github.io` sites. Both
sites show the commit they were built from next to the GitHub link.

## Status

- **Audit.** Not audited by an outside firm. A security review by a team member (0xKube, December 2026,
  [issues](https://github.com/OpenVaultsX/app/issues?q=is%3Aissue)), the reviews that followed and their fixes are in
  [docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md).
- **Testing.** Contracts are tested against a simulator, and every function the platform offers ran on Hyperliquid
  mainnet in a rehearsal on 23-24 December 2026 ([docs/MAINNET_RUN.md](docs/MAINNET_RUN.md)).
- **Mainnet.** Deployed on 31 December 2026 (above). Not audited by an outside firm yet.

## Contracts on their own

`scripts/export-contracts.sh [dir]` copies the production contracts, tests, deploy script, dependencies and contract
docs into a standalone Foundry project (default `../hypervaults-contracts`). `forge test` runs there as is.

## Docs

`gitbook/` is the public documentation, shown on the site at `/docs` and readable here on GitHub. Pages under
`gitbook/reference/contracts/` and `gitbook/security/tests.md` are generated from the contracts' ABI, NatSpec and
tests by `cd web && npm run contracts:sync`. To change them, edit the NatSpec, not those files.

## License

[Business Source License 1.1](LICENSE): the code is source-available, not open source in the OSI sense, until it
becomes MIT on the change date.

- **Allowed:** using, changing and deploying OpenVaults for yourself and people you know.
- **Not allowed:** running it as a service for others, or charging its users platform fees.
- **Interfaces:** those in `contracts/src/interfaces/` are MIT now, so other contracts can import them.
- **Change date:** on 2030-12-15 the code becomes MIT.

Security reports: [SECURITY.md](SECURITY.md).
