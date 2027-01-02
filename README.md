# OpenVaults

[![ci](https://img.shields.io/github/actions/workflow/status/OpenVaultsX/app/ci.yml?branch=main&label=ci&style=flat)](https://github.com/OpenVaultsX/app/actions/workflows/ci.yml)
[![pages](https://img.shields.io/github/actions/workflow/status/OpenVaultsX/app/pages.yml?branch=main&label=pages&style=flat)](https://github.com/OpenVaultsX/app/actions/workflows/pages.yml)
[![license](https://img.shields.io/badge/license-busl--1.1-blue?style=flat)](LICENSE)
[![factory](https://img.shields.io/endpoint?url=https%3A%2F%2Findexer.openvaults.io%2Fv1%2Fstatus%2Ffactory&cacheSeconds=300&style=flat)](https://openvaults.io)

![openvaults.io: vaults on Hyperliquid held by HyperEVM contracts, with the live vault list](docs/images/landing.jpg)

OpenVaults runs trading vaults on [Hyperliquid](https://hyperliquid.xyz). A vault is a contract on HyperEVM with its
own HyperCore account: a leader trades it, depositors hold shares, and the contract keeps the accounting. Use it at
[openvaults.io](https://openvaults.io); the docs are at [openvaults.io/en/docs](https://openvaults.io/en/docs) and in
[gitbook/](gitbook/README.md).

## For depositors

![A vault page: its PnL, terms and risk, and the deposit form](docs/images/vault-page.jpg)

- **Deposit.** USDC on HyperEVM, priced at once at the live share price. The first deposit in a vault asks for a free
  permit signature, then the transaction. The platform takes 0.01% of a deposit; the leader's entry fee, 0 to 1%,
  stays in the vault for those already in.
- **Lock-up.** Set by the leader, from none to 7 days, counted from your latest deposit. Shares cannot be transferred.
- **Withdraw.** Your shares join a queue and are paid at the share price of the moment they are paid. If the vault
  has the USDC, you are paid in the same transaction. If it must close positions first, it sends a closing round and
  pays you in one or more parts, each at the price when it is paid. The smallest withdrawal is 10 USDC unless you take
  everything.
- **Fees on the way out.** The leader's performance fee applies only to your own gain above the average price you
  paid per share, nothing on a loss. The close fee, 0 to 1%, is charged on your part of the open positions. When a
  closing round was needed, a round fee (Hyperliquid's taker fee, 0.05%) stays in the vault for the holders who stay.
- **Stop.** Anyone can stop a vault whose withdrawal has waited a day unpaid, or whose share price stays past the
  leader's drawdown limit for 10 minutes. The stop closes every position and pays every share the same amount, the
  leader's too.
- **Public or API vault.** In a public vault the contract checks every order. An API vault trades through a key the
  contract cannot see: deposit there only if you trust the leader.

[Deposit and withdraw](gitbook/using/deposit-and-withdraw.md) · [Fees](gitbook/how-it-works/fees.md) ·
[Emergency stop](gitbook/how-it-works/emergency-stop.md) · [Risks](gitbook/security/risks.md)

## For leaders

![The trading terminal a leader trades the vault from: chart, order book and the vault's positions](docs/images/terminal.jpg)

- **Cost.** 0.0015 HYPE creation fee plus 0.05 HYPE for the vault's HyperCore gas, and a seed of at least 100 USDC
  that stays yours as shares. HyperCore keeps 1 USDC of the seed to open the account.
- **Fees you set.** Performance fee up to 50%; the platform's 5% share is taken out of it, not added on top. Entry fee
  and close fee, each 0 to 1%. A minimum share you must keep, up to 90%.
- **Fixed for good.** Fees, lock-up, drawdown limit and, in a public vault, the market list and limits cannot be
  changed after creation, by you or by the platform.
- **Public vault.** Perps, the spot pairs the platform allows and HIP-3 perps of allowed dexes. It is created as a
  draft: you add markets, then press Start, and the list is fixed from then on. Drafts take no deposits and are not
  listed in Discover. It holds at most 30 markets and spot tokens at once, of them at most 8 spot tokens. You choose
  an exposure cap from 1x to 50x the vault's value and the largest order, 10% to 100% of it. Orders go through the
  contract and take a few seconds; market orders pay the platform 0.01% of notional, from your own shares.
- **API vault.** You trade on Hyperliquid directly with a key generated in your browser, any market, no delay. Orders
  from the OpenVaults terminal carry a builder fee of at most 0.05%.
- **Hyperliquid referral.** Each vault's account uses the code OPENVAULTS: 4% off its trading fees for its first $25M
  of volume.

[Create a vault](gitbook/leaders/create-a-vault.md) · [Public vault or API vault](gitbook/leaders/trading-modes.md) ·
[Showcase](gitbook/leaders/showcase.md)

## For referrers


- **Register a code** on the `ReferralRouter`: 3 to 32 characters (letters, digits, dashes), one per address, kept
  for good. Share it as a link with `?ref=CODE`.
- **What you earn.** 25% of the platform fees paid by the people who used your code. From a depositor: their part of
  the platform entry fee and of the platform's performance-fee share. From a leader: the creation fee and the trading
  fee. It comes out of the platform's part; they pay the same with or without a code.
- **Terms.** A binding lasts 365 days; a referred depositor pays no platform entry fee for the first 30 days. The
  Referrals page of the site shows the live values, which the contracts hold
  (`ReferralRouter.referralDuration`, `ReferralRouter.refereeDiscount`).

## How a vault works

![Contracts and money flows](docs/images/contracts-diagram.jpg)

A vault is a contract with a HyperCore account at the same address
([HyperEVM and HyperCore](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore)).
Depositors hold non-transferable shares. Deposits mint at the live share price in the same transaction. A withdrawal
locks shares in a FIFO queue; any deposit, withdrawal or anyone's `processWithdrawal` pays the head of the queue at
the price of that call, and sends reduce-only closing rounds when HyperEVM is short of USDC. The leader trades the
account but has no function that moves its money; USDC leaves HyperCore only through the contract, pro rata to shares.

The four modules are deployed once, shared by every vault and run on the calling vault's storage; the split keeps each
contract under the 24 KB limit. Libraries `CoreValuation`, `CoreOrders`, `CoreRecovery` and `VaultMath`
([src](contracts/src/libraries)) value the account, send closes and recover stray funds. HyperCore is reached through
[hyper-evm-lib](https://github.com/hyperliquid-dev/hyper-evm-lib) (CoreWriter actions, precompile reads), USDC through
Circle's [CoreDepositWallet](https://github.com/circlefin/hyperevm-circle-contracts/blob/master/src/CoreDepositWallet.sol).
Full picture: [ARCHITECTURE.md](ARCHITECTURE.md), [money flows](gitbook/how-it-works/architecture.md),
[contract reference](gitbook/reference/contracts/README.md).

### Trust model

|                     | Public vault (`TradingMode.Strict`)                                                                                          | API vault (`TradingMode.Agent`)                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Who checks an order | the contract, in `placeOrder`, before CoreWriter sends it                                                                    | Hyperliquid only; the contract does not see the orders                                                       |
| Checks              | listed market, price band around the oracle, order size cap, exposure cap 1x to 50x, at most 30 markets held (8 spot tokens) | none                                                                                                         |
| Markets             | listed while the vault is a draft, fixed for good by `start()`                                                               | any                                                                                                          |
| Key                 | a browser key that can only call `placeOrder`, `cancelOrder` and `moveUsdc`, for up to 180 days                              | a Hyperliquid API key; it can move money within the account (sub-accounts, Earn, other vaults), not withdraw |
| For                 | depositors who do not want to trust the leader                                                                               | depositors who trust the leader                                                                              |

In both modes anyone can call `triggerEmergency` when the head of the withdrawal queue has waited a day unpaid, or when
the share price stays past the leader's drawdown limit for 10 minutes. The stop replaces the trading key, closes every
position and pays every share the same amount through `distribute`. A vault's own fees, markets and limits cannot be
changed after creation; six operational parameters are read live from the factory, within bounds written in its code
([docs/PARAMETERS.md](docs/PARAMETERS.md)).

## Contracts on HyperEVM mainnet

Chain 999, deployed on 2 January 2027 from `main` (block 55539857). Every source is verified on
[Sourcify](https://sourcify.dev): each address below opens its verified code. The same addresses are in
[`contracts/deployments/999.json`](contracts/deployments/999.json).

| Contract                      | Address                                                                                                                  | Role                                             |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| VaultFactory                  | [`0xcCf7Cd82b8A47ed9ECB70Ad44B282B1985D8d502`](https://repo.sourcify.dev/999/0xcCf7Cd82b8A47ed9ECB70Ad44B282B1985D8d502) | creates vaults; platform settings for new vaults |
| OpenVault (implementation)    | [`0xD3FbE60AabC43A874b5d3Fc8fE1b63C395c27AFC`](https://repo.sourcify.dev/999/0xD3FbE60AabC43A874b5d3Fc8fE1b63C395c27AFC) | the code every vault runs                        |
| OpenVaultQueue                | [`0xcaC3a1802bE8d469a26164322b24BA26418EA748`](https://repo.sourcify.dev/999/0xcaC3a1802bE8d469a26164322b24BA26418EA748) | withdrawal queue, closing rounds                 |
| OpenVaultHolders              | [`0x22a1b2c2B3758A9a4068C894e85cFD4e98134d36`](https://repo.sourcify.dev/999/0x22a1b2c2B3758A9a4068C894e85cFD4e98134d36) | deposits, distribution after a stop              |
| OpenVaultOps                  | [`0x437B190F3a900695b64F3D2B90e6F5158b0B5cFc`](https://repo.sourcify.dev/999/0x437B190F3a900695b64F3D2B90e6F5158b0B5cFc) | leader, orders, trading key                      |
| OpenVaultStop                 | [`0x474a945C307E9B27Fcf5B67fC7AF072c842b15A0`](https://repo.sourcify.dev/999/0x474a945C307E9B27Fcf5B67fC7AF072c842b15A0) | stop, closes after it, recovery                  |
| FeeRouter                     | [`0x538e520f4f4c73309c2940c097f98335736dc607`](https://repo.sourcify.dev/999/0x538e520f4f4c73309c2940c097f98335736dc607) | platform treasury                                |
| ReferralRouter                | [`0xee17b3C005d02c1D0257BE80794BCed68f93e163`](https://repo.sourcify.dev/999/0xee17b3C005d02c1D0257BE80794BCed68f93e163) | referral codes and bindings                      |
| VaultProfileRegistry          | [`0xc52A9273ADb81051019d9416647D665bf284c0b1`](https://repo.sourcify.dev/999/0xc52A9273ADb81051019d9416647D665bf284c0b1) | leaders' public profiles                         |
| VaultAccountFactory           | [`0x0a95e14C8Ef7B5b22d88F94499Bea6C51F5E6284`](https://repo.sourcify.dev/999/0x0a95e14C8Ef7B5b22d88F94499Bea6C51F5E6284) | deposits into Hyperliquid's own vaults           |
| VaultAccount (implementation) | [`0xFa6E470d470AB1eb64Ed136988E1d57CF725B99B`](https://repo.sourcify.dev/999/0xFa6E470d470AB1eb64Ed136988E1d57CF725B99B) | a depositor's own HyperCore account              |
| CoreOrders (library)          | [`0x953D631B1B237c471dcBc974aE51A8AA342793e9`](https://repo.sourcify.dev/999/0x953D631B1B237c471dcBc974aE51A8AA342793e9) | closes                                           |
| CoreValuation (library)       | [`0xA75E1B2f4dff98a6ec81353B86BE9eC266f10e3A`](https://repo.sourcify.dev/999/0xA75E1B2f4dff98a6ec81353B86BE9eC266f10e3A) | NAV                                              |
| CoreRecovery (library)        | [`0x25efD2C0a799F4cEdfc4c38778f7D4876A99E1bd`](https://repo.sourcify.dev/999/0x25efD2C0a799F4cEdfc4c38778f7D4876A99E1bd) | recovery                                         |
| VaultMath (library)           | [`0xa650Bf4998176609a815689dcf31d0B6d1Ab903E`](https://repo.sourcify.dev/999/0xa650Bf4998176609a815689dcf31d0B6d1Ab903E) | the vault's formulas                             |

Each vault is an EIP-1167 clone of the `OpenVault` implementation, and its Hyperliquid account has the same address as
the contract. A vault is genuine when `VaultFactory.isVault(vault)` returns true. How the contracts fit together:
[ARCHITECTURE.md](ARCHITECTURE.md) and [the contract reference](gitbook/reference/contracts/README.md). Every
parameter and its bounds: [docs/PARAMETERS.md](docs/PARAMETERS.md).

The site reads the chain and Hyperliquid directly, plus a read-only indexer for history and rankings. The indexer holds
no keys and sends no transactions; the site works without it.

## Security

The contracts have not been audited by a security firm. They are reviewed by contributors, by a team member
(Audit #1) and with frontier AI models; findings are tracked as
[GitHub issues](https://github.com/OpenVaultsX/app/issues) and every fix comes with a regression test. They are
tested against a HyperCore simulator, and the Hyperliquid behaviour they rely on was confirmed by the mainnet runs of
23–24 December 2026 and 31 December 2026 ([docs/MAINNET_RUN.md](docs/MAINNET_RUN.md)). The audit workflow checks
that what is deployed is the reviewed code: [contracts/audit/](contracts/audit/README.md).

Reviews and the current model: [docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md). Open risks:
[docs/knowledge/open-risks.md](docs/knowledge/open-risks.md). To report a vulnerability: [SECURITY.md](SECURITY.md).

## Tests and commands

```sh
git clone --recurse-submodules https://github.com/OpenVaultsX/app.git && cd app

cd contracts
forge test                         # unit, fuzz and invariant tests, offline, no RPC needed
FOUNDRY_PROFILE=ci forge test      # 1024 fuzz runs
FOUNDRY_PROFILE=deep forge test    # long campaign: 50,000 fuzz runs, 5,000 invariant runs

cd ../web
npm install
cp .env.example .env.local         # NEXT_PUBLIC_NETWORK=mainnet
npm run contracts:sync             # ABIs, addresses, generated contract docs from ../contracts
npm run dev                        # http://localhost:3000
npm run build:pages                # static site in web/out/, published by the Pages workflow
```

The list of tests and invariants: [gitbook/security/tests.md](gitbook/security/tests.md). Pages under
`gitbook/reference/contracts/` and `gitbook/security/tests.md` are generated from the ABI, NatSpec and tests by
`npm run contracts:sync`; edit the NatSpec, not those files. The [Pages workflow](.github/workflows/pages.yml)
publishes to [gh.openvaults.io](https://gh.openvaults.io) on every push to `main`.

| Folder                    | What is there                                                                                    |
| ------------------------- | ------------------------------------------------------------------------------------------------ |
| [`contracts/`](contracts) | Foundry project: sources, unit, fuzz and invariant tests, audit regression tests, deploy scripts |
| [`web/`](web)             | Next.js site; builds as a server or as static files                                              |
| [`gitbook/`](gitbook)     | user docs in Markdown, shown at `/docs`                                                          |
| [`docs/`](docs)           | engineering docs: parameters, deploy runbook, mainnet run, security review, knowledge base       |

Contributors start with [CONTRIBUTING.md](CONTRIBUTING.md); coding agents also read [AGENTS.md](AGENTS.md).

## License

[Business Source License 1.1](LICENSE): source-available, not open source in the OSI sense, until the change date.

- Allowed: using, changing and deploying OpenVaults for yourself and people you know.
- Not allowed: running it as a service for others, or charging its users platform fees.
- The interfaces in `contracts/src/interfaces/` are MIT now, so other contracts can import them.
- On 2030-12-15 the code becomes MIT.
