# Risks

* **Trading losses.** A leader can lose money. Past results say nothing certain about the future. Vaults created on the site have no drawdown stop: a fall is limited only by what the leader trades.
* **A dishonest leader of an API vault.** The leader could trade on purpose against an account they own, on a thin market, at a bad price. The contract cannot see those orders. The leader's own share in the vault limits the damage.
* **A dishonest leader of a public vault.** In a public vault the leader can still trade against the vault from another account on a thin listed market, within the vault's price band, so check which markets a vault lists before you deposit.
* **Smart contract bugs.** The code is covered by unit, fuzz and invariant tests but has not had an external audit yet.
* **Hyperliquid.** Everything runs on HyperEVM and HyperCore. If either halts, deposits and withdrawals wait too.
* **Closing positions on withdrawal.** When free margin is short, your share of positions is closed at market, within the vault's slippage limit. On a thin market the price can be worse than the mark; in a public vault you pay that actual cost, in an API vault the vault does.
* **Lock-up.** In a vault with a lock-up, your shares cannot be withdrawn until it ends, up to 7 days after your latest deposit.
* **Hyperliquid's own vaults.** Deposits through `VaultAccount` follow that vault's rules, including its lock-up.
