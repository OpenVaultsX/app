# Emergency stop

## When it can be triggered

* The leader closes the vault.
* The share price falls below its daily checkpoint by more than the vault's drawdown limit, or below the highest daily checkpoint by twice that limit (at most 90%), and stays there for 10 minutes (`PRICE_CONFIRM_DELAY`). Each `triggerEmergency` call that finds the price past the limit records a sighting. The vault stops on the call that comes 10 minutes after the first sighting, if no two sightings were more than 2.5 minutes apart (a quarter of the delay). After a longer gap nobody saw the price stay down, and the 10 minutes start again. A call or a deposit or withdrawal that finds the price back above the limit clears the record. A drawdown limit of 100% turns this case off; vaults created on the site have it off.
* A withdrawal has been unpaid for a day, it tried to close positions (or there were none to close), and neither the USDC on HyperEVM nor the free USDC on Hyperliquid can pay it and every withdrawal before it. A withdrawal that listed no markets while positions were open cannot stop the vault.
* In an API vault (Agent mode), `recover` finds money in a place only the API key could have put it (a Hyperliquid vault the leader does not track, staking, lending).

In the middle two cases anyone can call `triggerEmergency`. Outside these conditions it reverts.

## What it does

In the stopping transaction:

* The leader's trading key is replaced with a fresh address that nobody holds a key for and Hyperliquid has never seen, derived from the vault and a counter. No one can trade the account. Anyone can send the replacement again with `revokeAgent`, to another fresh address, if Hyperliquid dropped the first one.
* Deposits and new withdrawal requests are closed.
* The resting orders passed to `triggerEmergency` are cancelled (the site reads them from Hyperliquid).
* Every position is closed in full with reduce-only IOC orders: a public vault's own markets, an API vault's listed markets, tracked spot tokens and Hyperliquid vault balances. The price limit is 0.5% from the oracle and mark price.

After it:

* Whatever did not fill, anyone closes with `emergencyClose(markets)`, at most once a minute per market. The price limit widens by 0.5% an hour after the stop, up to 5%. The contract sizes and prices the orders, so no caller can sell the vault's positions into their own order at a discount.
* Anyone can sell a spot token the vault holds but does not count in its value with `sellUntrackedSpot(token, spotIndex)`: 25% of it per step on its own book, at least 1 minute apart per token, within the same price limit under the highest spot price seen for it. Whatever it fetches is a gain for the depositors.
* Anyone can cancel resting orders and bring USDC back from Hyperliquid.
* Withdrawals requested before the stop are paid at their fixed amounts.
* Once nothing above $10 is left open, anyone calls `distribute(maxHolders)`. The first calls bring the vault's USDC from Hyperliquid to HyperEVM. Then one call fixes the final price: the USDC on HyperEVM, less what earlier withdrawals are owed, divided by all shares. Each call then pays up to `maxHolders` holders at that price and burns their shares. Each holder pays the performance fee on their own gain, as in a withdrawal. The leader and the platform are paid the same way. A payout the USDC contract refuses is kept for its owner to claim with `claimHeld`. The site pays 25 holders per call.

Everyone is paid at the same price, the leader too, whoever calls first, so there is no delay for the leader. A stopped vault stays stopped.
