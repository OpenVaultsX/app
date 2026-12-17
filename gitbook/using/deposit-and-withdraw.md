# Deposit and withdraw

Deposits and withdrawals are priced at once, at the live share price, as on Hyperliquid's own vaults.

A leader can set a lock-up of up to 7 days when creating the vault (`lockupSeconds`). Shares are then locked from your latest deposit: until the lock ends you can neither withdraw nor transfer them (`SharesLocked`). Each deposit restarts your lock. The vault page shows the lock-up.

| You want to | Your wallet asks for |
|---|---|
| Deposit, first time in this vault | A free permit signature (no gas), then the deposit transaction |
| Deposit again | The deposit transaction |
| Withdraw, the vault holds the USDC on HyperEVM | The withdrawal transaction; you are paid in it |
| Withdraw, the USDC is free on Hyperliquid | The withdrawal, and a few seconds later the payout, unless someone else's transaction paid you first |
| Withdraw more than free USDC or 10% of your position | The withdrawal, which starts closing your share, and the payout once the closes have freed the USDC |

## Deposit

1. `deposit(assets, maxPrice)` takes your USDC; `depositWithPermit` does the same with an EIP-2612 permit instead of an approve transaction. `maxPrice` is the highest share price you accept (the site sets 1% above the price now); above it the deposit reverts.
2. In the same transaction:
   * The platform fee on deposits, if any, goes to the FeeRouter.
   * Your shares are minted at the live price for the rest, after the leader's entry fee (which stays in the vault for those already in). The price counts closing costs held back from earlier withdrawals. If the vault has a lock-up, your shares are locked from now.
   * Your USDC first pays a few withdrawals waiting for theirs, then goes to the vault's Hyperliquid account as margin, except the liquidity buffer the leader chose (`liquidityBufferBps`, up to 20% of the NAV), which stays on HyperEVM so withdrawals can be paid at once.

A deposit reverts if the vault was stopped, has nothing left or its share price is below 0.000001 USDC, and in a public vault while a perp it holds has a mark price more than 1% from its oracle price.

If the USDC contract ever refuses a payout to your address (it can block addresses), the vault keeps that USDC for you: `claimHeld(to)` sends it to any address you choose, and the withdrawals behind yours are paid as usual.

## Withdraw

1. `withdraw(shares, minAssets, markets)` burns your shares and fixes the amount at once, at the live price. It reverts while your shares are locked, within 10 blocks of your latest deposit, in a public vault while a perp it holds has a mark price more than 1% from its oracle price, and if the amount is below `minAssets`.
   * If the price is above the average price you paid per share, the leader's performance fee on your gain moves to the leader and the platform as part of those shares first; the rest is burned.
   * If the vault's free USDC (on HyperEVM, plus free USDC on Hyperliquid, minus what earlier withdrawals are owed) covers the amount, and together with your other withdrawals today that closed nothing it is no more than 10% of your position, nothing is closed. The 10% is yours alone: nobody else's withdrawals use it up. The leader's withdrawals always close their share.
   * Otherwise your share of every position is to be closed, and you pay the leader's close fee on your share of the notional; it stays in the vault. In a public vault the worst case of the closing (the vault's close slippage limit plus a 0.05% taker fee) is also held back. What the closes actually cost against the price when you withdrew stays in the vault; the rest comes back to you as a second payout. The cost is measured only when nothing else moved the vault's account meanwhile (no order of the leader's, no other closes, no transfer or deposit, no funding hour); otherwise all of it is kept, except when the leader's orders were the cause and you are not the leader: then nothing is kept. An API vault charges the close fee and a 0.05% taker fee, no slippage.
2. The same call pays withdrawals, strictly in request order, while the vault holds the USDC on HyperEVM. If yours is paid, you are done.
3. If not, the same call starts closing your share (a public vault's own markets; in an API vault the listed `markets`) when it must, and asks Hyperliquid for the free USDC the queue needs (once per block). It lands on HyperEVM in the next block.
4. `processWithdrawal(id, markets)` then pays you. **Anyone can call it**, not only you. If USDC is still missing, it closes what free USDC can no longer cover and asks Hyperliquid again; a later call pays. If USDC is still missing 30 seconds after a round, the next call starts a new round sized to what is missing, at no extra charge, with the price limit widened by the vault's close slippage each round (at most 3%). It also settles what was held back for closing and pays it back. `closeFor(id, markets)` sends just the closing part.

While you keep the vault page open, the site asks your wallet for the payout once it is due, unless the withdrawal was paid already.

If a withdrawal stays unpaid for a day, and neither HyperEVM nor free USDC on Hyperliquid can pay it and every one before it, anyone can [stop the vault](../how-it-works/emergency-stop.md).

`markets` is a list of perps with open positions. The site fills it in from the Hyperliquid API. It does not need to list every market at once: later calls can close the rest.
