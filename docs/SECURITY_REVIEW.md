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

## The model now (2026-12-31)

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
  share the same amount per round, queued shares as any holder's.
- **Draft public vaults.** A strict vault is created as a draft. Its leader adds markets with `listMarkets` and
  activates it with `start()`. Before that every pricing call reverts `NotStarted`; after it `listMarkets` reverts
  `AlreadyStarted`.
- **Spot.** At most 8 tokens tracked at once in either mode (`MAX_TRACKED_SPOTS`, `TooMany`); `reactivate` never takes
  the walks past 32 assets (`MAX_WALKED`); a slice under the 10 USD order minimum is grown to it only until the round
  covers the shortfall (R14-5); balances no order can sell are left out of the exit price (`unsellable`).
- **Pricing of held perps.** In a public vault a deposit and a withdrawal value held perps at the side of mark and
  oracle that is worse for the person trading shares, so a pushed mark gains nobody.

What it costs a user: a deposit is one transaction, plus a free permit signature the first time. A withdrawal is one
transaction when HyperEVM holds the USDC; otherwise anyone's later `processWithdrawal` pays it, in parts if the cash
comes in parts, each part at the price of its payment. Off each part come the close fee and, after a closing round, the
round fee. Shares wait out the lock-up and `coreCreditBlocks` after the holder's latest deposit.

## Reviews in order

Sections are those of the [history log](history/security-review-2026-12.md). Tests are under `contracts/test/`.

