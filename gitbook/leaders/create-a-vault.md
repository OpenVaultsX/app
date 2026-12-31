# Create a vault

`VaultFactory.createVault(params, seed)` creates a vault in one transaction (after a USDC approval for the seed, if the factory has none). A public vault then needs your `start()`, and a long market list goes in a few more transactions before it ([Long market lists](#long-market-lists)). You choose its settings once; they cannot be changed afterwards, by you or by us.

On the site it takes two screens. The first has every setting, each already at a value that works, so only the name is asked for: the kind of vault (a public vault with rules on-chain, or an API vault for people who trust you), the markets and limits of a public vault or the trading key and emergency stop of an API vault, your fee on profit and your deposit. The rest is under Customization, on sliders that say what each value does and how it changes your income; it starts with no entry fee, no close fee, no lock-up and no minimum share. A calculator under the settings shows step by step what you could earn in a year, for a return and an amount of depositors' money you choose. The second screen shows what will be locked for good, what you can change later, what it costs and what your wallet will ask. The draft is kept in your browser until the vault is created.

| Setting | Meaning |
|---|---|
| Name, symbol | Up to 48 and 12 characters. |
| Kind of vault | Public vault (rules on-chain) or API vault. See [Public vault or API vault](trading-modes.md). |
| Performance fee | Each depositor pays it on their own gain when they withdraw, as part of their shares. |
| Entry fee | Charged on deposits, 0 to 1%; stays in the vault for those already in. |
| Close fee | 0 to 1%, taken off each payment of a withdrawal on the paid part of the vault's positions at that moment (nothing when it holds none); it goes to the platform (FeeRouter). See [Fees](../how-it-works/fees.md). |
| Minimum leader share | The share of the vault you must keep, at most 90%. Deposits that would dilute you below it are refused. |
| Markets (public vault) | Validator-operated perps, spot pairs the platform allows and HIP-3 perps of dexes it allows. The list has no length limit. A new public vault is a draft: you can add markets to it until you start it, and from the start the list never changes (below). The vault can hold at most 30 markets and spot tokens at once, of them at most 8 spot tokens. |
| Exposure cap (public vault) | All perp positions together, in times the vault's value: 1x to 50x. At 50x there is no cap and the contract skips the check. Shown on the vault's card as its risk level. |
| Largest order (public vault) | One order's notional as a share of the vault, from 10% (so one order reaches Hyperliquid's 10 USD minimum at the 100 USDC minimum seed) to 100%. |
| Drawdown limit | How far the share price may fall below its daily checkpoint (or twice that below its highest daily checkpoint) and stay there for 10 minutes before anyone can stop the vault. The form calls it the emergency stop and offers off (the default) or 3% to 90%; the contract takes 3% to 100%, where 100% is off. |
| Lock-up | How long a depositor's shares stay locked after their latest deposit: they cannot be withdrawn until it ends. The form offers none (the default), 1, 2, 3, 6 or 12 hours, or 1, 2, 3, 5 or 7 days; the contract takes up to 7 days. |
| Liquidity buffer | Share of the vault's value that deposits leave as USDC on HyperEVM instead of sending it to the trading account, so withdrawals are paid in the same transaction. 0 to 20%. |
| Seed | Your first deposit, at least 100 USDC. |
| Referral code | Optional: the code of whoever sent you here (a link with `?ref=CODE` fills it in). Its owner earns 25% of the platform fees you pay, the creation fee and the trading fee, out of the platform's part; you pay the same with or without one. Your depositors' fees are not shared with them. Written into the vault for good. |

Every setting must stay within limits the factory enforces. The limits apply to new vaults only.

## Long market lists

A public vault is created as a draft, so its list can be longer than one transaction holds. A HyperEVM small block holds 3M gas and the site sends 30% more than its estimate. Each listed market costs about 38,000 gas for a perp, 86,000 for a spot pair and 29,000 for a HIP-3 perp (plus about 24,000 per HIP-3 dex), on top of about 1.08M for the vault itself and about 114,000 for a referral code (measured on the simulator for the current factory, `contracts/gas/creation.json`).

The site splits the list for you and shows the plan, its gas and its HYPE cost before you sign anything:

1. **Create the vault** with as many markets as fit the creation's block.
2. **Add the remaining markets** with `listMarkets(markets)`, in batches, each the most that fits a small block. Each batch is checked as the creation's list was, against the markets the platform allows at that moment; a market the platform removed meanwhile is named, and you can drop it and go on.
3. **Start the vault** with `start()`. It fixes the list for good and opens the vault to deposits and orders.

A list the creation holds is just the creation and the start, one after the other. A wallet that supports batched calls (EIP-5792) gets the batches in fewer prompts. Each step is read back from the chain, so a closed tab or a declined signature resumes from the vault's page or from "Continue" on the create page; "Start with what's listed now" starts the vault with the markets listed so far.

Only you can add markets, and only before you start the vault. Until `start()` nobody can deposit and you cannot trade (`NotStarted`), so nobody else is in the vault while its list can still change. The draft has no deadline and is not shown in Discover. To give up a draft, start it and stop it: the distribution pays your seed back, less HyperCore's 1 USDC account fee. Vaults of earlier factories have no drafts: their whole list went into the creation.

## Hyperliquid vault equity

A vault that tracks a Hyperliquid vault (HLP or another) cannot take that equity out until its lock-up ends (HLP: 4 days): the withdrawal queue and the stop's exit wait on it. Keep free margin on the perp account for the queue, or expect withdrawals to wait for the lock.

## What happens

1. The factory takes the creation fee in HYPE, clones the vault and initializes it with your settings.
2. The vault mints your seed shares and bridges the seed to its Hyperliquid account. Hyperliquid keeps 1 USDC to open the account.
3. A public vault waits for you to start it (`start()`, from the next block, once the seed has reached Hyperliquid): that activates it. An API vault (and a public vault of an earlier factory), from the next block, activates itself on its first call (a deposit, an order, a withdrawal): standard account mode, the platform's builder code and, in an API vault, your trading key. HyperCore's fee for the new account comes out of your seed, so the share price starts at exactly 1. If the account exists but is short of the seed by more than HyperCore's 1 USDC account fee, the seed is still on its way and activation waits (the call reverts with `NotActivated`). In an API vault the key works only after that, so the site asks for `activate()` as the last confirmation, as soon as the seed has arrived; anyone can call it, and it can also be done later from the vault's page. Creating the vault (after the USDC approval for the seed) is the only thing you must send.
4. The site opens the page of the vault you just made. It has the vault's picture to post, the signature that is left if there is one, your public profile and how it looks (see [Vault showcase](showcase.md)), and the way to the trading screen.
