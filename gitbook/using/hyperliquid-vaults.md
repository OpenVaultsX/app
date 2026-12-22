# Hyperliquid's own vaults

You can put USDC from HyperEVM into Hyperliquid's native vaults, such as HLP or a leader's vault, through OpenVaults.

* On your first deposit, a personal `VaultAccount` contract is created for you. It has its own Hyperliquid account.
* Your money goes from it into the vault you picked: later deposits at once, the first one from the next block (one more confirmation, `investPending`). Hyperliquid's lock-up applies as usual.
* Only you can withdraw, and only to your wallet. A withdrawal takes three confirmations: out of the vault (`withdraw`); a few seconds later, when Hyperliquid has run it, on to HyperEVM (`collect`); then to your wallet (`claim`, which anyone may send). The site asks for each one in turn.
* Hyperliquid keeps 1 USDC once, when the account is opened.
* A platform fee on deposits may apply; it is shown before you confirm.
