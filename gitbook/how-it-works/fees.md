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

Every withdrawal closes its share of the positions and pays the leader's close fee on the slices its closes send (perps and tracked spot tokens; slices under Hyperliquid's 10 USD minimum are skipped); it stays in the vault. In a public vault it also pays what the closes actually cost: the whole worst case (`closeSlippageBps`, at least 0.5% and at most 3%, plus the platform's taker fee, 0.05% by default) is held back when the withdrawal is made, the closes are measured over every call that sends them, and the measured cost is kept, up to the amount held back; the rest comes back as a second payout. When the cost cannot be measured (the leader traded, another close or a stop step ran, a funding hour began, an order filled partly, or a token was sent to the account during the window), one fixed estimate is kept from every withdrawer alike, the leader included: half of the amount held back, at most 5% of the withdrawal. An API vault charges the close fee plus the taker fee and no slippage. Retry rounds are free.

## Platform

| Fee | Charged | Where in the code |
|---|---|---|
| Vault creation fee | Once, in HYPE, by the leader | `VaultFactory.setCreationFee` |
| Platform fee on deposits | Optional, on deposits; set in millionths of the deposit (100 = 0.01%), at most 1% | `VaultFactory.setPlatformEntryFee`, `VaultAccountFactory.setPlatformEntryFee` (that one in basis points) |
| Share of performance fees | As vault shares to FeeRouter | `VaultFactory.setPlatformFeeShare` |
| Trading fee on public vaults | On each market order (tif Ioc) a public vault's leader or trading key places, in basis points of the order's notional up to the vault's order cap (at most 0.1%; 0.01% at launch). The leader pays it alone, in their own vault shares: shares worth the fee at the withdrawal price move from the leader to the platform (and the leader's referrer, their part) in the same transaction. Nothing leaves the vault and no shares are burnt, so the vault's value, the share supply and the other holders' share price do not move. Not on resting orders (Gtc, Alo), nor on the vault's own closes for withdrawals or a stop; an order that only closes never pays. A public vault's orders carry no builder fee, so this takes its place; API vaults pay the builder fee instead | `VaultFactory.setTunables` (`platformTradeFeeBps`) |
| Referrers' shares | Out of each platform fee above (creation, deposits, performance share, trading fee), to the payer's referrer; nothing added. A leader's referrer earns 25% of the platform fees the leader pays: the creation fee and the trading fee. A depositor's referrer earns 25% of the platform fees that depositor pays. A depositor without a referrer shares with nobody; the platform keeps the whole fee | `VaultFactory.setReferralShares`, `ReferralRouter.setReferralTerms` |

Changes to a vault's platform fees apply only to vaults created afterwards. The platform entry fee on deposits into Hyperliquid's own vaults through a personal account (`VaultAccountFactory`, at most 1%) is different: a change applies to every such deposit from then on. The taker fee charged on a withdrawal's closes and the trading fee on public vaults' market orders are two of the seven operational parameters every vault reads live from the factory (`setTunables`); the platform can set the taker fee from 0% to 0.2% (0.05% by default) and the trading fee from 0% to 0.1% (0.01% at launch), and a change reaches existing vaults of that factory. See [Guarantees](../security/guarantees.md).

## Referral codes

Anyone can register a referral code on the `ReferralRouter` (3 to 32 characters: letters, digits and dashes; one per
address, kept for good) and share it as a link. The code changes nothing in what the person who uses it pays to the
vault; the platform's own fees may be shared with the code's owner, or waived for the referred user, for a time. The
owner of a code earns only from the fees the people who used it pay: a leader's referrer earns 25% of the platform fees
the leader pays (the creation fee and the trading fee), and a depositor's referrer earns 25% of the platform fees that
depositor pays (the platform entry fee and the platform's part of the performance fee). The
shares, the term and the waiver are parameters of the factory and the router, readable from the contracts
(`VaultFactory.referralShares`, `ReferralRouter.referralDuration`, `ReferralRouter.refereeDiscount`); the Referrals
page of the site shows the live values. Vaults created on an earlier factory take no referral code.

## Outside the contracts

* A builder fee on orders sent through the Hyperliquid API from the OpenVaults terminal, up to the rate the vault approved. The factory caps that rate at 0.1% of an order's notional (`MAX_BUILDER_FEE_RATE`); an existing vault takes a higher rate only from its leader (`approveBuilder`). It is added on top of Hyperliquid's own fee, not taken out of it. A public vault's orders go through its contract and carry no builder fee.
* Hyperliquid's referral programme, applied to each vault's key: the platform earns a part of the vault's trading fees, and the vault pays less.
