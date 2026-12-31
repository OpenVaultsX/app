# Mainnet test run v3 on payment at fulfilment

The run harness (`web/scripts/mainnet-run/run_v3.py` and the `web/scripts/openvaults` client package, docs/MAINNET_RUN.md
section 10) ported to the vault model on `main` since 2026-12-31 ("Pay at fulfilment", docs/SECURITY_REVIEW.md;
ARCHITECTURE.md section 3): a withdrawal locks its shares in a queue (they stay in the supply and in the owner's
balance, no cancellation), and every call that prices the vault (a deposit, a withdrawal, anyone's
`processWithdrawal`) pays the queue in request order at its own exit price, the head as many shares as the USDC on
HyperEVM covers, less the platform's close fee (`closeFeeBps` of the paid shares' part of the positions, to the
FeeRouter) and, once a closing round went out at or after the request, the round fee (`takerFeeBps` of that part times
the stayers' part of the supply, kept by the vault). Nothing is fixed at the request; `minAssets` applies only to a
request paid whole in its own call. Closing rounds are sized on the queue's need (`lockedShares × P_out`) beyond the
free cash, plus 0.5%. The closing charge is gone. It runs on the factory, FeeRouter and VaultAccountFactory that the
deploy from `main` will write to `contracts/deployments/999.json`; nothing is hard-coded, and a deployments file of
an earlier platform is refused (`tunables()` with another shape, no `closeBps(asset)`, `lockedShares()`, `queueNeed()`
or `openRound()`; forge artifacts whose `WithdrawalPaid` has no `roundFee`).

## What changed in the client (`web/scripts/openvaults`)

- `Withdrawal` is the six-field record (`owner, requestedAt, requestedBlock, shares, paidShares, paidAssets`; `unpaid`,
  `paid` = done). `Request` (from `Withdrawn(id, user, shares, price)`) carries the shares locked, the exit price of the
  call as an `estimate`, the `min_assets` the call was given, the `ClosingRound` the same call sent and the `payments`
  it made for the record (whole or a part). `Payment` is the whole `WithdrawalPaid(id, user, shares, assets, fee,
roundFee, done)` with the block and the log index. `Payout` is (request, received, payments, rounds, calls) with
  `paid_assets`, `paid_shares`, `fees`, `round_fees`, `done`, `as_paid`. Gone: `Slice`, `slices`, `exit_of`,
  `charge_rate`, `total_owed`, `owed`, `as_quoted`, everything about the charge.
- The queue, as the contract reads it: `locked_shares`, `locked_of(owner)`, `need` (= lockedShares × P_out),
  `queue_need`, `pay_head`, `last_round_block(block)`, `entry_price(owner)`, `queued()`; `shortfall` is the need beyond
  the free cash; `close_base(markets)` is `_closeBase` (the perp notional over the dexes plus the tracked tokens at
  their oracles), what both fees are charged on; `buffered` adds ROUND_BUFFER_BPS and `expected_fraction` gives
  `min(shortfall × 1.005 / (C − free Core USDC), 1)` from the chain's state. `withdraw_from_core` and
  `Participant.bring_cash` bring free perp margin to HyperEVM. `Chain.receipt(tx)` and `transfers(receipt)` (the USDC
  `Transfer` logs) serve the conservation check. `settle` returns every payment per id; `Participant.settle` builds the
  payouts from the request receipts' payments and the `processWithdrawal` receipts', in order.
- The constants `ROUND_BUFFER_BPS`, `MIN_FUNDS_REQUEST_USD`, `DEPOSIT_SIDE`, `ON_THE_SIDE`, `MAX_PER_CALL` are mirrored.

## The rules (`v3_rules.py`)

- **Request** (`check_request`): the record holds the owner, the shares, the request's block and timestamp, and as paid
  shares and assets only what the call itself paid; with past-block reads (anvil, and any RPC that answers for the
  block before): `lockedShares` and `locked[owner]` up by the shares (less what the call paid), the supply and the
  owner's balance unchanged but for the paid shares (less the performance fee's, which move), `Withdrawn.price` equal to
  `quotePrices` at the end of the block before (the exit price the call saw); otherwise the unpaid shares are locked
  and still the owner's and the price is within 0.5% of now. When the call paid the request whole, `Σ assets >=