| #        | Date       | Reviewed                                                       | Findings                | Status now                                                                                           | Tests                                                                                                                                                                               |
| -------- | ---------- | -------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1        | 2026-12    | Internal review, two passes (§1–§7 and the three passes after) | 1.1–8.4                 | Done. 5.2 open: HYPE for gas, anyone tops up with `fundCoreGas`. §3's closing items superseded       | `Accounting.t.sol`, `ReviewFixes.t.sol`                                                                                                                                             |
| Audit #1 | 2026-12    | 0xKube (team member), `066aded`, issue #1                      | C-1, H-1–H-12, M-1–M-13 | Per row, [below](#audit-1-0xkube-december-2026)                                                      | `audit/`, `attack/`                                                                                                                                                                 |
| —        | 2026-12-25 | Design and owner decisions, `feat/no-market-caps`              | NC-1–NC-9, OD-1–OD-9    | `MAX_MARKETS` gone, `MAX_ACTIVE` 30; NC-5, NC-6 superseded; the token cap is back (R18-1)            | `ActiveMarkets.t.sol`, `PlatformTunables.t.sol`                                                                                                                                     |
| branch   | 2026-12-25 | Independent review of `feat/no-market-caps`                    | H-1–H-3, M-1, L-1, L-2  | Fixed, including the follow-up fixes (H-2, release on cancel, builder re-approval)                   | `regressions/markets/{ActiveSet,CancelRelease,LateActionFloors}.t.sol`, `regressions/queue/BacklogGas.t.sol`, `BuilderApproval.t.sol`                                               |
| 2        | 2026-12-25 | Second independent review                                      | R2-1–R2-7               | Fixed or accepted per row                                                                            | `regressions/fees/BuilderRate.t.sol`                                                                                                                                                |
| RA       | 2026-12-25 | Random-action campaign                                         | RA-1–RA-6               | Fixed                                                                                                | `invariant/StrictRandomRegressions.t.sol`                                                                                                                                           |
| 3        | 2026-12-26 | Third review                                                   | R3-1, R3-2, R3-F        | Fixed                                                                                                | `regressions/markets/PruneDust.t.sol`, `regressions/queue/{InFlightDeposit,RoundWalkSlot}.t.sol`, `regressions/stop/DistributeGas.t.sol`, `invariant/StrictRandomRegressions.t.sol` |
| 4        | 2026-12-29 | CI campaign seed                                               | R4-1                    | Fixed                                                                                                | `invariant/StrictRandomRegressions.t.sol`                                                                                                                                           |
| 5        | 2026-12-29 | PR #61, trading fee                                            | R5-1, R5-1b, R5-2, R5-3 | Fixed                                                                                                | `regressions/fees/{TradeFeePrice,TradeFeeDepositInFlight,TradeFeeLateSend}.t.sol`                                                                                                   |
| 6        | 2026-12-29 | PR #61 after the fifth pass                                    | R6-1–R6-4               | Fixed                                                                                                | `regressions/markets/DustOnlyVault.t.sol`, `regressions/fees/TradeFeeLockedLeader.t.sol`, `attack/TradeFeeSoundness.t.sol`                                                          |
| 7        | 2026-12-29 | PR #61 after the sixth pass                                    | R7-1–R7-3               | Fixed                                                                                                | `regressions/fees/ReferrerLock.t.sol`                                                                                                                                               |
| 8        | 2026-12-29 | Campaign seed 0xdead                                           | R8-1, R8-2              | Fixed                                                                                                | `invariant/StrictInvariants.t.sol`                                                                                                                                                  |
| 9        | 2026-12-30 | PR #61 after the eighth pass                                   | R9-1–R9-4               | R9-1 fixed; R9-2–R9-4 were checks                                                                    | `Referrals.t.sol`                                                                                                                                                                   |
| 10       | 2026-12-30 | Model A rewrite                                                | Findings 1–21           | Model A superseded; its proofs of concept kept where the attack still applies                        | `regressions/queue/{LeaverPricing,AgentWithdrawGas}.t.sol`, `regressions/stop/{CoreVaultExit,DistributeFee}.t.sol`, `regressions/Misc.t.sol`                                        |
| 11       | 2026-12-30 | Outside review, `f577285`                                      | R11-1–R11-5             | R11-1 to R11-3 fixed; R11-5 removed with fill reading                                                | `regressions/queue/{AgentQueuedList,InFlightGrief,QueueOwedSameBlock}.t.sol`, `attack/LeaverAttacks.t.sol`                                                                          |
| 12       | 2026-12-30 | Outside review, `2078e6d`                                      | R12-1–R12-7             | R12-1 (the leader is never refused) and R12-5 (queue gate) kept; the rest removed with swing pricing | `regressions/queue/{AgentSmallSlice,QueueOwedAcrossBlocks}.t.sol`                                                                                                                   |
| 13       | 2026-12-31 | Outside review                                                 | R13-1–R13-3             | Closed by removing fill attribution                                                                  | `regressions/queue/PaidWhenPaid.t.sol`                                                                                                                                              |
| 14       | 2026-12-31 | Review of swing pricing, `303c107`                             | R14-1–R14-5             | R14-1, R14-5 fixed; R14-2 accepted (API vaults); R14-3 moot; R14-4 closed by pay at fulfilment       | `regressions/queue/{AgentRoundList,ClosingCostGap}.t.sol`                                                                                                                           |
| 15       | 2026-12-31 | Review of the fixed-amount claim                               | R15-1–R15-3, A1         | Led to pay at fulfilment                                                                             | `regressions/queue/FallWhileQueued.t.sol`, `attack/LargeLeaverThinMarket.t.sol`                                                                                                     |
| 16       | 2026-12-31 | Review of the closing charge                                   | R16-1, R16-2            | Charge removed, round fee added                                                                      | `regressions/fees/{CloseFee,RoundFee}.t.sol`                                                                                                                                        |
| 17       | 2026-12-31 | Review of `c8fc303`, strict fees                               | R17-1–R17-3             | R17-1 (band-edge counterparty), R17-2 (same-block round fee) accepted; R17-3 sound                   | `regressions/fees/StrictFees.t.sol`                                                                                                                                                 |
| 18       | 2026-12-31 | Review of draft public vaults                                  | R18-1                   | Fixed in `00ea23c`                                                                                   | `attack/DraftAttacks.t.sol`, `regressions/markets/{DraftListWalk,TrackedSpotGas}.t.sol`, `DraftVault.t.sol`                                                                         |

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
