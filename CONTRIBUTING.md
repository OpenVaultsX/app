# Contributing

Bug reports, fixes, docs and reviews are welcome. This page covers how to report a problem, how labels are used and
what a pull request needs.

## Before you start

- **Security problems go privately**, through
  [Security → Report a vulnerability](https://github.com/OpenVaultsX/app/security/advisories/new). Anything that can
  lose or lock money counts. See [SECURITY.md](SECURITY.md).
- **Trying the demo?** Read the [demo checklist](docs/DEMO_CHECKLIST.md) first: it says what the demo simulates and
  what it does not, so a missing feature is not reported as a bug.
- **Hyperliquid behaviour needs a source.** If a change relies on how HyperCore behaves, cite Hyperliquid's docs or a
  testnet read, and add it to [docs/knowledge](docs/knowledge/README.md). Recollection is not a source.

## Reporting an issue

Open an issue from a template: **Bug** or **Feature or change**. Blank issues are off so every report has steps and
an expected result.

A good bug report has:

- where it happened: the demo site, the contracts, a local devnet or the docs;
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

| Label               | Covers                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------- |
| `area: contracts`   | `contracts/src`, its tests and the deploy script                                            |
| `area: web`         | The site in `web/`                                                                          |
| `area: devnet`      | The demo chain and the simulated HyperCore: `scripts/`, `contracts/script/local`, `deploy/` |
| `area: hyperliquid` | Depends on how Hyperliquid itself behaves; needs a source or a testnet read                 |

A bug that shows on the demo but comes from the simulator, not from the contracts, is `area: devnet`. It does not
exist on Hyperliquid.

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
| `needs testnet`    | Can only be settled on Hyperliquid testnet ([testnet checklist](docs/TESTNET_CHECKLIST.md))         |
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
2. Read [AGENTS.md](AGENTS.md), [ARCHITECTURE.md](ARCHITECTURE.md) and the code style of the package you touch:
   [contracts](contracts/docs/CODESTYLE.md), [web](web/docs/CODESTYLE.md).
3. Commit messages follow [Conventional Commits](https://www.conventionalcommits.org): `fix(contracts): …`,
   `feat(web): …`, `docs: …`.
4. Run the checks the pull request template lists. CI runs the same ones.
5. Link the issue in the description (`Fixes #12`).

### Rules the review checks

- **Contracts.** Every CoreWriter action and precompile read goes through `hyper-evm-lib`. Custom errors, no
  `require` strings. A fix for money at risk comes with a regression test that fails before the fix.
- **Generated files.** ABIs, the contract reference in `gitbook/reference/` and `gitbook/security/tests.md` come from
  `npm run contracts:sync`. Change the NatSpec or the test, not those files.
- **Site copy.** English only, in `web/i18n/messages.json`. Plain and specific; `npm run design:check` must pass.
- **No backend.** The project has no servers, keepers or databases: only contracts and the browser. A change that needs
  one is a design discussion first.
- **No secrets.** Keys and personal deploy settings stay in `.env` files, which are not committed.

## Running it

See [Run it](README.md#run-it) in the README: contract tests run offline, and `DEMO=1 ./scripts/devnet.sh` starts a
local chain with three vaults and a month of history.

## License

By contributing you agree that your contribution is licensed under the repository's
[Business Source License 1.1](LICENSE), like the rest of the code.
