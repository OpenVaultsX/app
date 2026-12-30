# Audit record

The contracts have not been audited by a security firm. What exists instead is a public, checkable record, kept in the repository at [`contracts/audit/`](https://github.com/OpenVaultsX/app/tree/main/contracts/audit):

* **One fingerprint for the audited version**: a hash of the contract sources, the pinned libraries and the compiler settings, and nothing else. Changes to the site or the docs do not move it; one changed byte in a contract does.
* **Bytecode match**: a script anyone can run compiles the sources and compares them, byte by byte, with the code deployed on HyperEVM, naming the three things it has to substitute (library addresses, immutables, a library's own address). The record shows the result per contract; Sourcify's independent verification is linked next to each address.
* **Tests and static analysis**: the Foundry suite on the CI profile, a bounded run of the long invariant campaign, and Slither with the raw output attached to each run and every High and Medium finding answered in a public triage (`contracts/audit/slither-triage.md`).
* **AI security review**: an adversarial review of the sources by Claude, with proof-of-concept tests where a finding allows one, published as is.
* **Attestation**: the record files are signed by GitHub as produced by the workflow at a given commit (`gh attestation verify <file> -R OpenVaultsX/app`), so a record edited by hand fails the check.

The record comes back to the repository as a pull request after every change to the contracts and once a week. Its first line says whether the deployed contracts are the audited ones and when that was last checked. How to verify each step, with commands: [`contracts/audit/README.md`](https://github.com/OpenVaultsX/app/blob/main/contracts/audit/README.md).
