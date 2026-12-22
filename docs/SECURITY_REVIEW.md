# Security review, December 2026

Status as of the fixes after two internal reviews and review #1 by 0xKube (last section); the invariant suite and the fuzz campaigns (512 runs × 100 calls, several seeds) pass on every "done" item. The end-to-end run on a local devnet was not repeated after review #1.

Internal review of `contracts/src`: two independent passes (economic attacks; HyperCore semantics), checked against
the code and the Hyperliquid docs. Each item lists the fix that keeps the no-backend rule (no keepers, relayers or
servers; anyone-callable functions are fine). Status: **done**, **open**, or **decision** (needs a product choice).

## 1. NAV sources

| # | Issue | Fix | Status |
|---|---|---|---|
| 1.1 | `trackSpot(token, spotIndex)` did not check that the pair is the token's: a worthless token priced by the UBTC pair inflated the NAV, then the performance fee and an inflated withdrawal took real USDC. Works in strict mode. | `spotInfo(spotIndex).tokens == [token, USDC]` or revert `SpotMismatch`. | done |
| 1.2 | A non-existent dex, spot pair or HyperCore vault added by the leader made every NAV read revert: deposits and withdrawal requests frozen for good. | `addPerpDex`, `trackSpot`, `trackCoreVault` read the precompile once, so a bad entry reverts when added. A strict vault's perp markets are read the same way at creation (`perpAssetInfo`, audit H-10). | done |
| 1.3 | Strict mode: `addMarket` let the leader add any asset id after deposits, including spot pairs (`10000 + k`, banded by an unrelated HIP-3 perp's oracle) and HIP-3 perps (oracle set by the dex deployer), then trade them against their own account. | `addMarket` removed; markets fixed at creation; HIP-3 refused. | done |
| 1.4 | Spot in strict mode had no safe price. | Factory allowlist `setSpotMarket(spotIndex, oraclePerp)`; each pair is banded by the same coin's perp oracle and valued at that oracle only (no spot-book price, knowledge R16); `moveUsdc` funds spot orders. | done (contracts); site: terminal spot orders, `moveUsdc`, admin form are open |
| 1.5 | Tracked spot without an oracle is valued at the spot price minus 10%: a thin book can be pumped for one block before a withdrawal. | Since 9.1 only pairs the factory allows (each with a perp oracle) can be tracked, valued at the perp oracle only; a token without an oracle counts 0. | done |
| 1.6 | HIP-3 dexes in Agent mode: the deployer sets the oracle (can liquidate the vault into a colluding account); their collateral cannot be moved back for withdrawals; non-USDC collateral is added 1:1. | `recover` kind 1 moves free USDC back from an untracked dex; closes handle HIP-3 asset ids. After a stop `addPerpDex`, `trackSpot` and `trackCoreVault` are refused, a dex sweep is not counted as USDC asked for, and the distribution runs in rounds, so a dex whose collateral cannot move no longer blocks it (audit H-4). A factory allowlist of dexes, or no HIP-3 in pooled vaults, is still a decision. | partly |

## 2. Pricing time

| # | Issue | Fix | Status |
|---|---|---|---|
| 2.1 | Assumed: the live NAV lags CEX prices by seconds, so one could enter before a known move and leave two blocks later. Rejected: no source shows such a lag (knowledge M5). | Was: two-step pricing, 10 s between request and settlement, at the worse of the two prices. Replaced: the delay was removed by product decision. Deposits and withdrawals are priced at once at the live share price, as on Hyperliquid's own vaults (knowledge V1), with an optional lock-up the leader sets at creation (`lockupSeconds`, up to 7 days; locked shares cannot be withdrawn; shares are never transferable). Tracked spot is valued at the perp oracle only, so a push on a spot book does not move the price. | replaced; the stale-oracle window (the oracle updates about every 3 s, knowledge M1, M3) is accepted, as Hyperliquid does |

## 3. Withdrawals

| # | Issue | Fix | Status |
|---|---|---|---|
| 3.1 | The amount is fixed before closing; closes use IOCs up to `closeSlippageBps` (≤ 10%) from the oracle while only `closeFeeBps` (≤ 1%) is charged. Remaining holders pay the rest; a withdrawer with their own resting order on a thin book captures it. | Charge the worst case (slippage bound + taker fee) once at request, lower the cap to ~1%, retries free. | done: the worst case (slippage cap + taker fee + close fee) is charged once, when the withdrawal is made; the cap is now 3% (was 10%); close prices are set off the worse of oracle and mark. Strict mode then keeps only the measured cost; a window that cannot be measured keeps the whole worst case, and the measurement takes `perpOut` as of the block's start (audit H-6, H-7) |
| 3.2 | `processWithdrawal` charges the close fee on the notional it tried to close, again on every call, by anyone. Unfilled or still-queued IOCs let a griefer shrink a withdrawal to dust in under a minute. | Fee once at request; retries free and spaced by ≥ N seconds. | done: retries are free; a new round needs the previous one sent and 30 s |
| 3.3 | The retry fraction is computed from perp margin and applied to spot and HLP too: a retry can sell all spot. | Fraction of the whole Core value. | done: a retry closes what is missing as a fraction of all closable value |
| 3.4 | Payouts are not in order: a later withdrawal can take USDC bridged for an earlier one. | Pay oldest first. | done: payouts strictly in request order (payHead, cumulative owed) |
| 3.5 | Withdrawals paid from free margin close nothing: the first out leaves the rest at higher leverage; later ones pay the closes. | Close pro rata whenever the withdrawal raises the remaining leverage. | done for withdrawals over 10% of NAV (they always close their share); smaller ones can still raise leverage a little each |
| 3.6 | Closing every listed market in one transaction does not fit a 3M-gas small block beyond ~15 markets; an API key can open dust in 20. | Record the withdrawal first, close in chunks. | done: closeFor closes market by market, as many per call as fit; a strict vault, which closes all its markets in one call, lists at most 8 (was 32, audit M-9) |
| 3.7 | The freed-margin transfer is sent behind the closing orders in the same transaction; CoreWriter delays orders (and maybe all actions), so the transfer can run first and fail, taking the bridge of free USDC with it. Spot `hold` is counted as free. | Send only what is free now (`total - hold`); pull freed margin on a later call. | done: only free USDC (spot minus holds, withdrawable) is sent; freed margin is picked up by a later call |

## 4. Emergency stop

| # | Issue | Fix | Status |
|---|---|---|---|
| 4.1 | `emergencyReduce`: anyone sends reduce-only IOCs of any size up to 5% from the oracle and fills them with their own resting order. | Contract-sized pro-rata close with a price band that widens over time (Dutch auction). | done: emergencyClose, 25% steps a minute apart, band from 0.5% widening 0.5%/h to 5% |
| 4.2 | Anyone triggers the stop for 10 USDC: request a withdrawal and never call `processWithdrawal` after the USDC arrives; after 24 h it is "overdue". | In the overdue branch pay it if the USDC is there; count overdue only while Core cannot free the funds. | done: overdue only if HyperEVM cash and free HyperCore USDC cannot pay it and everything before it |
| 4.3 | The drawdown trigger reads one block: a one-block dip stops the vault for good. A daily rolling checkpoint lets a slow bleed under the limit run forever. | Two reads minutes apart; a second limit from the high-water mark over 7–30 days. | done: a drawdown must hold 10 min; 2x the limit below the highest daily checkpoint also counts; a drawdown is forgotten only after two readings above the limit 10 blocks apart, and the daily checkpoint does not roll while one is being confirmed (audit C-1, M-6) |
| 4.4 | The leader can trigger the stop and exit first (the minimum-share check is skipped). | Leader exits after the others in a stop they triggered. | done: after a stop nobody withdraws; every holder, the leader too, is paid in the same distribution rounds. Before a stop the leader's withdrawals always close their share, so the leader cannot leave on free USDC and then stop (audit M-7) |
| 4.5 | Revoking the API key at the stop cannot be retried if the CoreWriter action fails. | Anyone can resend the revoke. | done: revokeAgent() by anyone during a stop; each revocation registers a fresh address derived from the vault, a counter (`revocations`) and the last block hash, not `0x…dEaD` (knowledge A13, R1); an address already used is skipped, so the leader cannot register it in advance (audit H-5) |

## 5. Freezes

| # | Issue | Fix | Status |
|---|---|---|---|
| 5.1 | Any EVM↔Core transfer blocks deposits, withdrawal requests and the drawdown check for 2 blocks. A 1-wei deposit, `processWithdrawal`, or the leader's `withdrawFromCore` every other block freezes them indefinitely. | Track amounts in flight and add them to the NAV instead of a global lock. | done: no global lock; USDC sent to HyperCore counts in its block. An arrival once seen is final; no USDC leaves HyperCore while a deposit is unseen in flight, and none is sent in within 10 blocks of USDC leaving (audit C-1) |
| 5.2 | HYPE on Core pays every Core→EVM transfer; it can be spent down (and in Agent mode sold or staked by the key). | Top it up from HyperEVM inside the transfer. | open: anyone can top up with fundCoreGas; no automatic top-up yet |

## 6. Agent mode

An approved API key can, per the Hyperliquid docs and a third-party mainnet test: trade any market at any price
(including buying a token the leader created), move funds between the account's dexes and spot (`agentSendAsset`),
deposit the account into any Hyperliquid vault (`vaultTransfer`), stake HYPE and switch the account to unified or
portfolio margin (`agentSetAbstraction`). None of this can be limited by the contract.

Money the key moves within the account is recoverable by anyone (`recover`, done):

| Where | Recovery | Stops the vault (Agent mode) |
|---|---|---|
| Untracked Hyperliquid vault | `vaultTransfer` out once its lock ends (1 day, HLP 4) | yes: only the key can deposit the account there |
| Staking balance | staking withdraw (HyperCore's unstaking queue) | yes |
| Lending (Earn) | withdraw the whole supply | yes |
| HIP-3 dex balance | `sendAsset` free USDC to the default dex | no: anyone can send USDC there |
| Sub-account | `sendAsset` its free perp and spot USDC | no: anyone can send USDC there |
| Account mode | set standard mode | no: the mode cannot be read |

Not recoverable: deposits into a HIP-3 dex's backstop liquidator (no CoreWriter action for it, 1000-USDC steps),
anything bought from or sold to another account (the money has left), fees burned by `reserveRequestWeight`, priority
gossip bids or deploy auctions, and a referrer code the key sets first.

| Option | What it means | Status |
|---|---|---|
| A | Strict mode only, with an EVM session key for the leader's bot. | decision |
| C | Key on a separate desk account capped at the leader's own stake; desk losses burn the leader's shares first. | decision; a capped desk only works if positions are sized to the desk, not the vault |

## 7. Other

| # | Issue | Fix | Status |
|---|---|---|---|
| 7.1 | Strict orders: the band is up to 10% around the oracle, per-order cap only. A leader can trade a listed thin market against their own account within the band. | Check against the book (`bbo` precompile), cap the band at 1–2%, cap notional per window, factory market allowlist. | partly: the band cap is now 2% (was 10%); total perp notional is capped at 3x the NAV (`MAX_EXPOSURE_BPS`, audit H-12); deposits and withdrawals wait while a held perp's mark is more than 1% from its oracle (`MARK_BAND_BPS`, audit H-11). No order-book check, notional window or main-dex market allowlist yet |
| 7.2 | The performance fee is taken at any `checkpoint()`, on a transient mark spike. | Use the lower of the live and a lagged price. | done: the fee is taken on the lower of the price now and 10 min earlier |
| 7.3 | New HyperCore accounts may default to unified account mode, where per-dex perp states "are not meaningful" and the NAV formula may double count. | Set standard mode (CoreWriter action 16) on `activate`; `recover` sets it again. | done |
| 7.4 | `VaultAccount`: the first deposit creates the Core account and sends `vaultTransfer` in the same block, which HyperCore rejects. The USDC stays on Core (recoverable) instead of entering the vault. | Two steps: bridge first, invest in a later block. | done: first deposit arrives, investPending() from the next block |
| 7.4a | `VaultAccount.withdraw` sent the vault withdrawal, perp to spot and spot to HyperEVM in one transaction. HyperCore runs the vault transfer about 4 s after the others, so both transfers were refused and the USDC stayed on HyperCore with no button on the site to move it (issue #5, reported by 0xKube). | `withdraw` only takes the money out of the vault; the owner's `collect` sends free USDC to HyperEVM; the site offers it whenever USDC waits on HyperCore. The test simulator now runs vault transfers 4 s late (`LateVaultCoreWriter`). | done: `VaultAccount.test_withdraw_sendsOnlyTheVaultTransfer_collectMovesTheMoneyOnceOut` |
| 7.5 | OpenVault was 24.4 KB of 24.576 KB. | Split: OpenVault (22.9 KB) forwards the queue to OpenVaultQueue (23.8 KB), leader and trading functions to OpenVaultOps (20.2 KB), and the stop, distribution and recovery to OpenVaultStop (19.2 KB), by DELEGATECALL over one storage base. | done |

## Checked and fine

First-depositor inflation (dead shares plus seed; since audit H-9 a vault cannot activate in its creation block, where the seed is still in flight), share and fee rounding (while the share price has digits: deposits are refused below 1e-6 USDC a share, audit H-8), the performance-fee mint, reentrancy, the
`maxPrice`/`minAssets` guards, agent replacement pruning the old key, tick and lot rounding, and
the $10 minimum (a reduce-only order that closes the whole position is exempt, which is what the code sends).

## Found while fixing

| # | Issue | Fix | Status |
|---|---|---|---|
| 8.1 | A withdrawal made without closing could stay unpaid for good if the free USDC it counted on was traded away afterwards. | Free cash when the withdrawal is made is net of what earlier withdrawals are owed; closeFor works for such a withdrawal too, sized to what is missing. | done |
| 8.2 | A deposit's USDC was margin before its shares existed: a loss in those seconds was paid partly by the newcomer, and with NAV at zero the deposit could be neither settled nor refunded. | Was: deposits waited on HyperEVM apart from the vault's money. Now shares are minted in the deposit transaction, before the USDC becomes margin, and a deposit into a vault with nothing left reverts (`VaultInsolvent`). | done |
| 8.3 | Cancelling an escrowed withdrawal (below its minAssets) could put the leader under their minimum share. | No escrow and no cancel any more: `withdraw` burns at once and reverts below `minAssets`; the leader's minimum share is checked on the shares left after the burn. | done |
| 8.4 | The deposit mock in tests credited HyperCore at once; HyperCore credits after the EVM block. | Mock queues credits to the end of the block, as on HyperCore; tests activate vaults a block after creation. | done |

## Second review (of the rewritten code)

| # | Issue | Fix | Status |
|---|---|---|---|
| 9.1 | `trackSpot` accepted any token with a USDC pair, valued at its spot price less 10%: a leader could price a token of their own on a thin book and lift the NAV, in Strict mode too. | `trackSpot` only for pairs the factory allows (each with a perp oracle); a token without an oracle is valued at 0. | done |
| 9.2 | USDC moved to HyperCore in the same block was not counted as free, so pushing idle cash across just before a settlement forced a small withdrawal to pay for closing. | Free cash includes USDC in flight. | done |
| 9.3 | Each unpaid withdrawal could start a closing round sized to the whole shortfall: many tiny ones could close most of the book. | A round closes the withdrawal's own part of what is missing. | done |
| 9.4 | `emergencyClose` with a market listed twice closed it twice in one step; an empty call used up the step for every market. | Markets must be strictly increasing; each market has its own step timer. | done |
| 9.5 | One payout the USDC contract refuses (a blacklisted owner) froze every withdrawal behind it. | Refused payouts and refunds are held for the owner (`claimHeld`); the queue moves on. | done |
| 9.6 | A drawdown seen once stayed "seen" through a recovery, so two separate dips could stop the vault. | Was: any sync above the limit forgets it. Now only two readings above the limit 10 blocks apart forget it (audit C-1). | done |
| 9.7 | A large holder could donate USDC just before settling someone's deposit to make them overpay. | The depositor sets `maxPrice`; above it the deposit reverts. | done |
| 9.8 | Splitting a large withdrawal into pieces under 10% of NAV avoided closing. | Withdrawals that close nothing add up over a day against the 10%. | done |
| 9.9 | Minor: a long queue reverted on the batch limit; deposits pending at a stop were minted into it (no pending deposits any more); a drawdown limit under 1% could trip on the account fee; `recover` could sweep a dex the leader trades on; a second first-deposit could redirect the first; spot "reduce-only" orders skipped the size cap in Strict mode; anyone could spam `withdrawFromCore` in a stop. | Progress kept; refunded; floor of 3%; tracked dexes refused; same target required; cap applied; spaced 10 s. | done |

## Third pass: fewer signatures (`OpenVaultQueue`)

| Finding | Fix | Test |
|---|---|---|
| A crash in the 10 s after a deposit made the depositor buy in at the old price (a vault going to near zero took almost all of it) | No longer applies: the delay is gone and a deposit mints at the live price, reverting above `maxPrice` | `BetweenSteps.test_deposit_pricePastLimit_reverts`, `test_deposit_withinLimit_sharesAtLivePrice` |
| USDC brought for a withdrawal could be sent back to HyperCore by the next deposit's `_deployIdle` or the leader's `deployToCore` | What withdrawals are owed (`totalOwed`) is kept out of `idleAssets` | `BetweenSteps.test_withdraw_leaderCannotRedeployOwedUsdc` |
| A call that paid its own withdrawal returned before asking HyperCore for the rest of the queue | `withdraw` and `processWithdrawal` always ask for what the whole queue is owed (`totalOwed`) | `BetweenSteps.test_withdraw_sameBlock_allPaid` |
| A second request within 10 s was not brought over (the funds request was rate-limited by time) | Once per block instead: the precompiles only lag within a block | same |
| A permit seen in the mempool and used first would make `depositWithPermit` revert | The permit call is tried; with the allowance already set the deposit goes on | `UserFlow.test_depositWithPermit_frontRunPermitStillDeposits` |

| HyperCore's account fee showed as the vault's first loss (−$1 PnL, share price 0.9995) | At activation the leader's shares are cut to what the seed is worth on HyperCore, read from the account itself | `OpenVault.test_activation_accountFeeComesOutOfTheLeadersSeed` |
| Activation was a second transaction for every leader | Every call that needs activation activates first once the HyperCore account exists (`_whenActivated`); it runs before the call does anything, so no shares but the leader's exist and nothing has traded | `UserFlow.test_firstDepositActivates`, `test_firstOrderActivates`, `test_activationHappensOnce` |
| The site's deposit cap, closing rule and drawdown check differed from the contract | One module (`web/lib/vaults/math.ts`) on constants generated from the Solidity sources | `UserFlow.test_siteDepositCapMatchesTheContract`, `web/lib/vaults/math.test.ts` |

A deposit pays at most `ON_THE_SIDE` (5) waiting withdrawals, so it never pays for a long queue.

## Fourth pass: instant pricing and the open risks

The settlement delay was removed (item 2.1). Fixes for risks in `docs/knowledge/open-risks.md`:

| Finding | Fix | Test |
|---|---|---|
| Waiting for a settlement cost every user a second transaction | `deposit` mints at once; `withdraw` burns and fixes the amount at once and pays in the same call when HyperEVM holds the USDC; `liquidityBufferBps` (up to 20% of NAV) keeps USDC there for that | `OpenVault.test_deposit_mintsAtTheLivePriceAtOnce`, `UserFlow.test_withdraw_withBuffer_paidInTheSameTransaction`, `test_withdraw_noBuffer_paidByOneLaterCall` |
| Instant pricing lets a deposit and a quick exit trade the oracle lag | Optional lock-up (`lockupSeconds`, up to 7 days) from the latest deposit; locked shares cannot be withdrawn; shares are never transferable | `BetweenSteps.test_lockup_blocksWithdrawAndTransferUntilItEnds`, `test_lockup_restartsOnDeposit` |
| R1: the stop registered `0x…dEaD`, an existing HyperCore user, which action 9 may ignore | A fresh address derived from the vault, a counter and the last block hash on every revocation; used addresses skipped (audit H-5) | `UserFlow.test_stop_revokesToAFreshAddress`, `StrictAndEmergency.test_revokeAgent_anyoneCanResendInAStop`; testnet item 37 |
| R2: USDC borrowed by the key raised the NAV | `coreValue` subtracts `borrowLendUserState(...).borrow.value` for USDC, read with a fixed 30k gas allowance; a failing read means no debt | `Recovery.test_borrowedUsdcDoesNotRaiseTheNav` |
| R4: activation could burn most of the leader's shares if the account existed before the seed landed | Activation reverts (`NotActivated`) in the creation block (audit H-9) and while the account is short of the seed by more than `MAX_ACTIVATION_CUT` (1 USDC, the account fee) | `UserFlow.test_activation_waitsForTheSeed` |
| R8, R10: `recover` asked a sub-account for more than it could move, and missed its HIP-3 dex balances and account mode | Kind 3 sets the sub-account to standard mode and uses `withdrawable` for its main-dex margin; kind 6 sweeps a sub-account's free USDC on a HIP-3 dex | `Recovery.test_subAccount_marginInPositionsStaysOut`, `test_subAccount_modeSetBackToStandard`, `test_subAccount_hip3DexPulledBack` |
| R11: untracked spot tokens could not be sold after a stop | `sellUntrackedSpot`: anyone sells 25% of the token on its own book per step, once a minute per token, within the emergency band under the spot price | `SpotMarkets.test_untrackedSpotSoldAfterAStop` |
| R16: tracked spot was valued at min(spot price, perp oracle), so a push on the spot book lowered the price | Valued at the perp oracle only | `SpotMarkets.test_spotBookPushes_doNotMoveTheNav` |

## Costs this puts on users

- A deposit is one transaction (plus a free permit signature when the vault has no allowance); its shares are minted in it.
- A withdrawal is one transaction when HyperEVM holds the USDC; otherwise a second transaction a few seconds later (`processWithdrawal`, which anyone can send), unless another transaction paid it first. One whose closes do not free enough USDC may need more.
- Shares in a vault with a lock-up cannot be withdrawn until it ends (shares are never transferable); each deposit restarts the depositor's lock.
- A withdrawal that closes positions has the worst case of closing held back: at 8x leverage and the site's default 1% slippage cap (plus the 0.05% taker and 0.05% close fee) that is about 9% of the amount. In strict mode the measured cost is kept and the rest comes back as a second payout; when the cost cannot be measured, the whole hold is kept. The leader's slippage setting decides the bound; lower is cheaper for leavers but may need retry rounds on thin books.
- A holder's shares cannot be withdrawn for 10 blocks (a few seconds) after their latest deposit.
- In strict mode deposits and withdrawals revert (`MarkOffOracle`) while a perp the vault holds trades its mark more than 1% from its oracle; they go through once it is back.

## Audit #1 (0xKube, Dec 2026)

Security review of commit `066aded` by a team member, GitHub issue #1 of OpenVaultsX/app (not an outside audit). Each Critical and High finding came with a
Foundry proof of concept; they are kept as regression tests in `contracts/test/audit/`, rewritten to assert the
fixed behaviour. Medium findings have no file of their own.

| Id | Finding | Fix | Test |
|---|---|---|---|
| C-1 | A landed deposit counted as in flight again after the vault's own HyperCore→HyperEVM transfer (NAV double count); one reading above the limit reset the drawdown stop | `_settleInFlight` makes an observed arrival final; no HyperCore→HyperEVM transfer while a deposit is unseen in flight; no deposit sent to HyperCore within `CORE_CREDIT_BLOCKS` of USDC leaving it (it stays on HyperEVM, counted in the NAV); deposits in one block add up against one baseline; shares wait `CORE_CREDIT_BLOCKS` after the holder's latest deposit (`depositBlock`); a drawdown is forgotten only after two readings above the limit `CORE_CREDIT_BLOCKS` apart, never by `_sync`. Found while fixing it: a loss or money parked by the key in the block the credit lands, with no call to the vault in it, made the deposit count again; now deposits and withdrawals wait (`NotReady`) while USDC sent in an earlier block is not shown on HyperCore, at most `CORE_CREDIT_BLOCKS` | `C1_InFlightDoubleCount.t.sol`, `OutsiderAttacks.t.sol` |
| H-1 | Platform trade fee charged on the unsized notional of a reduce-only order | Trade fee removed: no `setPlatformTradeFee`, no `platformTradeFeeBps`, no `TradeFeeTaken` | `H1_TradeFeeUnsizedOrder.t.sol` |
| H-2 | Final price fixed once after a stop; USDC that arrived later was paid to nobody | Distribution in rounds (`paidPerShare`, `holderPaidPerShare`, `distributionOwed`); shares are not burned; USDC that arrives later is paid in a later round (at least 10 USDC); `finalPrice` removed. A call that asks HyperCore for USDC pays it a block later, so `distribute` has to be called again after a call that paid nothing; the stop panel keeps its button on | `H2_FinalPriceLateUsdc.t.sol` |
| H-3 | The site opened any address as a vault and approved `maxUint256` to it | The site checks `factory.isVault` before showing the deposit form and the terminal, and approves the exact amount. Accepted residual: a copy of the code deployed outside the factory still takes deposits sent to it directly, from a phishing page or a block explorer. A check in `initialize` would not help, since the copy can drop it; as with any open-source protocol, users rely on the factory's list | `H3_RogueClone.t.sol` |
| H-4 | A tracked HIP-3 dex with non-USDC collateral blocked the final price | `addPerpDex`, `trackSpot`, `trackCoreVault` refused after a stop; a dex sweep is not counted as USDC asked for; the first round needs only `onlyDust` | `H4_Hip3DexBlocksFinalPrice.t.sol` |
| H-5 | The leader could register the next revocation address in advance, so no stop could start | The revocation address includes the last block hash, and a used one is skipped | `H5_RevocationAddressPreburn.t.sol` |
| H-6 | Closing-cost baseline mixed the block-start `rawUsd` with a same-block `perpOut` | Baseline and settlement use `perpOut` as of the block's start; a window with a perp USD move within `CORE_CREDIT_BLOCKS` before the closes is not measured | `H6_CloseCostStaleBaseline.t.sol` |
| H-7 | An unmeasurable closing-cost window charged 0 | Such a window (sends within `CORE_CREDIT_BLOCKS` before; sends, deposits, closes or orders after; an hour boundary) keeps the whole worst case, except when the leader's orders spoiled a non-leader's window (nothing is charged); the measurement no longer expires after `CORE_CREDIT_BLOCKS` | `H7_CloseCostVoided.t.sol` |
| H-8 | After a near wipe-out the share price had a few wei of precision | Deposits refused below a share price of 1e-6 USDC (`MIN_DEPOSIT_PRICE`); `SafeCast` on the stored close fraction | `H8_SharePricePrecision.t.sol` |
| H-9 | A pre-created HyperCore account let anyone activate in the creation block | No activation in the creation block; activation also waits while the account is short of the seed by more than HyperCore's 1 USDC account fee (was 5 USDC, which an account funded with nearly the whole seed could use) | `H9_PredictableVaultAddress.t.sol` |
| H-10 | An unknown perp id in a strict market list made every close and every stop revert | `perpAssetInfo` read for every strict perp market at creation | `H10_UnknownPerpId.t.sol` |
| H-11 | Share price taken at a mark that can be pushed on a thin market | Strict vaults refuse deposits and withdrawals while a held perp's mark is more than 1% from its oracle (`MARK_BAND_BPS`). Accepted residual: within the 1% band a deposit or withdrawal at a pushed mark can still move up to L × X (at most 3%) of its own amount from the other holders, likely as on Hyperliquid's own vaults, whose deposit price the docs leave unstated (presumably equity at the mark, knowledge V1); a vault's markets are fixed and public, so depositors see which markets it trades | `H11_MarkPushSharePrice.t.sol` |
| H-12 | A pushed mark liquidates a strict vault; per-order caps add up to the market's top leverage | Total perp notional of a strict vault capped at 3x the NAV (`MAX_EXPOSURE_BPS`). The cap also counts opening IOCs the positions have not grown by yet (orders in one block were a way round it) and every resting opening order until `cancelOrder` releases it by its client id (`CloidRequired` without one); a filled resting order counts twice until then | `H12_MarkPushLiquidation.t.sol`, `H11_MarkPushSharePrice.t.sol` |
| M-1 | Closing-cost holds outside the NAV until settlement | Deposits are priced with the holds counted (`totalHeld`) | — |
| M-2 | 25% HIP-3 cap checked against the block-start balance | Was: one `moveDexUsdc` to a dex per `CORE_CREDIT_BLOCKS`. The cap itself was removed later (2026-12-21): the platform's dex allowlist is the guard | — |
| M-3 | A pushed HIP-3 mark costs more than the dex's 25% share | Covered by the H-11 mark band, which includes HIP-3 perps the vault holds; the 25% cap is gone since 2026-12-21, so a misbehaving deployer can cost what the vault holds on that dex | — |
| M-4 | Every sale tied to the oracle: a far mark blocks reducing | A day after a stop `emergencyClose` prices perp closes off the mark alone | — |
| M-5 | A tracked spot token priced and sold only by one perp's oracle | `sellUntrackedSpot` sells a tracked token whose oracle cannot be read, stopped or not (a quarter a minute, banded under the highest spot price seen), and any tracked token a day after a stop | `M5_TrackedTokenLostOracle.t.sol` |
| M-6 | The daily checkpoint rolled while a drawdown was being confirmed | The checkpoint does not roll while a confirmation is in progress | — |
| M-7 | The leader withdrew on free USDC first, then stopped | The leader's withdrawals always close their share | — |
| M-8 | Anyone could delay the payout of a stopped vault | Distribution in rounds (H-2): late USDC no longer holds back the first round | — |
| M-9 | 14-16 markets do not fit a small block | `MAX_MARKETS` 32 → 6. Measured: a withdrawal closing 6 markets is about 2.15M gas at the chain's precompile and CoreWriter costs (8 would be about 2.6M), the stop about 1.3M, of a 3M small block | `M9_MarketsFitASmallBlock.t.sol` |
| M-10 | A queue owed more than the vault holds stopped at the first withdrawal it could not pay | After a stop the head of the queue takes partial payment | — |
| M-11 | Agent mode: empty `closeFor` calls widened the band | A retry round counts as done only for a call that lists markets | — |
| M-12 | The leader's entry fee was shared with the depositor who paid it | Shares are priced as if the fee were already in the vault, so it goes only to existing holders | — |
| M-13 | Which margin summary 0x80F returns with isolated positions is undocumented | Not fixed in code; testnet item 48 | — |

New structure: the stop, distribution and recovery moved to a third shared module, `OpenVaultStop`; the `OpenVault`
constructor takes `(ops, queue, stop)`. Low and Info items are tracked in a separate issue.
