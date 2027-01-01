# AGENTS.md — contracts

Solidity contracts for OpenVaults (Foundry).

## Read first

- **`docs/CODESTYLE.md`**: this package's patterns. Follow it; don't invent.
- **`../CONTRIBUTING.md`**, "Engineering rules": the rules both packages follow.
- **`../ARCHITECTURE.md`**: flows and trust model. **`../docs/knowledge/hyperliquid-facts.md`**: Hyperliquid
  behaviour with sources; a U row is still unconfirmed.

## Essentials

- `forge build`, `forge test`, `FOUNDRY_PROFILE=ci forge test`, `forge fmt`, `forge build --skip test --sizes` (production contracts only).
- All HyperCore interaction through `hyper-evm-lib`; never hand-encode CoreWriter bytes.
- Vault rules are immutable; there is no upgrade path and no admin on a vault. Keep it that way.
- Changing an external function or event → `forge build` → `cd ../web && npm run contracts:sync`.
- `OpenVault` is near the 24 KB limit — check sizes after every change.
