# Mainnet test run v3 on the Model A vault model

The run harness (`web/scripts/mainnet-run/run_v3.py` and the `web/scripts/openvaults` client package, docs/MAINNET_RUN.md
section 10) ported to the vault model on `main` since 2026-12-30 ("Model A" and "Review 11", docs/SECURITY_REVIEW.md).
It runs on the factory, FeeRouter and VaultAccountFactory that the deploy from `main` will write to
`contracts/deployments/999.json`; nothing is hard-coded, and a deployments file of an earlier platform is refused.

## What changed in the client (`web/scripts/openvaults`)

- `withdraw(shares, minAssets, maxSlippageBps, markets)`: `Band.AUTO` (the site's rule: the worst market's book impact
  × 1.5 + 5 bps from the info API's books, 1% when a book cannot be read), `Band.NARROWEST` (10 bps), `Band.WIDEST`
  (500 bps) or a number of bps. An Agent-mode list is sorted and checked as the contract does (at most 10, perps only).
- `Request` (from `Withdrawn`: shares burned, owed, `closeNotional`, the fixed charge, the price; `PositionsReduced` of the
  same call), `Resolution` (from `WithdrawalResolved`: `filled_bps`, `assets`, `shares_returned`, `reason` as `Resolved`),
  `Payout` (request, resolution, received, calls). `Participant.request_withdrawal` and `settle` next to `withdraw`, so
  two requests can be queued and settled together.
- `Vault.settle`: `processWithdrawal` until paid; it sends a round that waits for the one ahead, resolves one whose
  closes landed `coreCreditBlocks` ago, and lets the USDC asked from HyperCore land. No `NotReady` retries are needed:
  `processWithdrawal` does not revert.
- `Withdrawal` record with the new fields (`resolved`, `tried`, `max_slippage_bps`, `sent_block`, `fee_shares`,
  `close_num/den`), `total_owed()`, `pending_burned()`, `open_round()`, `charge_bps(band)`, `close_fee_bps()`;
  `Tunables` with five fields; `VaultParams` without `closeSlippageBps`; `floor_deposit` and `leader_free_shares`
  count `pendingBurned` as the contract does. Gone: `total_held`, `settle_withdrawals`, `CloseCostSettled`, `Payout.cost/rounds/held`.
- `distribute_all` also returns the `DistributionFeePaid` amounts per holder.
- `Deployments.load` honours `OPENVAULTS_DEPLOYMENT`; `run_v3.py --deployment PATH`.

## The scenario (21 steps; 18 before)

fund, referral, createA, depositsA, floor, prices, marketsA, gtc, dust, stopA, createB, depositsB, position,
**withdrawClose**, **twoLeavers**, **narrowBand**, **partialClose**, fullExit, marketsB, stopB, closeout.

Every withdrawal request is checked against `VaultMath.exit` (charge = (band + taker fee + close fee) × closeNotional,
at most the gross; owed = gross − charge) and every payout against `VaultMath.resolve` (paid = owed × filled part, the
rest of the shares returned, the reason) in `v3_rules.py`; every order against the trading-fee rule as before.

| Step                                                 | On mainnet                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Locally                                                                                                                                           |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| floor, dust, depositsB                               | withdrawals without positions: no charge, resolved in the request's call, paid as quoted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | same                                                                                                                                              |
| depositsB                                            | static calls: a deposit under the minimum (`BelowMinimum`), bands of 5 and 501 bps (`SlippageOutOfBounds`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | same                                                                                                                                              |
| position                                             | HYPE short 120 USD, BTC long 12 USD                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | same                                                                                                                                              |
| withdrawClose                                        | D1 40 at Auto: `Withdrawn` charge arithmetic (the BTC slice charged, not sent), `PositionsReduced(done)`; while the close settles the leader keeps trading: a reduce-only HYPE order goes through (a platform that still refuses it with `MarketBusy`, the review-11 build, is noted and the order goes out on BTC), a reduce-only BTC sale goes through; `WithdrawalResolved`, D1 paid exactly what the record says (filled: as quoted; partly or cancelled: reported), the short down by the filled part of the share plus the leader's own close to the lot, `pendingBurned`/`totalOwed` 0 | same (this build refuses the HYPE order: noted, BTC path)                                                                                         |
| twoLeavers                                           | D1 25 and D2 20 back to back: D2's `sentBlock` 0 while D1 is unresolved (whether the leader may trade HYPE meanwhile is noted); D1 resolved, then D2's round sent and resolved; both paid as quoted, D2 in a later block. If D1's closes land before D2's request is mined, the run notes the queue was not seen waiting                                                                                                                                                                                                                                                                      | the queue is always seen (1-second blocks, 10-block window)                                                                                       |
| narrowBand                                           | D1 25 at 10 bps: the live book decides; both outcomes checked and reported (cancelled: nothing paid, every share back; filled: paid as quoted)                                                                                                                                                                                                                                                                                                                                                                                                                                                | the model's book is set 50 bps away: cancelled, certain                                                                                           |
| partialClose                                         | not run: a partial fill cannot be forced without taking the other side of the book (noted)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | the book fills 10 of about 19 lots: `filledBps` in (0, 10000), the short down by 10 lots, D1 paid the filled part and the rest of the shares back |
| fullExit                                             | D1 leaves at Auto; paid what the record says                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | same                                                                                                                                              |
| marketsA/B, gtc, prices, stopA/B, referral, closeout | as before (every allowlisted market, fees, referral, stop and distribution; `DistributionFeePaid` noted)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | same                                                                                                                                              |

The scenario has no Agent-mode vault, so the market-list rule (at most 10, sorted, perps only) is enforced by the
client (`Vault.market_list`) and not exercised on-chain.

## Money

W1: 250 USDC (seed 100 twice, the first back before the second; D1 100; D2 40; reserve 10) and 0.2 HYPE
(2 × 0.0515 creation, 0.03 for D1, D2 and R, 0.02 gas, 0.03 reserve). Spent for good about 17 USD at HYPE 65:
2 (HyperCore account fees) + 4.5 (HYPE left on the vaults' accounts) + 0.15 (creation fees) + 7.2 (spot dust) + 2.0
(about 990 USD of orders at 0.2%) + 0.05 (platform fees) + 1.0 (gas, about 240 transactions). Closing charges
(band + 5 bps on about 72 USD of closes) stay with the vault and come back to W1 at the distributions. Price risk:
about 130 USD of perps open for some ten minutes.

## Local run

`python3 local.py` (anvil, the HyperCore model with a new `book(uint32)` getter for the Auto band and a `spread P B`
command) then `python3 run_v3.py --local run`: 21 of 21 steps passed on 2026-12-30 (`docs/MAINNET_RUN.md` 10.4).

## Before the mainnet run

1. Deploy from `main` (docs/DEPLOY.md), commit `contracts/deployments/999.json`, or export
   `OPENVAULTS_DEPLOYMENT=/path/to/999.json`; finish the Safe batch (`setup` checks the routers allow the factory).
2. `forge build` in `contracts/` on that commit; `python3 run_v3.py markets`.
3. `python3 run_v3.py setup --leader <keystore>`; fund W1 as printed; `python3 run_v3.py run --leader <keystore>`.
