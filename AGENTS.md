# AGENTS.md — OpenVaults

## Overview

OpenVaults lets anyone create a trading vault on Hyperliquid without a 10k USDC fee. Each vault is a
HyperEVM contract that owns its own HyperCore account (same address). Depositors hold ERC-20 shares; the leader trades
the account but has no way to withdraw it — funds leave HyperCore only through the contract, pro rata to shares.

## Project structure

```
hypervaults/
├── contracts/   # Solidity (Foundry): OpenVault, VaultFactory, FeeRouter, VaultAccount(Factory), VaultProfileRegistry + tests on the
│                # HyperCore simulator; script/local/ is the devnet's simulated HyperCore (dev only)
├── web/         # Next.js app: landing, vault list, create flow, vault page, showcase, trading terminal, /docs
├── gitbook/     # Public docs in Markdown, rendered at /docs; reference/ and security/tests.md are generated
├── deploy/      # Hosted demo: Docker, nginx, push-to-deploy hook
├── scripts/     # Local devnet (devnet.sh), smoke test, contracts export
└── docs/        # Parameters, deploy runbook, testnet checklist, handoff, engineering standards
```

## Documentation (map — start here)

- **`ARCHITECTURE.md`** — components, money flows, trust model, what each Hyperliquid primitive is used for.
- **`docs/codestyle/README.md`** — engineering standards shared by both packages. Per-language rules live in
  `contracts/docs/CODESTYLE.md` and `web/docs/CODESTYLE.md`.
- **`docs/DEPLOY.md`** — deploying contracts to HyperEVM testnet/mainnet and wiring the web app.
- **`docs/TESTNET_CHECKLIST.md`** — Hyperliquid behaviour the contracts assume and that must be confirmed on testnet.

## Rules for agents

### Before starting
1. Read this file, `ARCHITECTURE.md` and `docs/codestyle/README.md`.
2. Read the package's `AGENTS.md` and `docs/CODESTYLE.md`.

### Code style — strictly per CODESTYLE
- **Solidity** (`contracts/`): Foundry, solc 0.8.28, custom errors, OpenZeppelin, `hyper-evm-lib` for every
  CoreWriter action and precompile read. Never hand-encode CoreWriter payloads.
- **TypeScript** (`web/`): App Router, `next-intl`, SCSS modules, `clsx`, zod +
  react-hook-form, primitives in `ui/`, features in `components/{Name}/`.
- **DRY above all**: ABIs come from Foundry artifacts via `npm run contracts:sync`, never copied by hand.
- **No secrets in source.** Deploy keys live in a Foundry keystore; nothing in `.env` is committed.
- **Commits**: conventional (`feat(contracts):`, `fix(web):`), one concern per PR. Trailer:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

### After changes
1. `cd contracts && forge fmt --check && forge test`
2. `cd web && npm run lint && npm run typecheck && npm test && npm run build`
3. Changed an ABI → `forge build && cd ../web && npm run contracts:sync`.
4. Update docs if you changed behaviour, an interface or the structure.

### Localization
- Single source: `web/i18n/messages.json` (English only). `npm test` fails if a key is
  used in code but not defined.
