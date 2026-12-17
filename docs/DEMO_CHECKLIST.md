# Trying the demo

The demo runs the real contracts on a private chain with a simulated HyperCore. All money is test money.

- Site: [openvaultsx.github.io/app](https://openvaultsx.github.io/app/)
- Chain: RPC `https://openvaults.io/rpc`, chain id `31337`, currency `HYPE`
- Any wallet works. A fresh account is fine and is the safest choice: never import a key that holds real funds.
- When the contracts change, the demo is recreated from block 0. Vaults, deposits and history made on the old chain
  disappear, and the wallet may need its activity cleared (MetaMask: Settings → Advanced → Clear activity and nonce
  data).

## What is real and what is simulated

| Part                                   | On the demo                                                                                                                                |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Vault contracts, factory, fees         | The same code as for mainnet                                                                                                               |
| Prices                                 | Follow Hyperliquid mainnet, refreshed every few seconds                                                                                    |
| Perps                                  | Every perp of Hyperliquid's main dex, filled at the mark price; limit orders rest until the price reaches them; liquidation at maintenance |
| Spot                                   | HYPE, UBTC, UETH, USOL against USDC, filled at the pair's price with a 0.07% fee                                                           |
| HIP-3 perps                            | Listed in the market picker, not tradable yet                                                                                              |
| Hyperliquid's vaults (HLP, a leader's) | Deposits, lock-up (HLP 4 days, others 1 day) and withdrawals work; the balance does not follow the vault's trading                         |
| Funding, order book depth              | Not simulated                                                                                                                              |

What you can create: vaults of either mode, trading the markets above. You cannot list new tokens, spot pairs or
HIP-3 markets on the demo.

## Checklist

Each line: what to do, then what should happen.

**Setup**

1. Add the chain to the wallet and connect. The header shows "Local devnet".
2. Press "Get 10k USDC + 100 HYPE". The wallet balance shows both after a few seconds.

**A public vault (every order checked on-chain)**

3. Create vault → Public, pick up to 6 markets, for example HYPE-PERP, BTC-PERP and HYPE/USDC. Creation costs 0.0015
   HYPE plus your first deposit.
4. Activate it on the vault page. The share price starts at 1.00.
5. Open the terminal from the vault page. Move some USDC to spot, buy HYPE spot, open a small HYPE perp long.
   - Positions lists spot tokens first, then perps.
   - Trade history shows Buy and Sell for spot, Open Long and Close Long for perps, with prices in dollars.
6. Try an order larger than 3x the vault's value, or a limit price more than 1% from the oracle. The contract refuses
   both.

**A depositor (use a second wallet)**

7. Deposit into the vault. The platform fee is 0.01% of the deposit; shares are minted at the current share price.
8. Withdraw right after depositing. The contract makes it wait about 10 blocks, then it goes through.
9. Withdraw half. Half of every position is closed and the USDC arrives in the wallet.

**Stop**

10. As the leader, stop the vault. Every position closes, new deposits are refused, and every holder is paid the same
    amount per share.

**An API vault**

11. Create vault → API, with a trading key ("Generate in browser" makes one). Trade from the terminal with that key:
    orders go through without a wallet signature each time.

**Hyperliquid's own vaults**

12. In the vault list, under "HLP and Hyperliquid vaults", deposit into HLP. A second deposit into the same vault goes in at once.
13. Try to withdraw before the lock-up ends. The contract refuses it and the site shows the date it ends.

Something different from the expected result: open an issue at
[github.com/OpenVaultsX/app/issues](https://github.com/OpenVaultsX/app/issues) with the vault address and a screenshot.