minAssets`.
- **Payment** (`check_payment`, every `WithdrawalPaid` of a record): from the state at the end of the block before the
  paying call (P_out = `quotePrices`' exit price, the supply, `lockedShares`, `lastRoundBlock`, the records, the owners'
  entry prices, the HyperEVM cash, `_closeBase`), the call's payments are walked in log order (each lowers the cash, the
  supply and the locked shares for the next): `shares` = what the cash covered at P_out (`VaultMath.payableShares`: the
  record whole when its worth fits), `assets = (shares − perfFeeShares) × P_out − fee − roundFee`, `fee = min(payout,
closeFeeBps × notional × shares / supply)`, `roundFee = min(payout − fee, takerFeeBps × notional × shares / supply ×
(supply − lockedShares) / supply)` only when `lastRoundBlock >= requestedBlock`, else 0; `done` iff the record's
  unpaid shares were all paid. Exact (tolerance 0) with past-block reads; when the RPC gives no past block, the inputs
  are read now, the records' and the supply's payments put back, and the tolerance is 0.5% of the payout plus 10 units,
  which the check's name says.
- **Conservation** (`conserved`, once per paying call): the USDC `Transfer`s from the vault in the call are exactly the
  payments' assets to each owner and the call's close fees to the FeeRouter, nothing else; the FeeRouter's USDC over
  the block is up by the fees (past-block reads; a note when the RPC cannot).
- **Payout** (`check_payout`): every payment checked; the record paid whole with `paidShares` and `paidAssets` the
  payments' sums; what arrived on HyperEVM is what the payments said; the payments in the request's block or later, in
  order. Every order is checked against the trading-fee rule as before.

The run's vaults set `closeFeeBps` to 10 (the factory allows up to 100) so the close fee is not 0 where positions are
open; the vaults without positions (floor, depositsB) show it at 0.

## The scenario (22 steps: freeCash is new)

fund, referral, createA, depositsA, floor, prices, marketsA, gtc, dust, stopA, createB, depositsB, position,
**withdrawClose**, **twoLeavers**, **roundSize**, **leaderReduce**, **freeCash**, fullExit, marketsB, stopB, closeout.
D1 takes 30, 20, 15, 15, 11 and then the rest (about 8) out of vault B; D2 20 and the rest at the stop.

| Step                                                 | On mainnet                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Locally                                     |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| floor, dust, depositsB                               | withdrawals without positions (or with dust only): paid whole in one payment, no round, no round fee; the close fee 0 (dust: 10 bps of D1's part of a few cents)                                                                                                                                                                                                                                                                                                                                                             | same                                        |
| position                                             | HYPE short 120 USD, BTC long 12 USD, USOL bought with the free USDC but 15; the leverage printed; free cash checked under the next withdrawal                                                                                                                                                                                                                                                                                                                                                                                | same (the model margins at 10x)             |
| withdrawClose                                        | D1 30: the shares locked, nothing paid in the call (no cash on HyperEVM), the call sends a `ClosingRound`; the USDC asked from HyperCore lands a block later and the first `processWithdrawal` pays a part, the round's proceeds the next: every part checked (shares = what the cash covered, assets, fee, round fee: a round went out at the request, so every part after it pays it); the round's fraction against the need formula; no market down by more than the walk sized; the USDC that left the vault the events' | same                                        |
| twoLeavers                                           | D1 20 and D2 20 back to back: D2's shares locked behind D1's; both paid whole, each part at its paying call's price; FIFO (D1's last payment before D2's first); the rounds noted (D2's shortfall closed by the next window's round)                                                                                                                                                                                                                                                                                         | same                                        |
| roundSize                                            | the cash locked again; D1 15: `fraction` = min((need − free cash) × 1.005 / (C − free Core USDC), 1), need = lockedShares × P_out after the call's own payments, from the chain at the block before the request within rounding (3% when the RPC gives no past block); every market down by at most what the walk sized for it; the notional sent at most the orders' sum                                                                                                                                                    | same (exact: anvil answers for past blocks) |
| leaderReduce                                         | the cash locked again; D1 15 with a round out; the leader's reduce-only buy on the HYPE short is accepted and fills; an opening buy on ETH passes or is `QueueOwed`; D1 paid whole at each paying call's price; the short down by the leader's close at least                                                                                                                                                                                                                                                                | same                                        |
| freeCash                                             | the leader sells 14 USD of the token, moves the USDC to the perp account and `withdrawFromCore`s 12 to HyperEVM; D1 11: paid whole in its own call (no `processWithdrawal`), the close fee only, round fee 0 (no round at or after the request), no round, `minAssets` respected                                                                                                                                                                                                                                             | same                                        |
| fullExit                                             | D1 leaves with about 8 USD: paid at the paying call's price less the two fees, within 3% of the estimate; the round noted                                                                                                                                                                                                                                                                                                                                                                                                    | same                                        |
| marketsA/B, gtc, prices, stopA/B, referral, closeout | as before (every allowlisted market, fees, referral, stop and distribution); the USOL balance is sold back within the order cap in marketsB                                                                                                                                                                                                                                                                                                                                                                                  | same                                        |

Not forced anywhere: a round that does not fill (the model fills every close within the band, as a liquid book does);
`local.py spread` can show the next window's round trying again. A deposit paying the queue on the side (DEPOSIT_SIDE)
is not exercised: no deposit is made while shares wait. The scenario has no Agent-mode vault, so the market-list rule
(at most 10, sorted, perps only) is enforced by the client (`Vault.market_list`) and not exercised on-chain.

## Money

W1: 250 USDC (seed 100 twice, the first back before the second; D1 100; D2 40; reserve 10) and 0.2 HYPE (2 × 0.0515
creation, 0.03 for D1, D2 and R, 0.02 gas, 0.03 reserve): unchanged. Spent for good about 18 USD at HYPE 65: 2 (HyperCore
account fees) + 4.5 (HYPE left on the vaults' accounts) + 0.15 (creation fees) + 7.2 (spot dust) + 2.5 (about 1,250 USD
of orders at 0.2%: vault B's positions add 322, the closing rounds about 140, the freeCash sale 14) + 0.15 (the
platform's close fees: 10 bps of about 150 USD of the leavers' slices, to the FeeRouter) + 0.05 (platform fees) + 1.0
(gas, about 270 transactions). The round fees (5 bps of the slices paid after a round, times the stayers' part: cents)
stay with the vault and come back to W1 at the distributions. The closing charges' row is gone. Price risk: about 320
USD of positions in vault B for some ten minutes; a leaver's queued shares bear the moves until paid, as any holder's.

## Local run

LOCAL_RUN_RESULT

## Before the mainnet run

1. Deploy from `main` (docs/DEPLOY.md), commit `contracts/deployments/999.json`, or export
   `OPENVAULTS_DEPLOYMENT=/path/to/999.json`; finish the Safe batch (`setup` checks the routers allow the factory; the
   per-market `closeBps` the batch sets are read by the run, whatever they are).
2. `forge build` in `contracts/` on that commit (the run refuses artifacts whose `WithdrawalPaid` has no `roundFee`);
   `python3 run_v3.py markets`.
3. `python3 run_v3.py setup --leader <keystore>`; fund W1 as printed; `python3 run_v3.py run --leader <keystore>`.
