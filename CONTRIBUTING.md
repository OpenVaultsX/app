# Contributing

Bug reports, fixes, docs and reviews are welcome. This page covers how to report a problem, how labels are used and
what a pull request needs.

## Before you start

- **Security problems go privately**, through
  [Security → Report a vulnerability](https://github.com/OpenVaultsX/app/security/advisories/new). Anything that can
  lose or lock money counts. See [SECURITY.md](SECURITY.md).
- **Hyperliquid behaviour needs a source.** If a change relies on how HyperCore behaves, cite Hyperliquid's docs, a
  live read or a mainnet run, and add it to [docs/knowledge](docs/knowledge/README.md). Recollection is not a source.

## Reporting an issue

Open an issue from a template: **Bug** or **Feature or change**. Blank issues are off so every report has steps and
an expected result.

A good bug report has:

- where it happened: the site, the contracts or the docs;
- the steps, with a vault address and transaction hashes when there are any;
- what you expected and what happened instead;
- for the contracts, a failing Foundry test if you can write one. It settles most discussions.

## Labels

Every issue gets one **type** and at least one **area**. Maintainers add **severity** and **status** while triaging.
The full list with colours is in [.github/labels.yml](.github/labels.yml).

### Type: one per issue

| Label           | Use it for                                                                                |
| --------------- | ----------------------------------------------------------------------------------------- |
| `bug`           | Something works differently from the docs or the expected result                          |
| `enhancement`   | A new feature, or a change to how something works                                         |
| `documentation` | Docs, README, NatSpec or comments only, no behaviour change                               |
| `question`      | A question about how something works; no change requested yet                             |
| `security`      | A security finding that is already public, such as an audit report. New ones go privately |

### Area: one or more

| Label               | Covers                                                                      |
| ------------------- | --------------------------------------------------------------------------- |
| `area: contracts`   | `contracts/src`, its tests and the deploy script                            |
| `area: web`         | The site in `web/`                                                          |
| `area: hyperliquid` | Depends on how Hyperliquid itself behaves; needs a source or a testnet read |

### Severity: for security findings and bugs that can lose or lock money

| Label                | Meaning                                                                           |
| -------------------- | --------------------------------------------------------------------------------- |
| `severity: critical` | Depositors can lose money without any action on their side                        |
| `severity: high`     | Loss or lock of money under conditions an attacker or the leader can create       |
| `severity: medium`   | Loss or lock under unlikely conditions, or a broken guarantee without direct loss |
| `severity: low`      | Wrong figures, gas waste or hardening; no money at risk                           |

### Status

| Label              | Meaning                                                                                             |
| ------------------ | --------------------------------------------------------------------------------------------------- |
| `needs repro`      | Cannot be reproduced yet; add steps, a vault address or a Foundry test                              |
| `needs testnet`    | Can only be settled by a read or a transaction on Hyperliquid ([mainnet runs](docs/MAINNET_RUN.md)) |
| `Partially solved` | Some items are fixed; the issue lists what is left                                                  |
| `accepted risk`    | Understood and kept on purpose; the reason is in [the review](docs/SECURITY_REVIEW.md) or the issue |
| `blocked`          | Waits for something outside this repository                                                         |

### Triage

| Label              | Meaning                                                         |
| ------------------ | --------------------------------------------------------------- |
| `good first issue` | Small and self-contained, a good way to start                   |
| `help wanted`      | Open for anyone to pick up; comment before you start            |
| `duplicate`        | Already reported; the issue links the original                  |
| `invalid`          | Not a problem in this project                                   |
| `wontfix`          | Will not be changed; the issue says why                         |
| `accessibility`    | A barrier for people using assistive technology or the keyboard |

An issue closes when the fix is merged to `main`. An issue with several findings (an audit report, for example) stays
open with `Partially solved` until the last item is fixed or recorded as `accepted risk`.

## Pull requests

1. Fork, branch from `main`, keep to one concern per pull request.
2. Read [ARCHITECTURE.md](ARCHITECTURE.md), the [engineering rules](#engineering-rules) below and the code style of
   the package you touch: [contracts](contracts/docs/CODESTYLE.md), [web](web/docs/CODESTYLE.md).
3. Commit messages follow [Conventional Commits](https://www.conventionalcommits.org): `fix(contracts): …`,
   `feat(web): …`, `docs: …`.
4. Run the checks the pull request template lists. CI runs the same ones.
5. Link the issue in the description (`Fixes #12`).

## Engineering rules

These hold for both packages; `contracts/docs/CODESTYLE.md` and `web/docs/CODESTYLE.md` add the language rules. The
review checks them.

**One home per capability.**

- Every CoreWriter action and precompile read goes through `hyper-evm-lib` (`CoreWriterLib`, `PrecompileLib`). Never
  hand-encode CoreWriter bytes.
- ABIs and addresses reach the site only through `npm run contracts:sync` (`web/scripts/sync-contracts.mjs`), never
  copied by hand. The contract reference in `gitbook/reference/` and `gitbook/security/tests.md` are generated the
  same way: change the NatSpec or the test, not those files.
- Site copy lives only in `web/i18n/messages.json`, in English. Plain and specific; `npm run design:check` must pass.

**Match the nearest existing code.** The site uses one pattern everywhere (App Router, next-intl, SCSS modules, zod
and react-hook-form, primitives in `ui/`); the contracts follow OpenZeppelin idioms. When in doubt, copy the shape of
the nearest existing function.

**Money first.**

- Units are written down at every boundary: USDC has 6 decimals on HyperEVM and 8 on Core spot, perp USD 6; the share
  price scale is `PRICE_SCALE = 1e30`; CoreWriter prices and sizes are 1e8 × the human value.
- Rounding always favours the vault. An unreadable balance reverts; it is never read as zero.
- Anything that sends USDC from HyperEVM to Core adds it to `pendingToCore` for that block, so the NAV counts it while
  it is on neither side.

**Config and secrets.**

- Contract settings are constructor or initializer arguments; a vault's rules cannot change after creation.
- Site settings come from `NEXT_PUBLIC_*` variables, read in `lib/config/` only.
- Deploy keys live in a Foundry keystore (`--account`). No private key in source, env files or scripts; `.env` files
  are not committed.

**Errors.** Solidity uses custom errors with the values needed to act on them (`NotReady(readyAt)`), no `require`
strings. The site shows the error the user can act on (`BaseError.shortMessage`) and never swallows a failed
transaction.

**Tests.** Every contract change ships a test on the offline simulator; a fix for money at risk ships a regression test
that fails before the fix. Accounting changes extend the fuzzing in `test/Accounting.t.sol`. Site logic (precision,
schemas, i18n) is unit-tested with vitest.

**No backend.** The project has no servers, keepers or databases that hold keys or send transactions: only contracts
and the browser. The read-only indexer is optional; the site works without it. A change that needs a backend is a
design discussion first.

**Git.** Conventional commits (`feat(contracts):`, `fix(web):`, `docs:`), one concern per pull request, branched from
and merged to `main`. Deploys are manual and confirmed ([docs/DEPLOY.md](docs/DEPLOY.md)).

## Running it

See [Run it](README.md#run-it) in the README: the contract tests run offline, the site runs against mainnet.

## License

By contributing you agree that your contribution is licensed under the repository's
[Business Source License 1.1](LICENSE), like the rest of the code.
