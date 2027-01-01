# AGENTS.md — OpenVaults

## Overview

OpenVaults lets anyone create a trading vault on Hyperliquid without a 10k USDC fee. Each vault is a HyperEVM contract
that owns its own HyperCore account (same address). Depositors hold shares; the leader trades the account but has no
way to withdraw it: funds leave HyperCore only through the contract, pro rata to shares. Live on HyperEVM mainnet since
31 December 2026.

## Project structure

```
app/
├── contracts/   # Solidity (Foundry): OpenVault and its modules, VaultFactory, FeeRouter, ReferralRouter,
│                # VaultAccount(Factory), VaultProfileRegistry; tests on the HyperCore simulator; deploy scripts
├── web/         # Next.js site: landing, vault list, create flow, vault page, showcase, trading terminal, /docs
├── gitbook/     # Public docs in Markdown, rendered at /docs; reference/ and security/tests.md are generated
├── scripts/     # The mainnet test run (mainnet-run/)
└── docs/        # Parameters, deploy runbook, mainnet run, security review, knowledge base; history/ is the record
```

## Documentation (map, start here)

- **`CONTRIBUTING.md`**: how to report, labels, pull requests and the engineering rules both packages follow.
  Per-language rules are in `contracts/docs/CODESTYLE.md` and `web/docs/CODESTYLE.md`.
- **`ARCHITECTURE.md`**: components, money flows, trust model, what each Hyperliquid primitive is used for.
- **`docs/PARAMETERS.md`**: every number, who sets it and whether it can change.
- **`docs/knowledge/`**: Hyperliquid behaviour with sources (`hyperliquid-facts.md`) and the open risks in our code.
- **`docs/SECURITY_REVIEW.md`**: the current model and the index of reviews.
- **`docs/DEPLOY.md`**: a new factory on mainnet. **`docs/MAINNET_RUN.md`**: the run on mainnet after it.

## Rules for agents

### Before starting

1. Read this file, `ARCHITECTURE.md` and the engineering rules in `CONTRIBUTING.md`.
2. Read the package's `AGENTS.md` and `docs/CODESTYLE.md`.
3. Hyperliquid behaviour needs a source in `docs/knowledge/`; recollection is not one.

### Essentials

- **Solidity** (`contracts/`): Foundry, solc 0.8.28, custom errors, OpenZeppelin, `hyper-evm-lib` for every
  CoreWriter action and precompile read.
- **TypeScript** (`web/`): App Router, `next-intl`, SCSS modules, `clsx`, zod + react-hook-form, primitives in `ui/`,
  features in `components/{Name}/`.
- ABIs come from Foundry artifacts via `npm run contracts:sync`, never copied by hand.
- No secrets in source. Deploy keys live in a Foundry keystore; nothing in `.env` is committed.
- Commits: conventional (`feat(contracts):`, `fix(web):`), one concern per PR. Trailer:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

### After changes

1. `cd contracts && forge fmt --check && forge test`
2. `cd web && npm run lint && npm run typecheck && npm test && npm run build`
3. Changed an ABI → `forge build && cd ../web && npm run contracts:sync`.
4. Update the docs if you changed behaviour, an interface or the structure: one place per topic (numbers in
   `docs/PARAMETERS.md`, the engineering model in `ARCHITECTURE.md`, user docs in `gitbook/`).

### Localization

- Single source: `web/i18n/messages.json` (English only). `npm test` fails if a key is used in code but not defined.
