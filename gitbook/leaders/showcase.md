# Vault showcase

A showcase is a page about you and your vault that you can share: `/vault/<address>/welcome`. It shows your own text next to the vault's figures, with a Deposit button that opens the vault page's deposit form.

## What you write

You write the text; it is stored on HyperEVM in the `VaultProfiles` contract. Only the vault's leader can set or remove it, and only for a vault the platform's `VaultFactory` created. The contract has no owner and takes no fee: you pay gas only.

| Field | Limit |
|---|---|
| Name | 1 to 48 bytes |
| Headline | Up to 120 bytes |
| Pitch | Up to 2,000 bytes; an empty line starts a new paragraph |
| Links: X, Telegram, Discord, website | Each empty or an `https://` address, up to 160 bytes |
| Avatar image | Empty or an `https://` or `ipfs://` address, up to 160 bytes |
| Accent colour | One of six: the site theme's own, indigo, ochre, plum, slate, umber |
| Figures shown large | Any of the eight below |

Limits are in bytes: a letter outside English takes two to four. The contract refuses control characters (a tab, for example) and, in addresses, spaces.

Everything you save is public. Each save is also written to the chain's event log (`ProfileSet`), so an earlier version stays readable after you change or remove the showcase.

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
3. Press **Save** and confirm one transaction (`VaultProfiles.setProfile`). The whole showcase is replaced each time.

**Remove** sends `clearProfile`: the page then shows that the vault has no showcase.

A save at every limit uses about 2.55M gas, inside the 3M gas of one HyperEVM small block. The site sends it with at most that much gas, so it lands in the next second rather than waiting for a big block.

## For visitors

The text is the leader's own; nobody checks it. The figures are not: the leader cannot change them, and the page says where each comes from. An avatar is loaded by your browser from the address the leader gave (`ipfs://` addresses through the public gateway at ipfs.io).
