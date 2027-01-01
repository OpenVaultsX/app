# Verifying the OpenVaults contracts

This folder is the public security record of the contracts deployed on HyperEVM, written so that anyone can check
every claim in it with free tools, without trusting the people who run the project. It is produced by the GitHub
Actions workflows in this repository and comes back to the repository as pull requests, never as direct pushes.

"Audited" in this folder means an AI-reviewed fingerprint record: the sources of a fixed version, the checks that ran
on them and the AI reviews they passed. It is not a security firm's audit; no firm has audited the contracts
([SECURITY.md](../../SECURITY.md)).

The current record is `factory-v5`: the factory live since 1 January 2027 (block 55469606), deployed from commit
`7375be1`. **An AI review of its fingerprint (`0a8f6cf77071`) is pending**: no `ai-review-0a8f6cf77071.md` is in this
folder yet. Until it lands, the record holds the fingerprint, the bytecode match and the workflow's tests and static
analysis, and no AI review. Older records are kept as history (see [History](#history)).

| File                                                     | What                                                                                           |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| [factory-v5.json](factory-v5.json)                       | The record of the current deployment: audited version, addresses, results of the last check    |
| [factory-v5.md](factory-v5.md)                           | The same, readable; generated from the JSON                                                    |
| [factory-v3.json](factory-v3.json), [.md](factory-v3.md) | Superseded: the record of the factory of 30 December 2026 (block 55277990), kept as history    |
| [slither-triage.json](slither-triage.json)               | Verdict and reason for every High and Medium Slither finding, the lower severities by detector |
| [slither-triage.md](slither-triage.md)                   | The same, readable; generated from the JSON                                                    |
| `ai-review-<fingerprint>.md`                             | Adversarial reviews of the sources by Claude, one per reviewed version                         |
| [prompts/security-review.md](prompts/security-review.md) | The prompt those reviews run with                                                              |

The checks run from `.github/workflows/contracts-audit.yml` (tests, static analysis, bytecode match, the record)
and `.github/workflows/claude-security-review.yml` (the AI review). The scripts they call are in
`contracts/script/audit/` and run on any machine with git, Node 18+ and Foundry.

## 1. What exactly was audited: the fingerprint

The record names one version of the contracts, and nothing else, by a fingerprint. It is the SHA-256 of a short
listing of git tree hashes:

- `contracts/src`: the sources;
- `contracts/foundry.toml`: the compiler settings;
- the pinned commit of each library under `contracts/lib` (the submodules).

Commits to the web app, the docs, the tests or the scripts do not change it; one changed byte in a source, a library
pin or the compiler settings does. Compute it for any commit:

```sh
git clone https://github.com/OpenVaultsX/app && cd app
contracts/script/audit/fingerprint.sh 7375be19e8bafbcd21e0f7ca51da1cc86a23f92f          # the audited commit
contracts/script/audit/fingerprint.sh 7375be19e8bafbcd21e0f7ca51da1cc86a23f92f --list   # what it hashes
contracts/script/audit/fingerprint.sh main                                              # the repository now
```

The first must print the `audited.fingerprint` of `factory-v5.json`. If the third prints the same value, the
repository's contracts are the audited ones; if not, the record's status line says so and the deployed contracts
are still checked against the audited commit. To do it by hand: `git rev-parse <commit>:contracts/src`,
`git rev-parse <commit>:contracts/foundry.toml` and `git ls-tree <commit> contracts/lib/` give the listed hashes;
`--list` shows the exact text that is hashed.

## 2. The deployed code is the audited code: the bytecode match

The chain holds the compiled contracts. `contracts/script/audit/bytecode-match.mjs` compiles the sources with the
repository's own settings, fetches each deployed contract's code from a public RPC (`eth_getCode`) and compares the
two byte by byte. Build the audited commit, and take the addresses and the record from `main`: the deployment files
are committed after a deploy, so at the audited commit they still name the previous deployment.

```sh
git worktree add audited 7375be19e8bafbcd21e0f7ca51da1cc86a23f92f && git -C audited submodule update --init --recursive
node contracts/script/audit/bytecode-match.mjs --root audited/contracts --record contracts/audit/factory-v5.json \
  --deployments contracts/deployments/999.json --modules contracts/deployments/modules/999.json
# add --rpc <url> for any other HyperEVM mainnet RPC (default https://rpc.hyperliquid.xyz/evm)
```

While `fingerprint.sh main` prints the audited fingerprint, `main` is that version, and
`node contracts/script/audit/bytecode-match.mjs --record contracts/audit/factory-v5.json` on `main` does the same.

It prints one line per contract. `MATCH` is byte-for-byte equality, the compiler's metadata hash included (that hash
covers the source text and settings, so a match says the sources are the same too, not only the logic). Exactly
three things differ between a compiled artifact and deployed code, and the script substitutes those and names them
on each line:

1. **Linked libraries**: the compiler leaves a 20-byte placeholder where a library's address goes; the deployed
   library addresses (from `contracts/deployments/modules/999.json`) are written in before comparing. The libraries
   themselves are compared too.
2. **Immutables**: values a constructor wrote into the code (the implementation's module addresses, the factory's
   implementation and router, the USDC token). Their positions come from the compiler's `immutableReferences`; the
   on-chain value is copied in and printed, so you can see that, say, OpenVault's `OPS` is the OpenVaultOps address
   in the record.
3. **A library's call-protection address**: a library's first instruction is `PUSH20 <its own address>`, zero in
   the artifact.

`MATCH (metadata differs)` means the code is identical but the metadata hash is not: same logic, compiled from
different source text or paths. The record shows it only for contracts reused from an earlier deployment (FeeRouter,
VaultAccountFactory, VaultAccount, VaultProfileRegistry, ReferralRouter), whose sources have had comments or paths
changed since; they are informational and not part of the verdict. `MISMATCH` is anything else, with the number of
differing bytes.

The addresses come from `contracts/deployments/999.json` (factory, implementation, routers, registry) and
`contracts/deployments/modules/999.json` (libraries and modules), both committed. The same addresses are in the
record; with `--record` the script stops with an error when the two disagree, and takes the record's `reused` list
as the contracts outside the verdict.

Independent cross-check: every contract is also verified on [Sourcify](https://sourcify.dev); each address in
`factory-v5.md` links to `https://repo.sourcify.dev/999/<address>`, where Sourcify's own comparison of sources and
deployed code can be read.

## 3. The record was produced by the workflow: the attestation

`factory-v5.json`, `factory-v5.md` and each `ai-review-*.md` are attested when the workflow writes them
([artifact attestations](https://docs.github.com/en/actions/security-for-github-actions/using-artifact-attestations)
through `actions/attest-build-provenance`). The attestation is a signed statement by GitHub that a file with this
exact hash was produced by a run of this workflow file, at this commit, in this repository. Check it with the
GitHub CLI:

```sh
gh attestation verify contracts/audit/factory-v5.json -R OpenVaultsX/app
gh attestation verify contracts/audit/factory-v5.md -R OpenVaultsX/app
gh attestation verify contracts/audit/ai-review-<fingerprint>.md -R OpenVaultsX/app
```

The output names the workflow (`.github/workflows/contracts-audit.yml` or `claude-security-review.yml`), the
commit it ran at and the run. A file edited by hand after the run fails this check, which is the point: the
record cannot be improved in an editor. The first `factory-v5` files were seeded by a local run of the same scripts
(the fingerprint and the bytecode match; "Workflow run: local run" in the file) and are not attested; the first
workflow run after they reach `main` replaces them with attested ones. The workflow files themselves are in the repository history, so what a run
did at a given commit can be read.

What this does not prove: that the checks are the right checks. That is for you to judge from the workflow, the
scripts and the prompt, all of which are here.

## 4. Sourcify

Sourcify matches submitted sources against deployed bytecode and publishes the result. For each address in the
record, `https://repo.sourcify.dev/999/<address>` shows a full match (sources and metadata identical) or a partial
match (same code, different metadata), with the sources it was matched against. It is run by a third party, from
its own compilation, so it checks step 2 by a different route.

## 5. Static analysis: Slither and the triage

The workflow runs [Slither](https://github.com/crytic/slither) (version pinned in the workflow, `SLITHER_VERSION`)
over `contracts/src` and keeps its raw JSON and text output as a run artifact. Slither reports patterns, not bugs:
most of what it finds here is the shape of the contracts (one storage contract written by `OpenVault.initialize`
and read by four modules through delegatecall, which the tool sees as never-written storage) or a check it cannot
judge (a zero check, a block-number equality). So the record shows two things side by side, and the raw numbers are
never hidden behind the triage:

- **Raw**: findings by Slither's own severity, as the tool printed them.
- **Triaged**: what `slither-triage.json` says about them. Every High and Medium finding has its own entry with a
  verdict (`false-positive`, `accepted`, `fixed` or `open`) and a one-line reason that points at the code; Low,
  Informational and Optimization findings are judged per detector, with a note per detector.
- **Open**: findings of this run that the triage does not know, listed by id. A clean run shows none. A new finding
  stays open, and visible, until someone judges it and adds it to the file through a reviewed PR.

Each finding has a stable id, `<detector>:<Contract>.<member>:<hash>`: the hash is the first 12 hex digits of the
SHA-256 of the detector, the impact and Slither's description with every line number removed. An edit above a
finding moves its lines but not its id; an edit of the code the finding is about changes the description, so the
finding comes back as open and gets looked at again. The triage file names the Slither version and the fingerprint
it was made on; the record notes when a run used another version (new or renamed detectors then show as open) or
when a detector's count moved.

To reproduce or to keep the triage up:

```sh
pip install slither-analyzer==0.11.6                                     # the pinned version
cd contracts && slither . --json ../slither.json --filter-paths "lib/|test/|script/"; cd ..
node contracts/script/audit/slither-triage.mjs ids slither.json           # every finding with its id and location
node contracts/script/audit/slither-triage.mjs open slither.json          # the ones the triage does not know
node contracts/script/audit/slither-triage.mjs add-open slither.json      # adds them to the JSON as "open", to judge
node contracts/script/audit/slither-triage.mjs render                     # rewrites slither-triage.md from the JSON
```

A verdict is a claim about the code, so it is kept short and checkable: a false positive says why the pattern is
safe here (what the callee is, where the variable is written), an accepted finding gives the bound (what a rounding
can lose, who bears it), a fix names the change and its test.

Aderyn was part of the static analysis until 2026-12-30. Cyfrin retired it in 2026 and withdrew the binaries; the
workflow built it from the release's source tarball for a while, and when that build failed in CI it was dropped
rather than kept as a step that never ran. Records written before that date show it as "did not run".

## What the status line means

The first line of `factory-v5.md`:

- **deployed = audited, checked <date>**: on that date the repository's contracts had the audited fingerprint and
  the deployed code matched the build of that version.
- **repository contracts differ from the audited version ...; deployed contracts match factory-v5 (fingerprint X)**:
  the repository has moved on (a new fingerprint); the deployed contracts were compared with the audited commit,
  not the current one, and matched. A new deployment gets a new record (`factory-v6.json`) and a new fingerprint.

## History

| Record       | Factory       | Block    | Deployed   | Audited commit | Fingerprint    | State                                        |
| ------------ | ------------- | -------- | ---------- | -------------- | -------------- | -------------------------------------------- |
| `factory-v5` | `0x5bfB…1Dc5` | 55469606 | 2027-01-01 | `7375be1`      | `0a8f6cf77071` | current; AI review pending                   |
| v4 (none)    | `0x4250…AdaD` | 55384611 | 2026-12-31 | `b1e5767`      | `bf0f22da602e` | replaced the next day; never got a record    |
| `factory-v3` | `0xed4B…1e12` | 55277990 | 2026-12-30 | `8811ab0`      | `e9d8374f6478` | superseded; files kept as they were attested |

The `factory-v3` files are left unchanged, so their attestations still verify; their links and status describe that
deployment only. The contracts `factory-v5` reuses were deployed with the 31 December factory from `b1e5767`
(FeeRouter, VaultAccountFactory and its VaultAccount, VaultProfileRegistry) and with the 30 December one from
`8811ab0` (ReferralRouter). [slither-triage.json](slither-triage.json) was made on the `factory-v3` fingerprint: the
`factory-v5` record lists what it does not cover as open until it is triaged again.

## For maintainers: what the workflows need

- Settings > Actions > General > Workflow permissions: "Allow GitHub Actions to create and approve pull requests",
  on. Without it `peter-evans/create-pull-request` cannot open the record PR. Pull requests opened with the
  workflow token do not trigger the CI workflow; a maintainer reviews and merges them (or closes and reopens to run
  CI).
- The secret `ANTHROPIC_API_KEY` for the AI review (`gh secret set ANTHROPIC_API_KEY -R OpenVaultsX/app`). It is
  passed to `anthropics/claude-code-action` and nowhere else; the run's logs show the agent's actions, not the key.
  The review runs with `github_token: ${{ github.token }}`, so no Claude GitHub App installation is needed.
- Optional: a branch protection rule on `main` requiring review for `contracts/audit/**`, so a record can only
  change through a reviewed PR.
- Every third-party action is pinned to a full commit SHA with the version in a comment. Update the SHA and the
  comment together.
- `SLITHER_VERSION` in the workflow and `slither` in `slither-triage.json` move together: after a bump, run the
  pinned version locally, judge what `slither-triage.mjs open` lists, and update the file in the same PR.
- `actionlint .github/workflows/contracts-audit.yml` before changing the workflow is pushed.
