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

The screenshots were taken on a test chain before launch, with test money.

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

A vault is a contract on HyperEVM with its own HyperCore account at the same address. Depositors hold shares that
cannot be transferred; the leader trades the account but cannot withdraw it, and money leaves HyperCore only through
the contract, pro rata to shares. A public vault's orders are checked on-chain against the markets and limits it was
created with; an API vault trades through a key the contract registers and is meant only for people who trust the
leader. Anyone can stop a vault whose withdrawals wait a day unpaid or whose share price falls past the leader's
drawdown limit. The full picture, for users: [the docs' overview](gitbook/README.md); for engineers:
[ARCHITECTURE.md](ARCHITECTURE.md).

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
| Deploying a new factory, the run on mainnet after it   | [Deploy runbook](docs/DEPLOY.md) · [Mainnet run](docs/MAINNET_RUN.md)                                                                                            |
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

The platform settings at launch (fees, gas, builder, referral code) are in
[docs/PARAMETERS.md](docs/PARAMETERS.md#values-on-mainnet-at-launch-31-december-2026). Most settings change only for
vaults created after the change; six operational limits are read live by every vault, within bounds written in the
factory. Nobody can change a vault's own fees, markets or limits once it exists.

The site at [openvaults.io](https://openvaults.io) reads the chain and Hyperliquid directly, and also a read-only
indexer for history, depositors and rankings. The indexer holds no keys, sends no transactions and cannot move funds;
the site works without it. The site is run by the project's contributors; there is no company behind it yet. Its
[Terms](https://openvaults.io/terms) say so and will name a legal entity when one takes over.

## Contracts

The sources are in [`contracts/src`](contracts/src); the reference for every function, event and error is
[gitbook/reference/contracts](gitbook/reference/contracts/README.md). HyperCore is reached through
[hyper-evm-lib](https://github.com/hyperliquid-dev/hyper-evm-lib) (CoreWriter actions and precompile reads), USDC
through Circle's
[CoreDepositWallet](https://github.com/circlefin/hyperevm-circle-contracts/blob/master/src/CoreDepositWallet.sol).
The Hyperliquid behaviour the design relies on, with Hyperliquid's docs as sources, is in the
[knowledge base](docs/knowledge/hyperliquid-facts.md).

## Repository

| Folder                    | What is there                                                                                                               |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| [`contracts/`](contracts) | Foundry project: contracts, unit, fuzz and invariant tests, the audit regression tests, the deploy scripts                  |
| [`web/`](web)             | Next.js site: vault list, create flow, vault page, trading terminal, docs at `/docs`; builds as a server or as static files |
| [`gitbook/`](gitbook)     | public docs in Markdown, rendered at `/docs`; contract reference and test list are generated                                |
| [`docs/`](docs)           | engineering docs: parameters, deploy runbook, mainnet run, security review, knowledge base; `history/` is the record        |
| [`scripts/`](scripts)     | the mainnet test run                                                                                                        |

Contributors start with [CONTRIBUTING.md](CONTRIBUTING.md): issues, labels, pull requests, engineering rules. Coding
agents also read [AGENTS.md](AGENTS.md) and [ARCHITECTURE.md](ARCHITECTURE.md).

## Run it

```sh
git clone --recurse-submodules https://github.com/OpenVaultsX/app.git && cd app

# contracts
cd contracts
forge test                         # offline, no RPC needed
FOUNDRY_PROFILE=ci forge test      # 1024 fuzz runs

# the site, against mainnet
cd ../web
npm install
cp .env.example .env.local         # NEXT_PUBLIC_NETWORK=mainnet
npm run contracts:sync             # ABIs and deployed addresses from ../contracts
npm run dev
```

The static site: `cd web && npm run build:pages` writes `web/out/`, which the
[Pages workflow](.github/workflows/pages.yml) publishes on every push to `main`. The chain it talks to comes from the
repository's Actions variable `PAGES_NETWORK` (`testnet` or `mainnet`), not from the code; `PAGES_DOMAIN` (required for
mainnet) is the Pages site's own domain, so it does not share browser storage with other `<org>.github.io` sites. Both
sites show the commit they were built from next to the GitHub link.

`gitbook/` is the public documentation, shown on the site at `/docs` and readable here on GitHub. Pages under
`gitbook/reference/contracts/` and `gitbook/security/tests.md` are generated from the contracts' ABI, NatSpec and
tests by `cd web && npm run contracts:sync`. To change them, edit the NatSpec, not those files.

## Status

- **Mainnet.** Live on HyperEVM mainnet since 31 December 2026 (addresses above).
- **Audit.** Not audited by a security firm. A security review by a team member (0xKube, December 2026,
  [issues](https://github.com/OpenVaultsX/app/issues?q=is%3Aissue)), the reviews that followed, done by contributors
  and with AI models, and their fixes are in [docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md).
- **Testing.** The contracts are tested against a HyperCore simulator. The Hyperliquid behaviour they rely on was
  confirmed by the mainnet runs of 23–24 December 2026, where every function the platform offers ran, and of
  31 December 2026 on the current model, where all 22 steps passed ([docs/MAINNET_RUN.md](docs/MAINNET_RUN.md)).

## License

[Business Source License 1.1](LICENSE): the code is source-available, not open source in the OSI sense, until it
becomes MIT on the change date.

- **Allowed:** using, changing and deploying OpenVaults for yourself and people you know.
- **Not allowed:** running it as a service for others, or charging its users platform fees.
- **Interfaces:** those in `contracts/src/interfaces/` are MIT now, so other contracts can import them.
- **Change date:** on 2030-12-15 the code becomes MIT.

Security reports: [SECURITY.md](SECURITY.md).
