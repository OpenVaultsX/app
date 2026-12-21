# Public vault or API vault

You pick the kind of vault when you create it. It cannot be changed later. The difference is who checks an order before it reaches Hyperliquid.

A public vault (rules on-chain) is the main kind: depositors do not have to trust the leader's trades. An API vault is only for people who already trust the leader, or for the leader's own money: its key can move money where the contract cannot see it.

In the contracts these are `TradingMode.Strict` (public vault) and `TradingMode.Agent` (API vault).

## Public vault (rules on-chain)

* No Hyperliquid key exists. Every order goes through `placeOrder`, and the contract checks it first:
  * the market is on the vault's list;
  * the price is within the vault's band around the oracle price;
  * the size is within the vault's cap, as a share of its value (reduce-only perp orders are not capped);
  * the vault's perp positions together, with this order, stay within 3x its value. Orders sent but not yet filled count too, and a resting order counts until it is cancelled. The terminal does that by itself with the trading key once an order it placed has left the book, filled or not.
* The order then goes to Hyperliquid through CoreWriter, a few seconds later.
* **HIP-3 markets** (builder-deployed perps) can be listed only on dexes the platform allows. Their deployer posts the oracle price, can halt a market and settle positions at its mark price, and sets funding and margin; the contract checks each order against both the mark and the oracle. How much of the vault goes to a HIP-3 dex is the leader's choice. A HIP-3 dex keeps its own USDC balance: move margin there in the terminal (`moveDexUsdc`) before trading.
* **Enable trading** in the terminal: one transaction (`setTrader`) lets a key generated in your browser call `placeOrder`, `cancelOrder` and `moveUsdc` for up to 180 days, and sends it 0.02 HYPE for gas. Orders then go without a wallet prompt. That key can do nothing else: no withdrawal, no transfer, no settings. Each order costs HyperEVM gas, at most about 450,000 gas: well under a cent at today's gas price, against Hyperliquid's own fee of about $0.45 on a $1,000 taker order. The terminal shows how many orders the key's HYPE still pays for.

## API vault

* A trading key is generated in your browser. Only its address goes on-chain: the vault registers it on Hyperliquid through CoreWriter.
* Orders go straight to Hyperliquid, as fast as trading there directly.
* Hyperliquid lets such a key trade and move money within the vault's account, including into the vault's own sub-accounts (confirmed live), into Earn and into other Hyperliquid vaults (see `recover()`). It cannot withdraw or send to another address. Hyperliquid has no way to limit what such a key may do.
* The contract does not see these orders.

## Compared

| | API vault | Public vault |
|---|---|---|
| Speed | Instant | A few seconds |
| Wallet prompts | None after setup | None after Enable trading |
| Extra cost per order | None | HyperEVM gas, a fraction of a cent |
| Can move money off the account (sub-accounts, Earn, other vaults) | Yes; only `recover()` and the site's warnings limit it | No |
| Who checks an order | Hyperliquid only | The contract, before sending |
| Markets | Any | Up to 6 markets: perps, allowed spot pairs and allowed HIP-3 perps chosen at creation; the list never changes |
| Leverage | Can be changed | Hyperliquid's default per position (CoreWriter cannot change it); all perp positions together at most 3x the vault's value |
| Trades at a bad price against oneself | Possible, limited by the leader's own share | Orders outside the price band are refused; a mark pushed on a thin market is not (see [Risks](../security/risks.md)) |

**Example.** A leader buys a thin coin 20% above the market from their own second account. In an API vault the order fills, and depositors' money moves to that account. In a public vault the contract rejects the order: the price is outside the band.
