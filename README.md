# OpenVaults

Trading vaults on Hyperliquid, held by HyperEVM contracts.

A vault is a contract with its own HyperCore account at the same address. Depositors get shares (not transferable: minted by deposits, burned by withdrawals). The leader
trades the account — through the contract itself with every order checked on-chain (a public vault, the main
kind), or, in an API vault meant only for people who trust the leader, through the Hyperliquid API with a key the
contract registers — but cannot
withdraw it. Funds leave HyperCore only through the contract,
pro rata to shares. Deposits and withdrawals are priced at once at the live share price, as on Hyperliquid's own
vaults; a leader can set a lock-up of up to 7 days on new deposits. Withdrawals are paid from free USDC, and only if
free USDC runs out (or a withdrawal is over 10% of the vault in a day) the vault closes the withdrawer's share of every
position. Creation costs a HYPE fee kept in the platform treasury (FeeRouter) instead of the 10k USDC legacy-vault fee.

| | |
|---|---|
| `contracts/` | `OpenVault` (with `OpenVaultQueue`, `OpenVaultOps`, `OpenVaultStop`), `VaultFactory`, `FeeRouter`, `VaultAccount(Factory)`: Foundry tests, including invariant campaigns |
| `web/` | Next.js app: landing, vault list, create flow, vault page, trading terminal, docs at `/docs` |
| `gitbook/` | public docs (Markdown), rendered at `/docs`; contract reference and test list generated |
| `deploy/`, `scripts/` | hosted demo (Docker, nginx) and the local devnet |
| `docs/` | standards, parameters, deploy runbook, testnet checklist, knowledge base |

Start with **[AGENTS.md](AGENTS.md)** and **[ARCHITECTURE.md](ARCHITECTURE.md)**.

## Quick start

```sh
git clone --recurse-submodules https://github.com/OpenVaultsX/app.git && cd app

# contracts
cd contracts
forge test                         # offline, no RPC needed
FOUNDRY_PROFILE=ci forge test      # 1024 fuzz runs

# web
cd ../web
npm install
cp .env.example .env.local         # NEXT_PUBLIC_NETWORK=testnet
npm run contracts:sync             # ABIs + deployed addresses from ../contracts
npm run dev
```

## Local demo (no testnet needed)

```sh
./scripts/devnet.sh                # anvil + simulated HyperCore + platform contracts, prices follow mainnet
DEMO=1 ./scripts/devnet.sh         # same, plus three vaults with a month of trading history for the charts
cd web && npm run dev:local        # http://localhost:3000
./scripts/devnet-smoke.sh          # optional: scripted create → deposit → trade with the API key → withdraw
```
In the wallet add network `http://127.0.0.1:8545` (chain id 31337) and import anvil test account #0
(`0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80`, a public test key). "Get 10k test USDC"
in the header mints more. The devnet simulates HyperCore under `contracts/script/local/` (dev only): orders fill at the
mark price, limit orders rest until the price reaches them, accounts below maintenance margin are liquidated.
Market data in the terminal is live from Hyperliquid.

Deploying: **[docs/DEPLOY.md](docs/DEPLOY.md)**. Before mainnet: **[docs/TESTNET_CHECKLIST.md](docs/TESTNET_CHECKLIST.md)**
and an external audit.

## Status

Not audited by an outside firm. A security review by a team member (0xKube, December 2026, issue #1) and its fixes are
listed in [docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md). Contracts are tested against a simulator; Hyperliquid
behaviour listed in the testnet checklist is
assumed, not yet confirmed on-chain.

## Contracts on their own

`scripts/export-contracts.sh [dir]` copies the production contracts, tests, deploy script, dependencies and contract docs into a standalone Foundry project (default `../hypervaults-contracts`), apart from the site and the devnet simulator. `forge test` runs there as is.

## Docs (GitBook)

`gitbook/` is the public documentation, synced to GitBook with Git Sync (project directory `gitbook`). Pages under
`gitbook/reference/contracts/` and `gitbook/security/tests.md` are generated from the contracts' ABI, NatSpec and
tests by `cd web && npm run contracts:sync`; edit the NatSpec, not those files. The rest is written by hand.

## License

[Business Source License 1.1](LICENSE). You may use, change and deploy OpenVaults for yourself and people you know,
as long as you do not run it as a service for others or charge its users platform fees. On 2030-12-15 the code becomes
MIT. Interfaces in `contracts/src/interfaces/` are MIT now, so other contracts can import them. Security reports:
[SECURITY.md](SECURITY.md).
