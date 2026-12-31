# Fees

Every fee has a ceiling written into the contracts. The values for a vault are fixed when it is created and shown on its page before you deposit.

## Set by the leader

| Fee | Charged | Goes to |
|---|---|---|
| Performance fee | On your own gain, when you withdraw, as part of your shares | The leader; part of it to the platform |
| Entry fee | On deposits, when the shares are minted, at most 1% | Stays in the vault, for those already in |
| Close fee | On each payment of a withdrawal: the fee on the paid shares' part of the vault's positions at that moment, at most 1% | The platform (FeeRouter) |

The platform's share is taken from the leader's performance fee, not added on top of it.

The performance fee: Each depositor pays it on their own gain, when they withdraw, as on Hyperliquid's vaults: the leader's percentage of the gain above the average price they paid per share (`entryPrice`), taken as shares moved to the leader and the platform before the rest is burned. Nothing is charged while you stay, nothing on a loss, and nothing for gains made before you joined. The leader pays none on their own shares. A short spike earns the leader nothing unless you choose to withdraw during it, at the same price.

A withdrawal's shares are paid at the share price of the moment they are paid. Off each payment comes the close fee above, on the paid part's share of the vault's positions and tracked tokens at that moment (nothing when the vault holds none), and, once a closing round went out for the request (in its own transaction or later), a round fee the vault keeps for the holders who stay: Hyperliquid's taker fee (0.05% by default, a platform parameter) on that part, for the stayers' part of the shares. No fee when no round went out for it: a request paid at once from free cash, or one made within another round's window and paid by a deposit's cash or after the leader closed positions himself. Nothing is read back from the fills: when the vault is short of free USDC it closes what it is short of, within each market's band (0.3% by default, set by the platform per market), and what that costs or earns is every holder's pro rata, the waiting shares included. Public and API vaults pay the same.

## Platform

| Fee | Charged | Where in the code |
|---|---|---|
| Vault creation fee | Once, in HYPE, by the leader | `VaultFactory.setCreationFee` |
| Platform fee on deposits | Optional, on deposits; set in millionths of the deposit (100 = 0.01%), at most 1% | `VaultFactory.setPlatformEntryFee`, `VaultAccountFactory.setPlatformEntryFee` (that one in basis points) |
| Share of performance fees | As vault shares to FeeRouter | `VaultFactory.setPlatformFeeShare` |
| Trading fee on public vaults | On each market order (tif Ioc) a public vault's leader or trading key places, in basis points of the order's notional up to the vault's order cap (at most 0.1%; 0.01% at launch). The leader pays it alone, in their own vault shares: shares worth the fee at the withdrawal price move from the leader to the platform (and the leader's referrer, their part) in the same transaction. Nothing leaves the vault and no shares are burnt, so the vault's value, the share supply and the other holders' share price do not move. Not on resting orders (Gtc, Alo), nor on the vault's own closes for withdrawals or a stop; an order that only closes never pays. A public vault's orders carry no builder fee, so this takes its place; API vaults pay the builder fee instead | `VaultFactory.setTunables` (`platformTradeFeeBps`) |
| Referrers' shares | Out of each platform fee above (creation, deposits, performance share, trading fee), to the payer's referrer; nothing added. A leader's referrer earns 25% of the platform fees the leader pays: the creation fee and the trading fee. A depositor's referrer earns 25% of the platform fees that depositor pays. A depositor without a referrer shares with nobody; the platform keeps the whole fee | `VaultFactory.setReferralShares`, `ReferralRouter.setReferralTerms` |

Changes to a vault's platform fees apply only to vaults created afterwards. The platform entry fee on deposits into Hyperliquid's own vaults through a personal account (`VaultAccountFactory`, at most 1%) is different: a change applies to every such deposit from then on. The round fee's rate (the taker fee), the default closing band and the trading fee on public vaults' market orders are three of the six operational parameters every vault reads live from the factory (`setTunables`; a market's own closing band is set with `setCloseBps`); the platform can set the taker fee from 0% to 0.2% (0.05% by default), the closing band from 0.1% to 5% (0.3% by default) and the trading fee from 0% to 0.1% (0.01% at launch), and a change reaches existing vaults of that factory. See [Guarantees](../security/guarantees.md).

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
