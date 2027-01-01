# Performance fee: options and the choice

How the leader's cut of profit is charged. Hyperliquid's own vaults are the reference (knowledge V1); their docs give
only a worked example ("You withdraw 200 USDC (10%) less 10 USDC (10% profit share to the leader)") and say nothing
about partial withdrawals, losses or where the fee goes. Everything past that example is our design, listed here so
the choice is not made from memory.

## Options

| | How | Problems |
|---|---|---|
| A | One vault-wide high-water mark; fee minted to the leader as soon as the price is above it | The leader pumps a thin market for one block and keeps the fee shares after it falls back. A newcomer pays for gains made before they joined. After a drawdown, newcomers ride back up to the mark free |
| B | A, but the higher price must hold 10 minutes (what we had) | A timer (rejected, see `feedback_no_timers`). Leaving within the 10 minutes skips the fee on one's gain; joining within them pays for others' gain. A pump that holds 10 minutes still pays. Free ride after a drawdown stays |
| C | Equalisation or series accounting (hedge-fund style) | Exact, but heavy per-holder state and gas, hard to explain; no benefit over D/E for a vault where everyone withdraws at will |
| D | Per holder: each holder's average entry price; at withdrawal performanceFeeBps of their own gain above it moves to the leader and the platform as shares. Transfers carry the sender's entry price, averaged into the receiver's | See below: a transfer can net one holder's loss against another's gain, and a transfer to the leader (who pays no fee) skips the fee |
| E | D, but a transfer to another address is a withdrawal for fee purposes: the sender pays the fee on the moved shares' gain, and the receiver's entry for them is the price now | A holder in a loss who transfers loses that loss for fee purposes (the receiver pays on the recovery). Transfers in profit cost the fee |
| F | D with shares that cannot be transferred (as on Hyperliquid, where vault equity is not a token) | No transfers at all: no secondary use of shares (collateral, OTC). The leader's minimum-share rule and FeeRouter redemptions are unaffected |

## Ways to abuse D, and whether E or F closes them

| Abuse | D | E | F |
|---|---|---|---|
| Leader harvests a short spike (pump, take fee, price falls back) | closed: the fee is taken only when a depositor leaves, at a price they also get | closed | closed |
| Leave inside a confirmation window to skip the fee | closed: no window | closed | closed |
| Pay for gains made before joining | closed: one's own gain only | closed | closed |
| Move shares to a fresh address to reset the entry price | closed: the entry travels with them | closed: the fee is paid at the move | closed |
| Net a loss against someone else's gain: Bob, underwater, gives his shares to Alice, who is in profit, and her average entry rises | **open** | closed: the move resets the receiver's entry to the price now | closed |
| Give shares to the leader (pays no fee), who withdraws them and hands back the USDC: the platform loses its cut of the fee | **open** | closed | closed |
| Split a withdrawal to round the fee down | under one share unit per withdrawal, and MIN_WITHDRAWAL bounds the count | same | same |
| Deposit at a pushed-down price for a low entry | not a fee problem: the same entry-at-a-manipulated-price risk as any deposit (knowledge V4, M3) | same | same |

## Open points either way

- The share price shown is before the fees depositors will pay on leaving; the site must show a holder's value after
  their fee.
- The fee is still charged after an emergency stop, as before. Dropping it after a stop caused by the leader
  (drawdown, overdue withdrawal) is possible but not decided.
- The leader and the FeeRouter pay no fee on their own shares (the platform's cut already comes out of the leader's
  fee, and the leader can set the fee to 0).

## Choice

F, decided by the product owner on 2026-12-12: shares are not transferable at all (`SharesNotTransferable`), as on
Hyperliquid, where vault equity is not a token. Nothing in the product used transfers (the FeeRouter redeems by
withdrawing). Implemented as D without its transfer path: `entryPrice` is averaged over deposits only, and the fee
shares move to the leader and the FeeRouter inside `withdraw`.
