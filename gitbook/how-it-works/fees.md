# Fees

Every fee has a ceiling written into the contracts. The values for a vault are fixed when it is created and shown on its page before you deposit.

## Set by the leader

| Fee | Charged | Goes to |
|---|---|---|
| Performance fee | On your own gain, when you withdraw, as part of your shares | The leader; part of it to the platform |
| Entry fee | On deposits, when the shares are minted | Stays in the vault, for those already in |
| Close fee | On a withdrawal that needs positions closed | Stays in the vault |

The platform's share is taken from the leader's performance fee, not added on top of it.

The performance fee: Each depositor pays it on their own gain, when they withdraw, as on Hyperliquid's vaults: the leader's percentage of the gain above the average price they paid per share (`entryPrice`), taken as shares moved to the leader and the platform before the rest is burned. Nothing is charged while you stay, nothing on a loss, and nothing for gains made before you joined. The leader pays none on their own shares. A short spike earns the leader nothing unless you choose to withdraw during it, at the same price.

A withdrawal that needs positions closed pays the leader's close fee on its share of the notional of perps and tracked spot tokens; it stays in the vault. In a public vault it also pays what the closes actually cost: the worst case (`closeSlippageBps`, at least 0.5% and at most 3%, plus 0.05% for Hyperliquid's taker fee) is held back when the withdrawal is made, and what the closes did not cost against the price at that moment comes back as a second payout. When that cost cannot be told apart from other activity on the account, the whole amount held back is kept; only when the leader's own orders made it so, and the withdrawer is not the leader, is nothing kept. An API vault charges the close fee plus 0.05% taker fee and no slippage. Retry rounds are free.

## Platform

| Fee | Charged | Where in the code |
|---|---|---|
| Vault creation fee | Once, in HYPE, by the leader | `VaultFactory.setCreationFee` |
| Platform fee on deposits | Optional, on deposits | `VaultFactory.setPlatformEntryFee`, `VaultAccountFactory.setPlatformEntryFee` |
| Share of performance fees | As vault shares to FeeRouter | `VaultFactory.setPlatformFeeShare` |

Changes to platform fees apply only to vaults created afterwards.

## Outside the contracts

* A builder fee on orders placed from the OpenVaults terminal.
* Hyperliquid's referral programme, applied to each vault's key: the platform earns a part of the vault's trading fees, and the vault pays less.
