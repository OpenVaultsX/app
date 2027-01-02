# Security review

The current state of the reviews of `contracts/src`: the model the code implements now, one line per review, and the
findings of Audit #1. The full log of December 2026, with every finding, attack tree and owner decision in the order it
happened, is [docs/history/security-review-2026-12.md](history/security-review-2026-12.md). Section names that code
comments and tests quote ("Draft public vaults", "ninth pass", "Round fee", H-2 and so on) are sections of that log.

- The status of every open risk, with the test that covers it, is one row of
  [docs/knowledge/open-risks.md](knowledge/open-risks.md). Where this page and that table differ, the table is
  current; where either differs from the code, the code wins.
- Every number is in [docs/PARAMETERS.md](PARAMETERS.md).
- The public record of what is deployed (fingerprint of the reviewed version, bytecode match against the chain, tests,
  static analysis, AI reviews) is [contracts/audit/](../contracts/audit/README.md).
- No security firm has audited the code. The reviews below were done by a team member (Audit #1), by contributors and
  with frontier AI models. Each fix keeps the no-backend rule: no keepers, relayers or servers; functions anyone can
  call are fine.

**Scope.** The reviews cover public (strict) vaults. An API (Agent-mode) vault is trusted to its key: the key trades on
HyperCore directly and can do anything a trader can, so a withdrawal from it depends on the leader freeing cash, with
the overdue stop as the backstop. Its known residuals are accepted once: the caller's list decides which perps a round
reduces (R14-1, R11-1), a list can leave a market out (R14-2), and the key can trade within the credit window while a
round is out.

## The model now (2027-01-01)

Several mechanisms in the log were removed later: the closing-cost holds and their measurement, `closeFor` and retry
rounds, Model A's fixed closing charge, swing pricing, the lesser-of rule and `MAX_MARKETS`. What holds now:

- **Withdrawals: pay at fulfilment.** `withdraw` locks shares in a FIFO queue. Every pricing call (a deposit, a
  withdrawal, anyone's `processWithdrawal`) pays the head of the queue as many shares as the USDC on HyperEVM covers, at
  that call's exit price, less the platform's close fee (`closeFeeBps` of the paid part of the positions) and, only if
  `lastRoundBlock >= requestedBlock`, the round fee (taker fee × the paid part's slice × the stayers' fraction). Nothing
  is fixed at the request, there is no cancellation, and `minAssets` applies only to a request paid whole in its own
  call.
- **Closing rounds** belong to the queue, not to a withdrawal. When the queue needs more than the free USDC, the round
  closes shortfall × 1.005 / (C − free Core USDC) of every position and balance, at most once per `coreCreditBlocks`;
  a strict vault's active set takes 8 orders per call. `closeBps` is only the rounds' IOC band (default 30 bps, 10–500,
  per market by `setCloseBps`). There is no closing charge.
- **Stops.** The leader's stop; the drawdown stop (`maxDrawdownBps`, off at 100%); the overdue stop (the head of the
  queue a day unpaid and not payable from free USDC); `recover` in Agent mode. After a stop `distribute` pays every
  share the same amount per round, queued shares as any holder's. The first round waits for perps and HyperCore vaults
  to close, and for tracked tokens at most `TOKEN_SALE_WAIT` (7 days) after the stop (R19-2).
- **Funds requests.** One per block (`lastFundsRequestBlock`); `withdrawFromCore`, the leader's included, at most once
  per `FUNDS_REQUEST_DELAY` (10 s), so the queue's own request always finds a block (R19-1). While the queue needs
  USDC HyperEVM does not hold (`queueNeed > _cash()`) the leader and the trading key may only reduce: opening orders,
  `moveUsdc` and `moveDexUsdc` revert `QueueOwed`, so no action ahead of the request in its block can fail it (R20-1,
  review 21).
- **Draft public vaults.** A strict vault is created as a draft. Its leader adds markets with `listMarkets` and
  activates it with `start()`. Before that every pricing call reverts `NotStarted`; after it `listMarkets` reverts
  `AlreadyStarted`.
- **Spot.** At most 8 tokens tracked at once in either mode (`MAX_TRACKED_SPOTS`, `TooMany`); `reactivate` never takes
  the walks past 32 assets (`MAX_WALKED`); a slice under the 10 USD order minimum is grown to it only until the round
  covers the shortfall (R14-5); balances no order can sell are left out of the exit price (`unsellable`). After a stop
  `sellUntrackedSpot` sells under the highest spot price seen, lowered 1% at each sale priced under it (R19-2).
- **Pricing of held perps.** In a public vault a deposit and a withdrawal value held perps at the side of mark and
  oracle that is worse for the person trading shares, so a pushed mark gains nobody.

What it costs a user: a deposit is one transaction, plus a free permit signature the first time. A withdrawal is one
transaction when HyperEVM holds the USDC; otherwise anyone's later `processWithdrawal` pays it, in parts if the cash
comes in parts, each part at the price of its payment. Off each part come the close fee and, after a closing round, the
round fee. Shares wait out the lock-up and `coreCreditBlocks` after the holder's latest deposit.

## Reviews in order

Sections are those of the [history log](history/security-review-2026-12.md). Tests are under `contracts/test/`.

| #        | Date       | Reviewed                                                        | Findings                | Status now                                                                                           | Tests                                                                                                                                                                               |
| -------- | ---------- | --------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1        | 2026-12    | Internal review, two passes (§1–§7 and the three passes after)  | 1.1–8.4                 | Done. 5.2 open: HYPE for gas, anyone tops up with `fundCoreGas`. §3's closing items superseded       | `Accounting.t.sol`, `ReviewFixes.t.sol`                                                                                                                                             |
| Audit #1 | 2026-12    | 0xKube (team member), `066aded`, issue #1                       | C-1, H-1–H-12, M-1–M-13 | Per row, [below](#audit-1-0xkube-december-2026)                                                      | `audit/`, `attack/`                                                                                                                                                                 |
| —        | 2026-12-25 | Design and owner decisions, `feat/no-market-caps`               | NC-1–NC-9, OD-1–OD-9    | `MAX_MARKETS` gone, `MAX_ACTIVE` 30; NC-5, NC-6 superseded; the token cap is back (R18-1)            | `ActiveMarkets.t.sol`, `PlatformTunables.t.sol`                                                                                                                                     |
| branch   | 2026-12-25 | Independent review of `feat/no-market-caps`                     | H-1–H-3, M-1, L-1, L-2  | Fixed, including the follow-up fixes (H-2, release on cancel, builder re-approval)                   | `regressions/markets/{ActiveSet,CancelRelease,LateActionFloors}.t.sol`, `regressions/queue/BacklogGas.t.sol`, `BuilderApproval.t.sol`                                               |
| 2        | 2026-12-25 | Second independent review                                       | R2-1–R2-7               | Fixed or accepted per row                                                                            | `regressions/fees/BuilderRate.t.sol`                                                                                                                                                |
| RA       | 2026-12-25 | Random-action campaign                                          | RA-1–RA-6               | Fixed                                                                                                | `invariant/StrictRandomRegressions.t.sol`                                                                                                                                           |
| 3        | 2026-12-26 | Third review                                                    | R3-1, R3-2, R3-F        | Fixed                                                                                                | `regressions/markets/PruneDust.t.sol`, `regressions/queue/{InFlightDeposit,RoundWalkSlot}.t.sol`, `regressions/stop/DistributeGas.t.sol`, `invariant/StrictRandomRegressions.t.sol` |
| 4        | 2026-12-29 | CI campaign seed                                                | R4-1                    | Fixed                                                                                                | `invariant/StrictRandomRegressions.t.sol`                                                                                                                                           |
| 5        | 2026-12-29 | PR #61, trading fee                                             | R5-1, R5-1b, R5-2, R5-3 | Fixed                                                                                                | `regressions/fees/{TradeFeePrice,TradeFeeDepositInFlight,TradeFeeLateSend}.t.sol`                                                                                                   |
| 6        | 2026-12-29 | PR #61 after the fifth pass                                     | R6-1–R6-4               | Fixed                                                                                                | `regressions/markets/DustOnlyVault.t.sol`, `regressions/fees/TradeFeeLockedLeader.t.sol`, `attack/TradeFeeSoundness.t.sol`                                                          |
| 7        | 2026-12-29 | PR #61 after the sixth pass                                     | R7-1–R7-3               | Fixed                                                                                                | `regressions/fees/ReferrerLock.t.sol`                                                                                                                                               |
| 8        | 2026-12-29 | Campaign seed 0xdead                                            | R8-1, R8-2              | Fixed                                                                                                | `invariant/StrictInvariants.t.sol`                                                                                                                                                  |
| 9        | 2026-12-30 | PR #61 after the eighth pass                                    | R9-1–R9-4               | R9-1 fixed; R9-2–R9-4 were checks                                                                    | `Referrals.t.sol`                                                                                                                                                                   |
| 10       | 2026-12-30 | Model A rewrite                                                 | Findings 1–21           | Model A superseded; its proofs of concept kept where the attack still applies                        | `regressions/queue/{LeaverPricing,AgentWithdrawGas}.t.sol`, `regressions/stop/{CoreVaultExit,DistributeFee}.t.sol`, `regressions/Misc.t.sol`                                        |
| 11       | 2026-12-30 | Outside review, `f577285`                                       | R11-1–R11-5             | R11-1 to R11-3 fixed; R11-5 removed with fill reading                                                | `regressions/queue/{AgentQueuedList,InFlightGrief,QueueOwedSameBlock}.t.sol`, `attack/LeaverAttacks.t.sol`                                                                          |
| 12       | 2026-12-30 | Outside review, `2078e6d`                                       | R12-1–R12-7             | R12-1 (the leader is never refused) and R12-5 (queue gate, replaced by review 21's rule) kept; the rest removed with swing pricing | `regressions/queue/{AgentSmallSlice,QueueOwedAcrossBlocks}.t.sol`                                                                                                                   |
| 13       | 2026-12-31 | Outside review                                                  | R13-1–R13-3             | Closed by removing fill attribution                                                                  | `regressions/queue/PaidWhenPaid.t.sol`                                                                                                                                              |
| 14       | 2026-12-31 | Review of swing pricing, `303c107`                              | R14-1–R14-5             | R14-1, R14-5 fixed; R14-2 accepted (API vaults); R14-3 moot; R14-4 closed by pay at fulfilment       | `regressions/queue/{AgentRoundList,ClosingCostGap}.t.sol`                                                                                                                           |
| 15       | 2026-12-31 | Review of the fixed-amount claim                                | R15-1–R15-3, A1         | Led to pay at fulfilment                                                                             | `regressions/queue/FallWhileQueued.t.sol`, `attack/LargeLeaverThinMarket.t.sol`                                                                                                     |
| 16       | 2026-12-31 | Review of the closing charge                                    | R16-1, R16-2            | Charge removed, round fee added                                                                      | `regressions/fees/{CloseFee,RoundFee}.t.sol`                                                                                                                                        |
| 17       | 2026-12-31 | Review of `c8fc303`, strict fees                                | R17-1–R17-3             | R17-1 (band-edge counterparty), R17-2 (same-block round fee) accepted; R17-3 sound                   | `regressions/fees/StrictFees.t.sol`                                                                                                                                                 |
| 18       | 2026-12-31 | Review of draft public vaults                                   | R18-1                   | Fixed in `00ea23c`                                                                                   | `attack/DraftAttacks.t.sol`, `regressions/markets/{DraftListWalk,TrackedSpotGas}.t.sol`, `DraftVault.t.sol`                                                                         |
| 19       | 2027-01-01 | Review of `7375be1` (factory v5)                                | R19-1, R19-2            | Fixed, [below](#review-19-january-2027)                                                              | `regressions/queue/LeaderPullPace.t.sol`, `regressions/stop/TokenLeftAtStop.t.sol`                                                                                                  |
| 20       | 2027-01-01 | Re-review of the review-19 fixes, `724b6d0`; a campaign failure | R20-1, R20-2, R20-T     | R20-1 fixed; R20-2 accepted (owner, theoretical); R20-T was the invariant, [below](#review-20-january-2027)  | `regressions/queue/MoveUsdcBreaksRequest.t.sol`, `attack/PeakDecayAttack.t.sol`, `invariant/VaultInvariantRegressions.t.sol`                                                        |
| 21       | 2027-01-02 | Re-review of the review-20 fix, `fbe70b8`                       | R21-1, R21-2            | Fixed by one rule: while the queue is owed the key only reduces, [below](#review-21-january-2027)   | `regressions/queue/QueueOwedOnlyReduces.t.sol`                                                                                                                                      |
| 22       | 2027-01-02 | Re-review of the review-21 rule, `a74c3b6` | R22-1 (Low) | R22-1 accepted: one block without openings per withdrawal that outruns the HyperEVM cash, the cost of the rule | `attack/QueueOwedGriefBound.t.sol` |
| 23       | 2027-01-02 | Review of factory v6 (`7a6043e`): contracts, CI, harness, docs | R23-1 (Low) | R23-1 open: a withdrawal while a strict round is partly out is over the small-block gas budget, [below](#review-23-january-2027) | `regressions/queue/WithdrawDuringChunkedRound.t.sol` |

## Review 19 (January 2027)

Two Medium findings on commit `7375be1`, each with a proof of concept that passed on that code; both are now
regressions that assert the fix, with controls for the normal path.

| Id    | Finding                                                                                                                                                                                                                                                                                                                                                                                                              | Fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Test                                     |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| R19-1 | The leader starved the withdrawal queue: a `withdrawFromCore(1)` first in every block set `lastFundsRequestBlock`, so every `_requestFunds` of the block (the queue's) returned 0. The overdue stop did not fire either, since `_overdue` counts free HyperCore USDC as payable.                                                                                                                                     | `OpenVaultQueue.withdrawFromCore`: the leader shares the `FUNDS_REQUEST_DELAY` pace (10 s) that outsiders had during a stop. With 1 s small blocks (knowledge W9) at most one block in ten carries a pull; in any other block anyone's `processWithdrawal` asks HyperCore for the queue's need, so the free USDC `_overdue` counts as payable can always be fetched, and `_overdue` is left as it was (counting only HyperEVM cash would let anyone stop a healthy vault whose queue nobody cranked for a day).                                                                                                                                                    | `regressions/queue/LeaderPullPace.t.sol` |
| R19-2 | After a stop, a tracked token whose book trades more than the band under its perp oracle is never sold by `emergencyClose`; `sellUntrackedSpot` sold it a day later, floored at the highest spot price ever seen (`untrackedPeakPx`), which only rose. Once the price fell more than the band below that peak no order reached the book, `onlyDust` stayed false and `distribute` reverted `PositionsOpen` for good. | Two parts. (1) `CoreOrders._sellUntracked`: the floor is `max(price now, floor × 99%)` at each sale (`UNTRACKED_PEAK_DECAY_BPS` = 100), so a real fall, or a peak pumped for a block, is followed within a bounded number of steps (20 → 18 USD: 6; a fivefold pump: about 160, under three hours at one a minute). (2) `OpenVaultHolders._newRound`: the first round waits for tracked tokens at most `TOKEN_SALE_WAIT` (7 days) after the stop (`CoreValuation.onlyDust(…, withSpots)`), then pays the USDC; what a later sale fetches is paid in a later round. Perps and HyperCore vaults are still waited for (paying out their margin could liquidate them). | `regressions/stop/TokenLeftAtStop.t.sol` |

Why the peak floor stays: it was added so that after a stop nobody can push a thin book down for a moment and buy the
token from the vault's sale cheap (the vault values an untracked token at zero, so any price looks like a gain; test
`OutsiderAttacks.test_fixed_sellUntrackedSpot_pushedBookPrice`). With the decay a book pushed down for one step still
sells no lower than 1% under the last price seen, less the band; to sell k% lower the book has to be held down for
about k steps of at least a minute each while the vault sells a quarter of what is left each step. The wait bounds what
is left after that: the USDC is paid on time, and the token's value is paid later or not at all. (Review 20 showed the
"while the vault sells a quarter" part does not hold: the floor also falls at a step that sells nothing, R20-2.)

## Review 20 (January 2027)

An adversarial re-review of the review-19 fixes on commit `724b6d0`, and the root cause of a `VaultInvariants`
campaign failure that also fails on main. Nothing High or Critical. Each finding had a proof of concept that passed on
`724b6d0`; R20-1's is now a regression that asserts the fix, R20-2's stays a passing attack test, the owner having accepted it; until the owner
decides.

| Id    | Severity | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Test                                                                                                    |
| ----- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| R20-1 | Medium   | R19-1 by another door. The queue's funds request sizes its two CoreWriter actions (perp to spot for what spot lacks, then the whole amount spot to HyperEVM) on the block-start balances (P2). The trading key's `moveUsdc(1, toPerp)` earlier in the same block runs first (W5), the spot send is one unit short and fails silently (W6), and `lastFundsRequestBlock` is set all the same. First in every block it starves the queue as R19-1 did; `_overdue` still counts the free HyperCore USDC, so no stop. Needs the key's transaction ahead of the user's in each block.                                                                     | `OpenVaultQueue.moveUsdc` reverts `QueueOwed(queueNeed − cash)` while the queue needs USDC HyperEVM does not hold, the rule opening orders already follow (R12-5). The request block itself can still be broken (the queue owed nothing when the move ran); the next block's request lands. `queueNeed` is the need at the last pricing call; a rise since leaves at most that block's request exposed.                                                                                                                                                                                                                       | `regressions/queue/MoveUsdcBreaksRequest.t.sol`                                                         |
| R20-2 | Medium   | `_sellUntracked` lowers the floor at every call priced under it, filled or not (fills are not read). Holding a thin book's spot price down and calling `sellUntrackedSpot` once a minute into an empty book walks the floor down 1% a step for nothing: 68 steps from 20 to 10 USD, then the vault sells a quarter a minute into the attacker's bids at half the price it saw (1000 HYPE: 7465 USDC for 747 sold, within two hours). Review 19 priced this at "a quarter of what is left per step"; the quarter is not sold. Bounded to books the attacker can hold down against every other buyer for an hour per halving: thin, low-value tokens. | Open. One-line option: decay only at a step after which the token's balance fell (the last sale filled), so each 1% costs the attacker a quarter of what is left at the floor (about 4% off in total); but then a book that really fell more than the band under the floor never sells again, the review-19 scenario (the USDC is still paid after the wait; the token is left). Or `EMERGENCY_STEP_DELAY` of an hour for these sales: a halving takes three days of holding the book down, the review-19 fall (20 → 18) is followed in six hours. Accepted by the owner (2 January 2027): a spot token a vault may hold is one the platform allowlists, priced on HyperCore against Hyperliquid's whole order book, so holding its price down for hours against every other buyer is theoretical; the attack test stays as the record. | `attack/PeakDecayAttack.t.sol` (`test_accepted_R20_2_*`, passes while the attack applies)                   |
| R20-T | test     | `invariant_vaultRules` failed in `_leaderKeepsMinimumShare` after a deposit: the leader had queued 80% of their shares, alice queued 34,000, then deposited 14,600 while both waited; the leader's queued shares were paid and burned in that call. The contract's rule (`_requireLeaderShare`) counts queued shares as gone, the leader's and everyone's (2,195 free against 16,800 staying: 13%); the invariant compared the leader's balance with 5% of the whole supply (2,196 < 2,540). Not a contract bug: a queued share leaves at the next payment and nothing cancels it.                                                                  | The invariant checks the contract's rule (free shares of the leader against the free supply, exact); the handler's own `leaderShareBroken` already did and never fired. The sequence is a deterministic regression.                                                                                                                                                                                                                                                                                                                                                                                                           | `invariant/VaultInvariantRegressions.test_leaderShareCountsQueuedSharesAsGone_depositBehindALargeQueue` |

Attacks that held (no finding): nothing but `_bridgeUsdcToEvm` sets `lastFundsRequestBlock`, so deposits, `fundCoreGas`
and the in-flight state (`_settle`, renewed only by a deposit that pays the queue first and leaves its need on
HyperEVM) cannot take the block's request; the pace leaves the leader one pull per ten 1 s blocks whatever the
ordering, and a pull after the queue's request in its block changes nothing; with R20-1 closed, the free HyperCore
USDC `_overdue` counts is fetchable by the next block's request, so leaving `_overdue` as it is holds. On R19-2: the
first round's early USDC pays every share the same per round and nothing mints or burns after a stop, so late holders,
queued shares, the leader's fee (on the holder's gain past their entry, across rounds) and the rounding (what a round
sets aside never exceeds the idle USDC; the rest waits for the next) take no more than before; an outsider can hold the
first round only by gifting the vault 10 USD of a tracked token a minute; perps and HyperCore vaults still hold it
(`TokenLeftAtStop.test_R19_2_control_openPerpStillHoldsFirstRound`).

## Review 21 (January 2027)

R20-1 by two more doors, on commit `fbe70b8`. Both proofs of concept passed there (alice unpaid after 20 blocks while
the keeper processed every block; no overdue stop a day and the grace later); both are now regressions that assert the
fix, with a control each. Both need the key's transactions ahead of the user's in each block, as R20-1 did.

| Id    | Severity | Finding                                                                                                                                                                                                                                                                                                                                                                   | Test                                           |
| ----- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| R21-1 | Medium   | `moveDexUsdc(dex, usd, toDex = true)` was not gated. Main perp USDC parked on a listed HIP-3 dex ahead of the queue's request left its perp-to-spot transfer short; it failed silently (W6), the spot send after it too, and `lastFundsRequestBlock` was set. The key moved the USDC back after the request in the same block, so at every block start `_overdue` saw it as payable. | `regressions/queue/QueueOwedOnlyReduces.t.sol` |
| R21-2 | Medium   | An opening spot buy passed R12-5's gate (`CoreValuation.requireQueueCovered`), which counted spot free plus perp withdrawable against the queue's need plus the order, while a spot buy pays from spot alone and the request's spot send was sized on the block-start spot balance. The key sold the token back after the request.                                          | `regressions/queue/QueueOwedOnlyReduces.t.sol` |

The class: the queue's `_requestFunds` sizes its CoreWriter actions (perp to spot, then spot to HyperEVM) on the
block-start balances, so any trading-key action earlier in the same block that lowers spot or perp USDC fails the
request while the block's one request is spent, and the key can undo the action after it. Closing one door at a time
(R20-1 `moveUsdc`, then these two) left the next one open, so the fix is one rule, the owner's: **while the queue is
owed (`queueNeed > _cash()`), the trading key may only reduce.** One internal check, `OpenVaultBase._requireQueuePaid`
(reverts `QueueOwed(queueNeed − cash)`), is called from every entry point that can lower spot or perp USDC:

| Entry point (leader or strict-mode trading key)        | While the queue is owed                                                     |
| ------------------------------------------------------ | --------------------------------------------------------------------------- |
| `placeOrder`, opening (perp not reduce-only, spot buy) | `QueueOwed`, whatever margin is free                                        |
| `placeOrder`, reduce-only perp or spot sell            | Goes (raises the free USDC; never refused, review 12)                       |
| `cancelOrder`                                          | Goes (a cancel only releases a hold)                                        |
| `moveUsdc` (both ways; Agent mode too, leader only)    | `QueueOwed` (R20-1)                                                         |
| `moveDexUsdc` (both ways)                              | `QueueOwed` (R21-1; the move back also lowers a dex the request sweeps)     |

The other leader functions move no USDC off spot or perp except `withdrawFromCore`, which sends it to HyperEVM, where
it pays the queue (paced once per 10 s, R19-1); `deployToCore` only adds to HyperCore and already leaves the queue's
need on HyperEVM. An API vault's key trades on HyperCore directly and is trusted; of the contract's own entry points
only `moveUsdc` exists there, and it follows the rule. The rule replaces R12-5's coverage gate for opening orders:
`CoreValuation.requireQueueCovered`, `OpenVaultOps._requireQueueCovered` and the storage it kept (`openMarginInBlock`,
`openMarginBlock`, `openMarginBase`) are removed, nothing else used them. `queueNeed` is the need at the last pricing
call, as for R20-1: a rise since leaves at most one block's request exposed, and the request block itself can still be
broken (the queue owed nothing before the request), the next block's lands.

What it costs a leader: while a withdrawal waits on USDC from HyperCore (a block after the request when the USDC is
free there, longer while a closing round frees it) no new position, buy or USDC move; closing and cancelling stay free.
The terminal says so.

## Audit #1 (0xKube, December 2026)

A security review of commit `066aded` by a team member, GitHub issue #1 (not an outside audit). Each Critical and High
finding came with a Foundry proof of concept, kept in `contracts/test/audit/` and rewritten to assert the fixed
behaviour. Medium findings have no file of their own. Low and Info items are tracked in a separate issue. The full fix
for each row is in the [history log](history/security-review-2026-12.md), section "Audit #1".

| Id           | Finding                                                                       | Fix now                                                                                                            | Status                      | Test                                                   |
| ------------ | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------- | ------------------------------------------------------ |
| C-1          | A landed deposit counted as in flight again (NAV double count)                | An observed arrival is final; deposits and withdrawals wait (`NotReady`) while sent USDC is not shown on HyperCore | Fixed                       | `audit/C1_InFlightDoubleCount.t.sol`                   |
| H-1          | Platform trade fee charged on the unsized notional of a reduce-only order     | That trade fee removed                                                                                             | Fixed                       | `audit/H1_TradeFeeUnsizedOrder.t.sol`                  |
| H-1 (repeat) | The next factory's trading fee could drain a public vault                     | Fee capped at the order cap and paid by the leader's shares; closing orders pay nothing; IOC only                  | Fixed                       | `attack/TradeFeeDrain.t.sol`, `PlatformTradeFee.t.sol` |
| H-2          | Final price fixed once after a stop; later USDC paid to nobody                | Distribution in rounds; later USDC paid in a later round                                                           | Fixed                       | `audit/H2_FinalPriceLateUsdc.t.sol`                    |
| H-3          | The site opened any address as a vault and approved `maxUint256` to it        | The site checks `factory.isVault` and approves the exact amount                                                    | Fixed; residual accepted    | `audit/H3_RogueClone.t.sol`                            |
| H-4          | A HIP-3 dex with non-USDC collateral blocked the final price                  | No new tracking after a stop; a dex sweep is not counted as USDC asked for                                         | Fixed                       | `audit/H4_Hip3DexBlocksFinalPrice.t.sol`               |
| H-5          | The leader could pre-register the next revocation address                     | The address includes the last block hash; a used one is skipped                                                    | Fixed                       | `audit/H5_RevocationAddressPreburn.t.sol`              |
| H-6          | Closing-cost baseline mixed block-start and same-block values                 | Closing-cost holds removed (Model A)                                                                               | Superseded                  | —                                                      |
| H-7          | An unmeasurable closing-cost window charged 0                                 | Closing-cost holds removed (Model A)                                                                               | Superseded                  | —                                                      |
| H-8          | After a near wipe-out the share price had a few wei of precision              | Deposits refused below a share price of 1e-6 USDC (`MIN_DEPOSIT_PRICE`)                                            | Fixed                       | `audit/H8_SharePricePrecision.t.sol`                   |
| H-9          | A pre-created HyperCore account let anyone activate in the creation block     | No activation in the creation block, nor while the account is short of the seed                                    | Fixed                       | `audit/H9_PredictableVaultAddress.t.sol`               |
| H-10         | An unknown perp id in a strict market list made closes and stops revert       | `perpAssetInfo` read for every strict perp market                                                                  | Fixed                       | `audit/H10_UnknownPerpId.t.sol`                        |
| H-11         | Share price taken at a mark that can be pushed on a thin market               | Held perps valued at the worse of mark and oracle for the person trading shares                                    | Fixed                       | `audit/H11_MarkPushSharePrice.t.sol`                   |
| H-12         | A pushed mark liquidates a strict vault                                       | Total notional capped per vault (`maxExposureBps`), resting opening orders included                                | Fixed                       | `audit/H12_MarkPushLiquidation.t.sol`                  |
| M-1          | Closing-cost holds outside the NAV until settlement                           | Holds removed (Model A)                                                                                            | Superseded                  | —                                                      |
| M-2          | 25% HIP-3 cap checked against the block-start balance                         | The cap was removed (2026-12-21); the platform's dex allowlist is the guard                                        | Superseded                  | —                                                      |
| M-3          | A pushed HIP-3 mark costs more than the dex's 25% share                       | The dex allowlist is the guard                                                                                     | Residual accepted           | —                                                      |
| M-4          | Every sale tied to the oracle: a far mark blocks reducing                     | A day after a stop `emergencyClose` prices off the mark alone                                                      | Fixed; residual accepted    | —                                                      |
| M-5          | A tracked spot token priced and sold only by one perp's oracle                | `sellUntrackedSpot` sells a token whose oracle cannot be read                                                      | Fixed                       | `audit/M5_TrackedTokenLostOracle.t.sol`                |
| M-6          | The daily checkpoint rolled while a drawdown was being confirmed              | The checkpoint does not roll during a confirmation                                                                 | Fixed                       | —                                                      |
| M-7          | The leader withdrew on free USDC first, then stopped                          | The leader's withdrawal waits in the queue like any other                                                          | Superseded (closing rounds) | —                                                      |
| M-8          | Anyone could delay the payout of a stopped vault                              | Distribution in rounds (H-2)                                                                                       | Fixed                       | —                                                      |
| M-9          | 14–16 markets do not fit a small block                                        | Walks read only held markets; rounds and stop steps take 8 markets per call                                        | Fixed                       | `audit/M9_MarketsFitASmallBlock.t.sol`                 |
| M-10         | A queue owed more than the vault holds stopped at the first unpaid withdrawal | After a stop the distribution pays queued shares as any holder's                                                   | Superseded (distribution)   | —                                                      |
| M-11         | Agent mode: empty `closeFor` calls widened the band                           | `closeFor` removed                                                                                                 | Superseded                  | —                                                      |
| M-12         | The leader's entry fee was shared with the depositor who paid it              | Shares priced as if the fee were already in the vault                                                              | Fixed; residual accepted    | —                                                      |
| M-13         | Which margin summary 0x80F returns with isolated positions is undocumented    | Nothing to fix: a mainnet read (knowledge P7) shows cross and isolated together                                    | No change needed            | —                                                      |

Accepted residuals: H-3, a copy of the code deployed outside the factory still takes deposits sent to it directly, so
users rely on the factory's list; M-3, a misbehaving dex deployer can cost what the vault holds on that dex; M-4, before
a stop nothing can reduce a strict vault's position while its mark is further from the oracle than the band; M-12, a
deposit just in front of a large one takes its pro-rata share of that one's entry fee.


## Review 22, January 2027

An independent pass over the review-21 rule (`a74c3b6`): nothing High, Medium or Critical. No action is left that,
earlier in a block, lowers the spot or perp USDC the queue's request was sized on: reduce-only orders only free
margin, every allowlisted spot pair is quoted in USDC, deposits ask the same amount the queue would, and a resting
order's margin is already out of the block-start balances.

| Id    | Severity | Finding | Status | Test |
| ----- | -------- | ------- | ------ | ---- |
| R22-1 | Low      | A holder who withdraws more than the HyperEVM cash makes openings and USDC moves revert `QueueOwed` for that block, however much USDC is free on HyperCore; the request lands a block later and the leader trades again. Each block costs the griefer a withdrawal's close fee, gas and shares not yet queued. | Accepted by the owner (2 January 2027): the rule's documented cost, one block per withdrawal. | `attack/QueueOwedGriefBound.t.sol` (`test_accepted_R22_1_*`) |

## Review 23, January 2027

A pass over the code factory v6 was deployed from (`7a6043e`, reviews 19 to 22 in), with the CI, the mainnet-run
harness and the public docs: nothing High, Medium or Critical in the contracts. One Low in the contracts, below;
outside them the harness passed a typed keystore password to `cast` as an argument (fixed: an unlinked file read by
descriptor), `ci.yml` had no token permissions and `pages.yml` gave both jobs write permissions (fixed), and three
statements of the docs did not match the contracts (fixed). The fee cap that closes a whole record for 0 when the
close fee takes its entire payout (`VaultMath.closeFee` at most the payout; `_payRecord` pays a full record whatever
is left) needs the positions' notional to be about 1 / `closeFeeBps` times the exit value, a vault near insolvency at
high leverage, and is recorded here only.

| Id    | Severity | Finding | Status | Test |
| ----- | -------- | ------- | ------ | ---- |
| R23-1 | Low      | `OpenVaultQueue.withdraw` in a strict vault whose active set does not fit one call (`fits` false) still continues a closing round partly out: `_settleQueue` sets `due = open` whatever `s.mayStart` says, so the call walks all 30 assets for its price, pays on the side and sends the round's next chunk (8 orders, 16 looks). Chain estimate with 22 perps and 8 tokens: 2.77M (30 perps: 2.60M), over the 2.5M budget of a 3M small block, so while a round is partly out (up to four blocks, until anyone's `processWithdrawal` ends it) a withdrawal from such a vault does not fit a small block. No money at risk; the withdrawal goes through once the round is out. | Open (needs a factory deploy). Fix: `due = !emergency && open && s.mayStart`, so a non-fitting `withdraw` pays on the side and asks for funds and the chunks stay with `processWithdrawal`, whose walk is the chunk alone. | `regressions/queue/WithdrawDuringChunkedRound.t.sol` (`test_open_R23_1_*`, records the estimate over the budget; flip to `assertLe` with the fix) |
