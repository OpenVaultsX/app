# Deposit and withdraw

Deposits and withdrawals are priced at once, at the live share price, as on Hyperliquid's own vaults.

A leader can set a lock-up of up to 7 days when creating the vault (`lockupSeconds`). Shares are then locked from your latest deposit: until the lock ends you can neither withdraw nor transfer them (`SharesLocked`). Each deposit restarts your lock. The vault page shows the lock-up.

| You want to | Your wallet asks for |
|---|---|
| Deposit, first time in this vault | A free permit signature (no gas), then the deposit transaction |
| Deposit again | The deposit transaction |
| Withdraw, the vault holds the USDC on HyperEVM | The withdrawal transaction; you are paid in it |
| Withdraw, the USDC is free on Hyperliquid | The withdrawal, and a few seconds later the payout, unless someone else's transaction paid you first |
| Withdraw more than the free USDC | The withdrawal, and a payout call once its closes have landed (about ten blocks later): it is paid for what filled; what did not fill is cancelled and those shares come back |
| Withdraw from a public vault holding more than 8 markets | The withdrawal, then follow-up calls that send its closes, up to 8 per call (anyone can send them; the site asks you), then the payout call |
| Withdraw while the vault's Hyperliquid account has no HYPE for the transfer back | The withdrawal; it then waits for gas (the site says so wherever it lists your withdrawals), and "Add HYPE and finish" sends the HYPE and, once confirmed, the payout call: two prompts |

Your amount is fixed in USDC when you withdraw; it no longer moves with the share price while it waits. Your closes get one attempt, at the band you chose: if they do not fill within it, the withdrawal is cancelled and your shares come back, uncharged. The site shows each unpaid withdrawal's state (closing, ready to pay, on its way from Hyperliquid, cancelled, waiting for gas) on the vault page and at the top of your portfolio.

## Deposit

1. `deposit(assets, maxPrice)` takes your USDC; `depositWithPermit` does the same with an EIP-2612 permit instead of an approve transaction. `maxPrice` is the highest share price you accept (the site sets 1% above the price now); above it the deposit reverts.
2. In the same transaction:
   * The platform fee on deposits, if any, goes to the FeeRouter.
   * Your shares are minted at the entry price for the rest, after the leader's entry fee (which stays in the vault for those already in). In a public vault the entry price values each held perp at the side worse for you: longs at the higher of mark and oracle, shorts at the lower (`quotePrices()` shows it). If the vault has a lock-up, your shares are locked from now.
   * Your USDC first pays up to 3 withdrawals waiting for theirs, then goes to the vault's Hyperliquid account as margin, except the liquidity buffer the leader chose (`liquidityBufferBps`, up to 20% of the NAV), which stays on HyperEVM so withdrawals can be paid at once. The vault sends USDC over at most once per credit window (about ten seconds): a deposit inside the window of an earlier one stays on HyperEVM, counted in the price, and goes over with the next deposit or the leader's `deployToCore`.

A deposit reverts if the vault was stopped, has nothing left or its share price is below 0.000001 USDC, and below the platform's minimum (10 USDC by default, the same as the minimum withdrawal). It does not wait when a mark drifts from its oracle.

If the USDC contract ever refuses a payout to your address (it can block addresses), the vault keeps that USDC for you: `claimHeld(to)` sends it to any address you choose, and the withdrawals behind yours are paid as usual.

## Withdraw

1. `withdraw(shares, minAssets, maxSlippageBps, markets)` burns your shares and fixes the amount at once, at the exit price: in a public vault each held perp is valued at the side worse for you (longs at the lower of mark and oracle, shorts at the higher), and a token balance the vault cannot sell at all (whole lots worth less than Hyperliquid's 10 USD minimum, or the rest under one lot) is left out of your price and stays with the holders who remain. It reverts while your shares are locked, within the platform's credit window (10 blocks by default) of your latest deposit, while another withdrawal's closing round is still going out (`NotReady`: send its next chunk with `processWithdrawal`, or wait a few seconds), if the amount is below `minAssets`, and if it is below the platform's minimum withdrawal (10 USDC by default) without taking all your shares.
   * If the price is above the average price you paid per share, the leader's performance fee on your gain is set aside as shares for the leader and the platform; the rest is burned. The fee's shares move when the withdrawal resolves (below); on a cancelled part they come back to you with the rest.
   * Every withdrawal closes its share of every position, whether free USDC pays it at once or not, with reduce-only orders at no worse than `maxSlippageBps` off the worse of mark and oracle: your choice, between 0.1% and 5% (the site's "Max slippage": Auto reads the order books for your share and adds room, or set it yourself). You pay one fixed closing charge, kept by the vault: your band plus the platform's taker fee (0.05% by default) plus the leader's close fee, on your share of every position and token. Slices under the 10 USD minimum are not sent but charged as if they were: the position stays with the others, paid for. The charge is shown before you sign; nothing is held back.
2. The same call pays withdrawals, strictly in request order, while the vault holds the USDC on HyperEVM: up to 3 waiting before yours (1 when your withdrawal sends its whole closing round in this call). If yours is paid, the closes still go out.
3. The same call starts closing your share, unless a request ahead of yours has closes out that are not read yet: closes go out in request order, one withdrawal's at a time, and yours go out with the next payout call once that one has settled (the site shows "Queued"). A public vault closes its own markets: in this call when it holds at most 8 markets, otherwise in the next calls, up to 8 closes each. An API vault closes the listed `markets` (sorted, at most 12, perps HyperCore knows; the site lists the largest). The call then asks Hyperliquid for the free USDC the queue needs (once per block). It lands on HyperEVM in the next block.
4. `processWithdrawal(id)` then finishes it. **Anyone can call it**, not only you. It sends the next chunk of a round still going out; once your closes have had the credit window to land (10 blocks by default) it reads what they did: filled in full, you are paid your fixed amount; not filled, the withdrawal is cancelled and your shares come back (nothing charged); filled in part, you are paid for that part and the rest comes back. Then it pays in order and asks Hyperliquid again for what is missing; a later call pays. There are no retry rounds: a withdrawal whose closes did not fill within your band is simply cancelled, and you decide whether to try again with a wider one.

While you keep the vault page open, the site asks your wallet for the payout once it is due, unless the withdrawal was paid already.

If a resolved withdrawal stays unpaid for a day, and neither HyperEVM nor free USDC on Hyperliquid can pay it and every one before it, anyone can [stop the vault](../how-it-works/emergency-stop.md). A withdrawal cancelled for its own band never counts as stuck.

`markets` matters only in an API vault: a sorted list of perps with open positions, which the site fills in from the Hyperliquid API (the ten largest). What is not listed stays with the vault and is charged as if closed. A public vault closes its own markets and ignores the list.
