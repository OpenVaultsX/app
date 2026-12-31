# Contracts and money flows

Everything runs on Hyperliquid: the contracts on HyperEVM, the trading on HyperCore. There is no server of ours in the path of your money.

| Contract | Does | Cannot |
|---|---|---|
| [`VaultFactory`](../reference/contracts/VaultFactory.md) | Checks a new vault's settings against its limits, takes the creation fee, clones `OpenVault` and initializes it. Holds the terms for vaults created later. | Change, pause or upgrade a vault that already exists. |
| [`OpenVault`](../reference/contracts/OpenVault.md) | One vault: ERC-20 shares, deposits priced at once at the live share price, a withdrawal queue paid in request order, an optional lock-up, fees fixed at creation, the leader's minimum share, the emergency stop, and in strict mode every order. The withdrawal queue runs in the shared `OpenVaultQueue` code, deposits and the distribution after a stop in `OpenVaultHolders`, leader and trading functions in `OpenVaultOps`, and the stop and recovery in `OpenVaultStop`, all on the vault's own storage. | Be upgraded or reconfigured. Send money anywhere except to depositors, and fee shares to the treasury. |
| [`CoreValuation`](../reference/contracts/CoreValuation.md), [`CoreOrders`](../reference/contracts/CoreOrders.md), [`CoreRecovery`](../reference/contracts/CoreRecovery.md) | Libraries: list a public vault's markets and value the Hyperliquid account (perps on every dex, spot, HLP); send the closing rounds for the withdrawal queue and the stop's closes; check prices against the oracle; bring money back from places on the account the NAV does not count. | Hold money or keep state. |
| [`FeeRouter`](../reference/contracts/FeeRouter.md) | Receives platform fees. Only the platform's multisig withdraws from it. | Reach into a vault. Its vault shares are redeemed through the same withdrawal as anyone else's. |
| [`ReferralRouter`](../reference/contracts/ReferralRouter.md) | Referral codes anyone registers, each depositor's one-time referrer, and what referrers are owed: vaults and the factory credit it when a platform fee is paid; the code's owner claims. | Take anything from a vault or a depositor: a referrer's part comes out of the platform's fee. Its owner only says which factories' vaults may set a depositor's referrer. |
| [`VaultAccountFactory`](../reference/contracts/VaultAccountFactory.md), [`VaultAccount`](../reference/contracts/VaultAccount.md) | One personal account per user for depositing into Hyperliquid's own vaults. | Pay anyone but the account's owner. |
| [`VaultProfileRegistry`](../reference/contracts/VaultProfileRegistry.md) | Keeps each vault's [showcase](../leaders/showcase.md) text as key–value entries written by the vault's leader; one store for the vaults of every factory. | Hold money, or change anything a vault does or shows in its figures: vaults never read it. |

## Where money can move

| From | To | How |
|---|---|---|
| Depositor | OpenVault | `deposit`; shares are minted in the same transaction |
| OpenVault | Depositor | A deposit's USDC first pays up to 2 withdrawals waiting for theirs |
| OpenVault | Its Hyperliquid account | Bridged by each deposit, except the liquidity buffer the leader chose (up to 20% of the NAV) kept on HyperEVM; or by the leader with `deployToCore` |
| Hyperliquid account | OpenVault | For withdrawals the vault cannot pay from HyperEVM: `withdraw` asks for free USDC at once and `processWithdrawal` asks again; the leader with `withdrawFromCore`, or anyone during a stop |
| OpenVault | Depositor | `withdraw`, `processWithdrawal` or a deposit pays queued shares in request order, at the exit price of the paying call, less the close fee and, after a closing round, the round fee |
| OpenVault | FeeRouter | Platform part of the performance fee, as vault shares; platform fee on deposits; each less the referrer's part; the close fee off each withdrawal payment; in a public vault, the trading fee on market orders, as the leader's shares |
| OpenVault | ReferralRouter | The referrer's part of the platform fee on a deposit (USDC) and, after a stop, of the platform's part of a performance fee |
| OpenVault | Referrer | At a withdrawal, the referrer's part of the platform's performance-fee shares, as vault shares |
| VaultFactory | FeeRouter | Creation fee in HYPE, less the leader referrer's part |
| VaultFactory | ReferralRouter | The leader referrer's part of the creation fee (HYPE) |
| VaultAccount | Hyperliquid vault | The owner's deposits |

There are no other paths. The leader's key and the platform's multisig have no function that moves a vault's money.

## Pricing

`NAV = USDC on HyperEVM − payouts held for their owners and USDC set aside for a distribution + USDC on its way to Hyperliquid + value of the Hyperliquid account`

Shares waiting in the withdrawal queue are still in the supply and own their part of the NAV like any other until they are paid.

The account is valued through HyperEVM precompiles: spot USDC, perp account value on every dex the vault trades, tracked spot tokens at the same coin's perp oracle, and equity in Hyperliquid vaults such as HLP, minus any USDC the account owes Hyperliquid's lending. A failed read reverts; it never counts as zero. The one exception is the lending read, which fails for an account that never used lending: there a failed read means no debt.

USDC sent to Hyperliquid is credited after the HyperEVM block it was sent in, usually within a second. Until Hyperliquid shows it, it is counted as in flight, so the NAV stays whole: for the platform's credit window (`coreCreditBlocks`, 10 blocks by default, 5 to 60), and at least 10 blocks, fixed when the USDC is sent. Once seen it is never counted again. The vault sends nothing back to HyperEVM while a deposit is on its way, and sends no deposit to Hyperliquid within the credit window of USDC leaving it: that USDC waits on HyperEVM, where the NAV counts it.

Deposits are priced at once at the live share price, and queued withdrawals at the price of the call that pays them, as on Hyperliquid's own vaults. A leader can set a lock-up of up to 7 days at creation: shares from a deposit can then not be withdrawn until it ends. Without one, shares wait the credit window (10 blocks by default) after the holder's latest deposit. Deposits are refused once the share price is below 0.000001 USDC.

A public vault's share price values positions at the mark price. Deposits and withdrawals instead value each held perp at the side worse for the person trading shares: a deposit takes longs at the higher of mark and oracle and shorts at the lower, a withdrawal the other way round, and a withdrawal also leaves out the tracked token balances no sale can take (whole lots under the 10 USD order minimum, the rest under one lot), which stay with the holders who remain (`quotePrices()` returns both prices). A pushed mark therefore sells no cheap shares and pays no leaver extra, and nothing pauses when the two prices drift apart. The drawdown stop, `sharePrice()` and order sizing keep the mark.
