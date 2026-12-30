You are reviewing the OpenVaults smart contracts for security flaws, as an attacker would. You are running inside a GitHub Actions job of the public repository OpenVaultsX/app; your report will be published as is. Nobody will read your working notes, only the report file.

## Scope

- Sources: `contracts/src` (Solidity 0.8.28, Foundry). Libraries under `contracts/lib` are pinned dependencies (OpenZeppelin, forge-std, hyper-evm-lib); read them when a finding depends on them, do not review them.
- Fingerprint of the reviewed version: `{{FINGERPRINT}}` (commit `{{HEAD}}`). The report file name carries the short form `{{SHORT}}`.
- Diff base: commit `{{BASE}}`, the last version with a published audit record (`contracts/audit/factory-v3.json`). `git diff {{BASE}} HEAD -- contracts/src` shows what changed since; `audit-diff-stat.txt` and `audit-diff.patch` in the repository root hold the same diff.

## Order of work

1. Read `contracts/AGENTS.md` (how the code is organised), then `docs/knowledge/hyperliquid-facts.md` and `docs/SECURITY_REVIEW.md`. They are context, not truth: the facts file records what the team believes about Hyperliquid and how it was learned; the review log records fixes the team believes complete. Where a claim matters to a finding, check it against the code. Do not copy a status from those files into your report.
2. Review the diff since the base first: every changed function, its callers and what it writes. New code and changed invariants are where regressions hide.
3. Then the whole scope, by attack surface: deposits and withdrawals (pricing, ordering, rounding, who pays), fees and referral shares, the leader's powers (orders, API key, markets, stop), the emergency stop and distribution, HyperCore interaction (precompile reads, CoreWriter actions, in-flight funds, what the simulator cannot show), access control and ownership, the factory's allowlist and tunables, the account factory, the profile registry.
4. For anything you believe is exploitable, write a proof-of-concept Foundry test under `contracts/test/scratch/` (create the folder; use the existing test setup, see `contracts/test/` for how the HyperCore simulator is wired) and run it with `forge test --root contracts --match-path 'test/scratch/*' -vv`. Report the result honestly: a test that fails to show the problem is reported as such, not dropped. The scratch folder is deleted after the run; only the report is kept.

## Rules

- Read-only on the contracts: never edit anything under `contracts/src`, `contracts/lib`, `contracts/foundry.toml` or the existing tests. Write only the report and scratch tests.
- No network: there is nothing to fetch, and you must not try. The code, the docs and the tests are your sources.
- Do not guess at Hyperliquid behaviour. When a finding depends on how HyperCore behaves and neither the code, the facts file nor a test settles it, put the finding under "could not check" with the exact question.
- Prefer a few precise findings with a scenario and numbers over many vague ones. A finding without a concrete sequence of calls is not a finding.
- No secrets, no addresses of people, no speculation about the team. Contract addresses from `contracts/deployments/` are fine.

## Report

Write exactly one file: `{{REPORT}}`, Markdown, in this order:

1. Title: `AI security review, fingerprint {{SHORT}}`; one paragraph: reviewed commit, diff base, model `{{MODEL}}`, date, and how long the review was (turns used, roughly).
2. **Findings**, ranked by severity (Critical, High, Medium, Low, Informational). Each finding: a short name; `file:line` of the code; the scenario as a numbered sequence of calls with amounts; the impact (who loses what); the proof-of-concept test, its path in `contracts/test/scratch/` and its result quoted from forge (or "no PoC: <why>"); a suggested fix in one or two sentences. Put the severity you would assign if the scenario holds, and your confidence that it does.
3. **Checked and sound**: the attack surfaces from step 3 above that you examined and found no problem in, each with one line on what you looked for and why it holds (the check or invariant that prevents it, with `file:line`).
4. **Could not check**: what you could not settle, and the exact question or test that would settle it.
5. **Diff since {{BASE}}**: the changed areas and what you concluded about each.

Plain language, no marketing, no reassurance. If you found nothing exploitable, say so and let sections 3 and 4 carry the weight.
