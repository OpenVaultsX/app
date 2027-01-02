# Emergency stop

## When it can be triggered

- The leader closes the vault.
- The share price falls below its daily checkpoint by more than the vault's drawdown limit, or below the highest daily checkpoint by twice that limit (at most 90%), and stays there for 10 minutes (`PRICE_CONFIRM_DELAY`). Each `triggerEmergency` call that finds the price past the limit records a sighting. The vault stops on the call that comes 10 minutes after the first sighting, if no two sightings were more than 2.5 minutes apart (a quarter of the delay). After a longer gap nobody saw the price stay down, and the 10 minutes start again. Two calls that find the price back above the limit, at least the platform's credit window apart (`coreCreditBlocks`, 10 blocks by default), clear the record; one moment above it does not. The daily checkpoint does not move while a drawdown is being confirmed. A drawdown limit of 100% turns this case off; the create form starts with it off and offers 3% to 90%.
- The withdrawal at the head of the queue has waited a day with shares unpaid, and neither the USDC on HyperEVM nor the free USDC on Hyperliquid can pay them (or the vault is worth nothing at a leaver's price). A fee alone never stops a vault.
- In an API vault (Agent mode), `recover` finds money in a place only the API key could have put it (a Hyperliquid vault the leader does not track, staking, lending).

In the middle two cases anyone can call `triggerEmergency`. Outside these conditions it reverts.

## What it does

In the stopping transaction:

- The leader's trading key is replaced with a fresh address that nobody holds a key for and Hyperliquid has never seen, derived from the vault, a counter and the last block hash; an address already used is skipped, so nobody can take it in advance and make the stop fail. No one can trade the account. Anyone can send the replacement again with `revokeAgent`, to another fresh address, if Hyperliquid dropped the first one.
- Deposits and new withdrawal requests are closed. The leader can no longer add dexes, spot tokens or Hyperliquid vaults to the vault's value.
- The resting orders passed to `triggerEmergency` are cancelled (the site reads them from Hyperliquid).
- Every position is closed in full with reduce-only IOC orders: a public vault's own markets (up to 8 per call; `emergencyClose` sends the rest), an API vault's listed markets, tracked spot tokens and Hyperliquid vault balances. The price limit is 0.5% from the oracle and mark price.

After it:

- Whatever did not fill, anyone closes with `emergencyClose(markets)`, at most once a minute per market (a public vault up to 8 markets per call). In a public vault a listed perp named in the call that holds a position the contract stopped reading (an order that filled after its market was pruned) is counted again and closed in the same step. The price limit widens by 0.5% an hour after the stop, up to 5%. The contract sizes and prices the orders, so no caller can sell the vault's positions into their own order at a discount. From a day after the stop these closes are priced off the mark alone, so a position whose oracle kept its closes from filling can still be sold.
- Anyone can sell a spot token the vault holds but does not count in its value with `sellUntrackedSpot(token, spotIndex)`: 25% of it per step on its own book, at least 1 minute apart per token, within the same price limit under the highest spot price seen for it. That price is lowered 1% at each sale priced under it, so after a real fall the sales reach the book again within a few steps, while a book pushed down for a moment still cannot buy the token cheap. Whatever it fetches is a gain for the depositors. From a day after the stop it sells tracked spot tokens the same way.
- Anyone can cancel resting orders and bring USDC back from Hyperliquid.
- Shares still waiting in the withdrawal queue are paid with the distribution below, as any holder's: they are in their owner's balance.
- Once nothing above $10 is left open, anyone calls `distribute(maxHolders)`. Tracked spot tokens are waited for at most 7 days after the stop: a token no order can sell does not hold up the USDC, and what a later sale of it fetches is paid in a later round. It pays in rounds. A round asks Hyperliquid for the vault's free USDC and shares the USDC already on HyperEVM that nobody is owed (payouts held for their owners stay theirs) over all shares; each call pays up to `maxHolders` holders their part. Shares are not burned: USDC that reaches HyperEVM later (freed orders, a Hyperliquid vault's lock ending, spot sales) is paid in the next round once the last one has gone through every holder, if it is at least $10. Each holder pays the performance fee on their own gain, as in a withdrawal. The leader and the platform are paid the same way. A payout the USDC contract refuses is kept for its owner to claim with `claimHeld`. The site pays 25 holders per call.

Every share is paid the same amount in each round, the leader's too, whoever calls first, so there is no delay for the leader. A stopped vault stays stopped.
