# Security

## Status

OpenVaults has been live on HyperEVM mainnet since 31 December 2026. The contracts have not been audited by a security
firm. They are reviewed by contributors, by a team member (Audit #1) and with frontier AI models; findings are tracked
as [GitHub issues](https://github.com/OpenVaultsX/app/issues) and every fix comes with a regression test. The
current model and the index of reviews are in [docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md), and the known open
risks in [docs/knowledge/open-risks.md](docs/knowledge/open-risks.md).

The contracts are tested against a HyperCore simulator. The Hyperliquid behaviour they rely on was confirmed by the
mainnet runs of 23–24 December 2026 and 31 December 2026 ([docs/MAINNET_RUN.md](docs/MAINNET_RUN.md)). What is
deployed, and that it is the reviewed code, is checked by the audit workflow; the record and how to verify it yourself
are in [contracts/audit/](contracts/audit/README.md).

## Reporting a vulnerability

Report it privately through GitHub: **Security → Report a vulnerability** on this repository. Do not open a public
issue. Include the contract and function, the steps or a Foundry test that shows the problem, and what an attacker
gains.
