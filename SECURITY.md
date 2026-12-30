# Security

## Status

The contracts have not been audited by a security firm. They are reviewed with frontier AI models and by
contributors; findings are tracked as [GitHub issues](https://github.com/OpenVaultsX/app/issues) and every fix comes
with a regression test. They are tested against a HyperCore simulator, and the Hyperliquid behaviour listed in
[docs/TESTNET_CHECKLIST.md](docs/TESTNET_CHECKLIST.md) is assumed, not yet confirmed on-chain. Known open risks are in
[docs/knowledge/open-risks.md](docs/knowledge/open-risks.md) and the internal review in
[docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md). What is deployed, and that it is the reviewed code, is checked by
the audit workflow; the record and how to verify it yourself are in [contracts/audit/](contracts/audit/README.md).

## Reporting a vulnerability

Report it privately through GitHub: **Security → Report a vulnerability** on this repository. Do not open a public
issue. Include the contract and function, the steps or a Foundry test that shows the problem, and what an attacker
gains.
