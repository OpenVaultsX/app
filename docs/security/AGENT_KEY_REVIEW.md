# Agent (API) key handling: findings

An adversarial review (2026-12-28, at `224cbc8`) of how the site creates, stores, uses, shows and replaces a vault's
Hyperliquid API key (Agent mode) and the public vault's trading key. The review itself, the attack surfaces it walked
(on-chain, network, browser, supply chain, other origins, the device) and the fixes file by file are in
[docs/history/agent-key-review-2026-12.md](../history/agent-key-review-2026-12.md). Code comments cite the finding
ids below (F1, F2, …).

In short: the contract and Hyperliquid never see the key. Only its address is registered, and signatures cannot be
reversed into it. The key lives in the leader's browser, so it is as safe as the site's build and the leader's device.

| #   | Severity | Finding                                                                                                                        | Status now                                                                                                                      |
| --- | -------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| F1  | High     | GitHub Pages serves the app from the org-wide `github.io` origin, whose storage every other Pages site of the org shares       | Fixed: the Pages workflow refuses mainnet without a domain of its own (`PAGES_DOMAIN`); storage keys are namespaced             |
| F2  | High     | No Content-Security-Policy or other security headers, so one XSS or bad dependency could read the key                          | Fixed: nonce CSP on the server, hashed `<meta>` CSP on Pages, security headers (`web/lib/security/csp.ts`)                      |
| F3  | Medium   | The key stored as plain text and, once revealed, shown without limit; the hex held in React state                              | Fixed: confirm before reveal, 30 s auto-hide, only the address in state, the key read at signing. A passphrase is not built     |
| F4  | Medium   | The paste field was `type="password"`, which password managers offer to save                                                   | Fixed: a masked text field the managers ignore                                                                                  |
| F5  | Medium   | Whoever can push `main` or build and host the site can ship code that reads every leader's key; Actions pinned to mutable tags | Partly fixed: Actions are pinned to commit SHAs. The build and hosting trust remains, as for any web wallet                     |
| F6  | Medium   | `rehype-raw` (raw HTML) in the docs renderer: a complete XSS if it ever rendered outside text                                  | Fixed: `rehype-raw` removed, `react/no-danger` on                                                                               |
| F7  | Low      | The indexer served on the site's own origin, one content-type bug away from script with storage access                         | Fixed: JSON-only headers on every indexer answer                                                                                |
| F8  | Low      | The key was saved only after the receipt; a tab closed in between left a registered key nobody holds                           | Fixed: the key is kept before the transaction is sent (`keepMadeKey`, `claimAgentKey` in `web/lib/hyperliquid/agentKey.ts`)     |
| F9  | Low      | The agent key's storage slot was not chain-scoped                                                                              | Fixed: the chain id is in the slot, old slots migrated                                                                          |
| F10 | Low      | The UI promised "the old key stops working at once" without a source                                                           | Confirmed: mainnet run step B4 ([MAINNET_RUN.md](../MAINNET_RUN.md)), K1 refused after the replacement; the copy is conditional |
| F11 | Low      | A leader's avatar loads from the leader's host, which sees viewers' IPs                                                        | Fixed: `referrerPolicy="no-referrer"`; not a key issue                                                                          |
| F12 | Info     | RNG and signing: CSPRNG, RFC 6979 low-s ECDSA, timestamp nonces                                                                | Sound                                                                                                                           |
| F13 | Info     | On-chain data holds only addresses                                                                                             | Nothing to fix                                                                                                                  |
| F14 | Info     | No analytics, error reporting, WalletConnect or third-party scripts; fonts self-hosted                                         | Nothing to fix                                                                                                                  |
| F15 | Info     | The export block shows the vault address next to the private key, so a screenshot is a full credential                         | Fixed: warning line and auto-hide                                                                                               |
