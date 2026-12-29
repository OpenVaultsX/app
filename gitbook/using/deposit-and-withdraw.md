# Deposit and withdraw

Deposits and withdrawals are priced at once, at the live share price, as on Hyperliquid's own vaults.

A leader can set a lock-up of up to 7 days when creating the vault (`lockupSeconds`). Shares are then locked from your latest deposit: until the lock ends you can neither withdraw nor transfer them (`SharesLocked`). Each deposit restarts your lock. The vault page shows the lock-up.

| You want to | Your wallet asks for |
|---|---|
| Deposit, first time in this vault | A free permit signature (no gas), then the deposit transaction |
| Deposit again | The deposit transaction |
| Withdraw, the vault holds the USDC on HyperEVM | The withdrawal transaction; you are paid in it |
| Withdraw, the USDC is free on Hyperliquid | The withdrawal, and a few seconds later the payout, unless someone else's transaction paid you first |
| Withdraw more than the free USDC | The withdrawal, and the payout once the closes it started have freed the USDC |
| Withdraw from a public vault holding more than 8 markets | The withdrawal, then follow-up calls that send its closes, up to 8 per call (anyone can send them; the site asks you) |
| Withdraw while the vault's Hyperliquid account has no HYPE for the transfer back | The withdrawal; it then waits for gas (the site says so wherever it lists your withdrawals), and "Add HYPE and finish" sends the HYPE and, once confirmed, the payout call: two prompts |

Your amount is fixed in USDC when you withdraw; it no longer moves with the share price while it waits. The site shows each unpaid withdrawal's state (ready to pay, on its way from Hyperliquid, waiting for gas) on the vault page and at the top of your portfolio.

## Deposit

1. `deposit(assets, maxPrice)` takes your USDC; `depositWithPermit` does the same with an EIP-2612 permit instead of an approve transaction. `maxPrice` is the highest share price you accept (the site sets 1% above the price now); above it the deposit reverts.
2. In the same transaction:
   * The platform fee on deposits, if any, goes to the FeeRouter.
   * Your shares are minted at the live price for the rest, after the leader's entry fee (which stays in the vault for those already in). The price counts closing costs held back from earlier withdrawals, and in a public vault values each held perp at the side worse for you: longs at the higher of mark and oracle, shorts at the lower (`quotePrices()` shows it). If the vault has a lock-up, your shares are locked from now.
   * Your USDC first pays up to 3 withdrawals waiting for theirs, then goes to the vault's Hyperliquid account as margin, except the liquidity buffer the leader chose (`liquidityBufferBps`, up to 20% of the NAV), which stays on HyperEVM so withdrawals can be paid at once. While a withdrawal's closing cost is being measured, it stays on HyperEVM (counted in the NAV) and goes over later.

A deposit reverts if the vault was stopped, has nothing left or its share price is below 0.000001 USDC. It does not wait when a mark drifts from its oracle.

If the USDC contract ever refuses a payout to your address (it can block addresses), the vault keeps that USDC for you: `claimHeld(to)` sends it to any address you choose, and the withdrawals behind yours are paid as usual.

## Withdraw

1. `withdraw(shares, minAssets, markets)` burns your shares and fixes the amount at once, at the live price; in a public vault each held perp is valued at the side worse for you (longs at the lower of mark and oracle, shorts at the higher). It reverts while your shares are locked, within the platform's credit window (10 blocks by default) of your latest deposit, if the amount is below `minAssets`, and if it is below the platform's minimum withdrawal (10 USDC by default) without taking all your shares.
   * If the price is above the average price you paid per share, the leader's performance fee on your gain moves to the leader and the platform as part of those shares first; the rest is burned.
   * Every withdrawal closes its share of every position, whether free USDC pays it at once or not. Slices under Hyperliquid's 10 USD order minimum are skipped. You pay the leader's close fee on the slices sent; it stays in the vault. A token balance the vault cannot sell at all (whole lots worth less than that minimum, or the rest under one lot) is left out of your price: it stays with the holders who remain.
   * In a public vault the worst case of those closes (the vault's close slippage limit plus the platform's taker fee, 0.05% by default) is also held back, in full. The closes are measured over every call that sends them, and what they actually cost against the price at the time stays in the vault, up to the amount held back; the rest comes back to you as a second payout. Before the first close goes out, the vault waits for a quiet account (no close, transfer, leader order or deposit in flight within the credit window), at most four windows. Only one withdrawal is measured at a time, so yours may wait for another's, usually a few seconds. If the cost still cannot be measured (the leader traded, another close or a stop step ran, a funding hour began, an order filled partly, or a token was sent to the account meanwhile), one fixed estimate is kept from every withdrawer alike, the leader included: half of the amount held back, at most 5% of the withdrawal. `closeCost(id)` shows what is held. An API vault charges the close fee and the taker fee, no slippage.
2. The same call pays withdrawals, strictly in request order, while the vault holds the USDC on HyperEVM: up to 3 waiting before yours (1 when your withdrawal sends its whole closing round in this call). If yours is paid, the closes still go out.
3. The same call starts closing your share. A public vault closes its own markets: in this call when it holds at most 8 markets, otherwise in the next calls, up to 8 closes each. An API vault closes the listed `markets`. The call then asks Hyperliquid for the free USDC the queue needs (once per block, and not while a closing-cost measurement runs). It lands on HyperEVM in the next block.
4. `processWithdrawal(id, markets)` then pays you. **Anyone can call it**, not only you. It sends the next closes of an unfinished round, settles what was held back and pays the rest back, and asks Hyperliquid again; a later call pays. If USDC is still missing after the platform's retry delay (30 seconds by default) and the credit window after the vault's last close, the next call starts a new round sized to what is missing, at no extra charge, with the price limit widened by the vault's close slippage each round, up to the platform's cap (3% by default, 1% to 5%). `closeFor(id, markets)` sends just the closing part. Anyone can continue a round, also once the withdrawal is paid.

While you keep the vault page open, the site asks your wallet for the payout once it is due, unless the withdrawal was paid already.

If a withdrawal stays unpaid for a day, and neither HyperEVM nor free USDC on Hyperliquid can pay it and every one before it, anyone can [stop the vault](../how-it-works/emergency-stop.md).

`markets` matters only in an API vault: a list of perps with open positions, which the site fills in from the Hyperliquid API. It does not need to list every market at once: later calls can close the rest. A public vault closes its own markets and ignores the list.
