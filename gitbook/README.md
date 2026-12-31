# Overview

OpenVaults lets anyone run a trading vault on Hyperliquid whose rules are set in a contract, without opening a Hyperliquid vault of their own.

Each vault is a contract on HyperEVM that owns its own Hyperliquid account, at the same address. A trader, the leader, trades that account. Depositors hold the vault's shares. They cannot be transferred: only a deposit mints them and only a withdrawal burns them. Money leaves the account only through the contract, and only to depositors, in proportion to their shares.

| Guarantee                                | How                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The leader can trade, not withdraw       | The leader's key can trade and move money within the vault's own account, but cannot withdraw or send to another address. USDC leaves through `withdraw` and `processWithdrawal`.                                                                                                                            |
| No one can change a vault once it exists | Vaults have no owner, no admin functions and no upgrade path. This includes us. The one exception: six operational parameters, such as the minimum withdrawal, are read live from the factory, and the platform can tune them only within bounds written in its code ([Guarantees](security/guarantees.md)). |
| Withdrawals need no one's approval       | Your shares join a queue when you withdraw and are paid at the share price of the moment they are paid, less the platform's close fee on their part of the positions. If the vault cannot pay them in the same transaction, anyone can complete the payout.                                                  |

## Where to start

- Depositing: [Deposit and withdraw](using/deposit-and-withdraw.md)
- Running a vault: [Create a vault](leaders/create-a-vault.md)
- Checking the code: [Guarantees](security/guarantees.md) and the [contract reference](reference/contracts/README.md)

{% hint style="warning" %}
The contracts have not had an external audit yet. Read [Risks](security/risks.md) before depositing.
{% endhint %}
