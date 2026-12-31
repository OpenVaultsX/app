# Deposit and withdraw

Deposits and withdrawals are priced at once, at the live share price, as on Hyperliquid's own vaults.

A leader can set a lock-up when creating the vault (`lockupSeconds`, at most 7 days; the create form offers 1, 2, 3, 6 or 12 hours or 1, 2, 3, 5 or 7 days). Shares are then locked from your latest deposit: until the lock ends you cannot withdraw them (`SharesLocked`). Shares can never be transferred. Each deposit restarts your lock. The vault page shows the lock-up.

A public vault of the current factory opens to deposits only once its leader has started it (see [Create a vault](../leaders/create-a-vault.md#long-market-lists)). Until then its page says "Draft: deposits open after the leader starts it" instead of showing the deposit form, and a deposit sent anyway reverts (`NotStarted`). Drafts are not listed in Discover.

| You want to | Your wallet asks for |
|---|---|
| Deposit, first time in this vault | A free permit signature (no gas), then the deposit transaction |
| Deposit again | The deposit transaction |
| Withdraw, the vault holds the USDC on HyperEVM | The withdrawal transaction; you are paid in it |
| Withdraw, the USDC is free on Hyperliquid | The withdrawal, and a few seconds later the payout, unless someone else's transaction paid you first |
| Withdraw more than the free USDC | The withdrawal, and a payout call once the vault's closing round has landed (about ten blocks later); you may be paid in several parts, each at the price of the moment it is paid |
| Withdraw from a public vault holding more than 8 markets | The withdrawal, then follow-up calls that send the closing round, up to 8 markets per call (anyone can send them; the site asks you), then the payout call |
| Withdraw while the vault's Hyperliquid account has no HYPE for the transfer back | The withdrawal; it then waits for gas (the site says so wherever it lists your withdrawals), and "Add HYPE and finish" sends the HYPE and, once confirmed, the payout call: two prompts |

Your shares join a queue when you withdraw and are paid at the share price of the moment they are paid, less the platform's close fee on their part of the vault's positions: while they wait they are still yours, so a fall or a rise of the vault meanwhile is yours as any holder's. The site shows the amount at today's price when you sign ("If cash is not available at once, the rest is paid at the price when it is"; a part paid after positions were closed for it also pays a small round fee to the vault), and each unpaid withdrawal's state (shares waiting, paid so far, place in the queue; ready to pay, on its way from Hyperliquid, waiting for gas) on the vault page and at the top of your portfolio.

## Deposit

1. `deposit(assets, maxPrice)` takes your USDC; `depositWithPermit` does the same with an EIP-2612 permit instead of an approve transaction. `maxPrice` is the highest share price you accept (the site sets 1% above the price now); above it the deposit reverts.
2. In the same transaction:
   * The platform fee on deposits, if any, goes to the FeeRouter.
   * Your shares are minted at the entry price for the rest, after the leader's entry fee (which stays in the vault for those already in). In a public vault the entry price values each held perp at the side worse for you: longs at the higher of mark and oracle, shorts at the lower (`quotePrices()` shows it). If the vault has a lock-up, your shares are locked from now.
   * Your USDC first pays up to 2 withdrawals waiting for theirs, then goes to the vault's Hyperliquid account as margin, except the liquidity buffer the leader chose (`liquidityBufferBps`, up to 20% of the NAV), which stays on HyperEVM so withdrawals can be paid at once. The vault sends USDC over at most once per credit window (about ten seconds): a deposit inside the window of an earlier one stays on HyperEVM, counted in the price, and goes over with the next deposit or the leader's `deployToCore`.

A deposit reverts if the vault was stopped, is a draft not started yet, has nothing left or its share price is below 0.000001 USDC, and below the platform's minimum (10 USDC by default, the same as the minimum withdrawal). It does not wait when a mark drifts from its oracle.

If the USDC contract ever refuses a payout to your address (it can block addresses), the vault keeps that USDC for you: `claimHeld(to)` sends it to any address you choose, and the withdrawals behind yours are paid as usual.

## Withdraw

1. `withdraw(shares, minAssets, markets)` locks your shares in the queue: they stay in your balance (you cannot withdraw them again) and in the vault's supply until they are paid. Nothing is fixed at the request. It reverts while your shares are locked up, within the platform's credit window (10 blocks by default) of your latest deposit, for more shares than you hold free of the queue, and if the request is below the platform's minimum withdrawal (10 USDC by default) without taking all your free shares; the leader cannot queue below the vault's minimum leader share.
   * Two fees come off each payment, on its part of the vault's positions and tracked tokens at that moment: the platform's close fee (the vault's close fee, at most 1%; nothing when the vault holds no positions) and, when a closing round went out for your request (in your own transaction or later), a small round fee the vault keeps for the holders who stay (Hyperliquid's taker fee, 0.05% by default, on that part, for their part of the shares). Nothing is read back from the fills: what the rounds' closes cost or earn is every holder's pro rata, your waiting shares included.
2. The same call pays the queue, strictly in request order, while the vault holds the USDC on HyperEVM: up to 3 waiting before yours (1 when a closing round goes out in this call), then yours, as many shares as the USDC covers. Each payment is at the exit price of the call that pays (in a public vault each held perp valued at the side worse for you: longs at the lower of mark and oracle, shorts at the higher; a token balance the vault cannot sell at all left out), less the fees above; if the price is above the average price you paid per share, the leader's performance fee on the gain of the shares paid is paid as shares to the leader and the platform in the same call; the rest is burned. `minAssets` applies when your whole request is paid in this call (it reverts under it); shares that wait are paid at the price of the moment they are paid, with no floor. A request cannot be cancelled.
3. When the queue needs more than the free USDC, the same call sends a closing round: reduce-only orders for the fraction of every position the shortfall (plus 0.5%) is of what closing everything would free, each within its market's band. A slice under Hyperliquid's 10 USD order minimum is grown to 10 USD only until the round's orders are estimated to cover the shortfall; the rest waits for a later round. Spot token balances too small to sell (under the 10 USD minimum) are left out of the exit price: they stay with the holders who remain. A public vault closes its own markets (in this call when it holds at most 8, otherwise in the next calls, up to 8 per call); an API vault closes the listed `markets` (sorted, at most 10, perps HyperCore knows; the site lists the largest). The call then asks Hyperliquid for the free USDC the queue needs (once per block). It lands on HyperEVM in the next block.
4. `processWithdrawal(id, markets)` then goes on. **Anyone can call it**, not only you. It prices the vault and pays in order, sends the next closing round when the queue is still short and the last one's orders have landed (about ten blocks), and asks Hyperliquid again for what is missing; a later call pays the rest. In an API vault the round reduces the `markets` the caller lists (the site lists the vault's open positions, largest first, at most 10); a call whose list holds no position is refused while a round is due. In a public vault with many markets a call that sends a chunk of closes pays nothing (the two do not fit a small block together); the next call does. A round that did not fill changes nothing for you: the next one closes again.

While you keep the vault page open, the site asks your wallet for the payout once it is due, unless the withdrawal was paid already.

If a withdrawal stays unpaid for a day, and neither HyperEVM nor free USDC on Hyperliquid can pay it and every one before it, anyone can [stop the vault](../how-it-works/emergency-stop.md).

`markets` matters only in an API vault: a sorted list of perps with open positions, which the site fills in from the Hyperliquid API (the ten largest). The closing round leaves the other positions alone; they wait for a later call's list, and nothing is charged for them. A public vault closes its own markets and ignores the list.
