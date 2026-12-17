# Guarantees

| Guarantee | How the code enforces it |
|---|---|
| The leader can trade, not withdraw | The leader's API key is registered by the vault through CoreWriter, and Hyperliquid lets such keys trade but not withdraw or send to another address. USDC leaves only through `withdraw` and `processWithdrawal`. |
| No one can change a vault once it exists | Each vault is an EIP-1167 clone with no owner role, no admin functions and no upgrade path. Fees and limits are set once, in `initialize`. |
| Withdrawals need no one's approval | `withdraw` burns your shares and fixes the amount at the live price. It pays you in the same transaction when the vault holds the USDC on HyperEVM; otherwise it starts closing your share of positions if free USDC cannot pay it and asks Hyperliquid for the USDC, and anyone can call `processWithdrawal` a block later to pay it. A later deposit by anyone also pays waiting withdrawals. Anyone can stop the vault if a withdrawal stays unpaid for a day and the vault cannot pay it from free USDC. Two waits apply: 10 blocks after your latest deposit, and in a public vault while a perp it holds has a mark more than 1% from its oracle price. |
| A deposit cannot dilute holders | Shares are minted at the live share price, after any performance fee due is taken, with closing costs held back from earlier withdrawals counted in it; the leader's entry fee stays in the vault for the holders already in. Tested as an invariant. |
| Withdrawals are paid in order | Each withdrawal's amount is fixed when it is made and paid strictly in request order. Tested as an invariant. |
| The platform cannot touch vault money | The platform owns the factories and FeeRouter only. Factory settings never reach an existing vault. Tested as an invariant. |

Each of these is checked by the tests listed in [Tests and invariants](tests.md).
