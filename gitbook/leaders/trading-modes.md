# Public vault or API vault

You pick the kind of vault when you create it. It cannot be changed later. The difference is who checks an order before it reaches Hyperliquid.

A public vault (rules on-chain) is the main kind: depositors do not have to trust the leader's trades. An API vault is only for people who already trust the leader, or for the leader's own money: its key can move money where the contract cannot see it.

In the contracts these are `TradingMode.Strict` (public vault) and `TradingMode.Agent` (API vault).

## Public vault (rules on-chain)

- No Hyperliquid key exists. Every order goes through `placeOrder`, and the contract checks it first:
  - the market is on the vault's list;
  - the price is within the vault's band around the oracle price;
  - the size is within the vault's cap, as a share of its value (reduce-only perp orders are not capped);
  - the vault's perp positions together, with this order, stay within the exposure cap the leader set at creation (1x to 50x its value; at 50x the check is skipped). Orders sent but not yet filled count too, and a resting opening order counts until `cancelOrder` releases it. A cancel releases it only once the order is 30 blocks and 30 seconds old: an earlier cancel is sent to Hyperliquid, but the order stays counted until a later cancel. The terminal sends that later cancel by itself with the trading key;
  - an order that may open a position or buy a token would not make the vault hold more than 30 markets and spot tokens at once (`TooManyOpen`), nor more than 8 spot tokens (`TooMany`: sell one first);
  - a client order id is never used twice.
- **Markets held now.** The contract reads only the markets the vault holds: a perp joins on its first order that may open a position, a spot token on its first buy, a HIP-3 dex when USDC moves to it. Anyone can `prune` a market that holds nothing (no position, a token worth under 10 USD), has no counted resting order and had no opening order or cancel in the last 30 blocks; for a token, no USDC or token may be on hold either. That frees a slot and gas. If an order still fills after its market was pruned, anyone can count it again with `reactivate(asset)`, also past 30 held and after a stop (a token past 30 only when it is worth at least 1% of the vault, and never past 32 markets and tokens read in all); until then withdrawals and the stop do not close it. The vault page shows such a market with a button.
- The order then goes to Hyperliquid through CoreWriter, a few seconds later.
- **HIP-3 markets** (builder-deployed perps) can be listed only on dexes the platform allows. Their deployer posts the oracle price, can halt a market and settle positions at its mark price, and sets funding and margin; the contract checks each order against both the mark and the oracle. How much of the vault goes to a HIP-3 dex is the leader's choice. A HIP-3 dex keeps its own USDC balance: move margin there in the terminal (`moveDexUsdc`) before trading.
- **Enable trading** in the terminal: one transaction (`setTrader`) lets a key generated in your browser call `placeOrder`, `cancelOrder` and `moveUsdc` for up to the platform's key validity limit (180 days by default; the platform may set 1 to 180, and a key already set keeps its expiry), and sends it 0.02 HYPE for gas. Orders then go without a wallet prompt. That key can do nothing else: no withdrawal, no transfer, no settings. Each order costs HyperEVM gas, at most about 450,000 gas: well under a cent at today's gas price, against Hyperliquid's own fee of about $0.45 on a $1,000 taker order. The terminal shows how many orders the key's HYPE still pays for.

## API vault

- A trading key is generated in your browser. Only its address goes on-chain: the vault registers it on Hyperliquid through CoreWriter.
- Orders go straight to Hyperliquid, as fast as trading there directly.
- Hyperliquid lets such a key trade and move money within the vault's account, including into the vault's own sub-accounts (confirmed live), into Earn and into other Hyperliquid vaults (see `recover()`). It cannot withdraw or send to another address. Hyperliquid has no way to limit what such a key may do.
- The contract does not see these orders.

## Compared

|                                                                   | API vault                                                                    | Public vault                                                                                                                                                                                                                     |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Speed                                                             | Instant                                                                      | A few seconds                                                                                                                                                                                                                    |
| Wallet prompts                                                    | None after setup                                                             | None after Enable trading                                                                                                                                                                                                        |
| Extra cost per order                                              | None                                                                         | HyperEVM gas, a fraction of a cent                                                                                                                                                                                               |
| Can move money off the account (sub-accounts, Earn, other vaults) | Yes; only `recover()` limits it (the site shows no warning for an API vault) | No                                                                                                                                                                                                                               |
| Who checks an order                                               | Hyperliquid only                                                             | The contract, before sending                                                                                                                                                                                                     |
| Markets                                                           | Any                                                                          | Perps, allowed spot pairs and allowed HIP-3 perps, any number, listed while the vault is a draft and fixed for good at its start; at most 30 held at once, of them at most 8 spot tokens                                         |
| Leverage                                                          | Can be changed                                                               | Hyperliquid's default per position (CoreWriter cannot change it); all perp positions together within the exposure cap the leader set, 1x to 50x the vault's value (50x means no cap)                                             |
| Trades at a bad price against oneself                             | Possible, limited by the leader's own share                                  | Orders outside the price band are refused; a mark pushed on a thin market is not, but deposits and withdrawals are priced at the side of mark and oracle worse for the person trading shares (see [Risks](../security/risks.md)) |

**Example.** A leader buys a thin coin 20% above the market from their own second account. In an API vault the order fills, and depositors' money moves to that account. In a public vault the contract rejects the order: the price is outside the band.
