# Vault showcase

A showcase is a page about you and your vault that you can share: `/vault/<address>/welcome`. It shows your own text next to the vault's figures, with a Deposit button that opens the vault page's deposit form.

## What you write

You write the text; it is stored on HyperEVM in the `VaultProfileRegistry` contract, field by field, under short keys (`name`, `headline`, `pitch`, `avatar`, `link.x`, `card.accent`, …). Only the vault's leader can set or remove it. One registry holds the profiles of every vault the platform's factories created, the earlier ones included. The contract takes no fee: you pay gas only.

| Field | Key | Limit |
|---|---|---|
| Name | `name` | 1 to 48 bytes |
| Headline | `headline` | Up to 120 bytes |
| Pitch | `pitch` | Up to 2,000 bytes; an empty line starts a new paragraph |
| Links: X, Telegram, Discord, website | `link.x`, `link.telegram`, `link.discord`, `link.website` | Each empty or an `https://` address, up to 160 bytes |
| Avatar image | `avatar` | Empty or an `https://` or `ipfs://` address, up to 160 bytes |
| Accent colour | `card.accent` | One of six: the site theme's own, indigo, ochre, plum, slate, umber |
| Figures shown large | `card.metrics` | Any of the eight below |

Limits are in bytes: a letter outside English takes two to four. The contract itself checks only sizes (2,048 bytes per value, 32 keys per vault); the limits above, the `https://` rule and the ban on control characters (a tab, for example) are the site's, checked in the form before the transaction. Everything is shown as plain text.

Everything you save is public. Each saved field is also written to the chain's event log (`ProfileSet`), so an earlier version stays readable after you change or remove the showcase.

## What you cannot write

The figures. The page reads them in the visitor's browser from the vault contract and from Hyperliquid, the same way the vault page does:

| Figure | Where it comes from |
|---|---|
| Return, 30 days | Share price change, sampled from HyperEVM blocks |
| PnL since creation | Share price moves times the shares held, from the vault's history |
| Value locked | `OpenVault.netAssets()`: HyperEVM cash and the HyperCore account |
| Depositors | Addresses holding shares, from the vault's events |
| Leader's own stake | `balanceOf(leader)` over `totalSupply()` |
| Max drawdown | Largest fall of the share price from a peak |
| Fees | Set in the vault at creation |
| Lock-up | Set in the vault at creation |

You choose which of them are shown large. The others are still listed under them; you cannot hide one. The page also shows the kind of vault (public or API), a stopped vault, and the same warnings about an API key's history as the vault page.

## Write or change it

The page that follows a vault's creation has the same fields. Later:

1. Open your vault's page with the leader's wallet and press **Add a showcase** (or **Edit showcase**).
2. Fill in the form. The preview next to it is the page as visitors will see it.
3. Press **Save** and confirm the transaction (`VaultProfileRegistry.set`). Only the fields you changed are written; a field you emptied is removed.

**Remove** sends `clear`: every field is removed and the page shows that the vault has no showcase.

A save is sent with at most the gas of one HyperEVM small block (3M), so it lands in the next second rather than waiting for a big block. A first save with every field at its limit is a little more than one block holds; the site then sends two transactions, the pitch first, then the rest.

## Profiles written before the registry

Showcases written on the first two platforms (in their `VaultProfiles` contracts) were copied into the registry, field for field, by a public `importLegacy` call; the copy keeps the date of the last change. The leader edits them as any other.

## For visitors

The text is the leader's own; nobody checks it. The figures are not: the leader cannot change them, and the page says where each comes from. An avatar is loaded by your browser from the address the leader gave (`ipfs://` addresses through the public gateway at ipfs.io).
