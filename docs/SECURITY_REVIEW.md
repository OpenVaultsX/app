# Security review, December 2026

This file is the chronological log of reviews, findings and fixes (sections in the order they happened, indexed in "Reviews in order" below; review #1 by 0xKube is "Audit #1"). The current status of every risk, with the test that covers it, is one row of `docs/knowledge/open-risks.md`; where the two differ, that table is current. The invariant suite and the fuzz campaigns pass on every "done" item (the last run is in "Draft public vaults", Checks). The end-to-end run on a local devnet was not repeated after review #1; the mainnet rehearsal is `docs/MAINNET_RUN.md`.

Audit: the public, checkable record of what is deployed (fingerprint of the audited version, bytecode match against the chain, tests, static analysis, AI reviews, attested by the workflow) is `contracts/audit/`; how to verify it is [contracts/audit/README.md](../contracts/audit/README.md).

Internal review of `contracts/src`: two independent passes (economic attacks; HyperCore semantics), checked against
the code and the Hyperliquid docs. Each item lists the fix that keeps the no-backend rule (no keepers, relayers or
servers; anyone-callable functions are fine). Status: **done**, **open**, or **decision** (needs a product choice).

## Where things stand (2026-12-31, `bot/draft-vault`)

The sections below are history in the order it happened; several describe mechanisms that were removed later (the
closing-cost holds and their measurement, `closeFor` and retry rounds, Model A's fixed closing charge, swing pricing,
the lesser-of rule, `MAX_MARKETS`). Where a section and the code differ, the code wins, then the latest section. The
current model, in one place:

| Area | Rule now | Section |
|---|---|---|
| Withdrawals | Pay at fulfilment: `withdraw` locks shares in a FIFO queue; every pricing call (deposit, withdrawal, anyone's `processWithdrawal`) pays the head as many shares as the USDC on HyperEVM covers, at that call's exit price, less the platform's close fee (`closeFeeBps` of the paid part of the positions) and, only if `lastRoundBlock >= requestedBlock`, the round fee (taker fee × the paid part's slice × the stayers' fraction). Nothing is fixed at the request; no cancellation; `minAssets` only for a request paid whole in its own call. | "Pay at fulfilment" |
| Closing rounds | The queue's, not a withdrawal's: when the queue needs more than the free USDC, fraction = shortfall × 1.005 / (C − free Core USDC) of every position and balance, at most once per `coreCreditBlocks`; a strict vault's active set 8 orders per call. `closeBps` is the rounds' IOC band only (default 30 bps, 10–500, per market by `setCloseBps`). There is no closing charge. | "Pay at fulfilment" |
| Stops | The leader's; the drawdown stop (`maxDrawdownBps`, off at 100%); the overdue stop (the head of the queue a day unpaid and not payable from free USDC); `recover` in Agent mode. After a stop `distribute` pays every share the same per round, queued shares as any holder's. | §4, "Audit #1" H-2, "Pay at fulfilment" |
| Draft public vaults | A strict vault is created as a draft; its leader adds markets with `listMarkets` and activates it with `start()`; before that every pricing call reverts `NotStarted`, after it `listMarkets` reverts `AlreadyStarted`. | "Draft public vaults" |
| Spot | At most 8 tokens tracked at once in either mode (`MAX_TRACKED_SPOTS`, `TooMany`); `reactivate` never takes the walks past 32 assets (`MAX_WALKED`); a slice under the 10 USD order minimum is grown to it only until the round covers the shortfall (R14-5); balances no order can sell are left out of the exit price (`unsellable`). | "Draft public vaults" (R18-1), "Review 14" |
| API (Agent-mode) vaults | Trusted to their key and outside the reviews' scope; their residuals are accepted once (R11-1, R14-1, R14-2). | "Pay at fulfilment", Scope |

Every number is in `docs/PARAMETERS.md`; the status of every risk, with its test, in `docs/knowledge/open-risks.md`.

What it costs a user now: a deposit is one transaction (plus a free permit signature the first time); a withdrawal
is one transaction when HyperEVM holds the USDC, otherwise anyone's later `processWithdrawal` pays it, in parts if
the cash comes in parts, each part at the price of its payment; off each part come the close fee and, after a
closing round, the round fee; shares wait out the lock-up and `coreCreditBlocks` after the holder's latest deposit;
in a public vault a deposit and a withdrawal value held perps at the side of mark and oracle worse for the person
trading shares.

### Reviews in order

| # | Date | Kind, code reviewed | Section | Findings | Status now |
|---|---|---|---|---|---|
| 1 | 2026-12 | Internal review, two passes (economic attacks, HyperCore semantics) | §1–§7, "Found while fixing", "Second review", "Third pass", "Fourth pass" | 1.1–8.4 | done; 5.2 open (HYPE for gas: anyone tops up with `fundCoreGas`, no automatic top-up); §3's closing items superseded by pay at fulfilment (note under §3); §6 options decided (strict mode with a trading key; API vaults trusted, owner 2026-12-27) |
| Audit #1 | 2026-12 | 0xKube, team member, `066aded`, issue #1 | "Audit #1" | C-1, H-1–H-12, M-1–M-13 | fixed or accepted per row (`test/audit/`); H-6, H-7, M-1, M-7, M-10, M-11 superseded (note under the table) |
| — | 2026-12-25 | Design and owner decisions, `feat/no-market-caps` | "No caps on a strict vault's markets", "Owner decisions of 2026-12-25" | NC-1–NC-9, OD-1–OD-9 | `MAX_MARKETS` gone, `MAX_ACTIVE` 30; NC-5, NC-6 superseded (no measurement); the token cap is back (R18-1) |
| branch | 2026-12-25 | Independent review of `feat/no-market-caps` | "Independent review of the branch" | H-1–H-3, M-1, L-1, L-2 | fixed (`test/review/`) |
| — | 2026-12-25 | Follow-up fixes | "Follow-up fixes" | H-2, cancel release, builder re-approval | fixed |
| 2 | 2026-12-25 | Second independent review | "Second independent review" | R2-1–R2-7 | fixed or accepted per row (`test/review2/`) |
| RA | 2026-12-25 | Random-action campaign | "Random-action campaign", "RA-6 fix" | RA-1–RA-6 | fixed (`StrictRandomRegressions`) |
| 3 | 2026-12-26 | Third review | "Third review" | R3-1, R3-2, R3-F | fixed (`test/review3/`) |
| 4 | 2026-12-29 | CI campaign seed | "Fourth pass" | R4-1 | fixed (`test/review4/`) |
| 5 | 2026-12-29 | PR #61, trading fee | "Fifth pass" | R5-1, R5-1b, R5-2, R5-3 | fixed (`test/review5/`) |
| 6 | 2026-12-29 | PR #61 after the fifth pass | "Sixth pass" | R6-1–R6-4 | fixed (`test/review6/`) |
| 7 | 2026-12-29 | PR #61 after the sixth pass | "Seventh pass" | R7-1–R7-3 | fixed (`test/review7/`) |
| 8 | 2026-12-29 | Campaign seed 0xdead | "Eighth pass" | R8-1, R8-2 | fixed |
| 9 | 2026-12-30 | PR #61 after the eighth pass | "Ninth pass" | R9-1–R9-4 | R9-1 fixed; R9-2–R9-4 checks kept as tests |
| 10 | 2026-12-30 | Model A rewrite | "Model A" | findings 1–21 | Model A itself superseded by swing pricing, then pay at fulfilment; its PoCs restated where the attack still applies |
| 11 | 2026-12-30 | Outside review, `f577285` | "Review 11" | R11-1–R11-5 | R11-1 to R11-3 fixed and kept (`test/review11/`); R11-5's patches replaced in review 12, then removed with fill reading |
| 12 | 2026-12-30 | Outside review, `2078e6d` | "Review 12" | R12-1–R12-7 | R12-1 (the leader is never refused) and R12-5 (queue gate) kept; the rest went with the recorded leader orders, removed by swing pricing |
| 13 | 2026-12-31 | Outside review | "Swing pricing" | R13-1–R13-3 | closed by removing fill attribution (swing pricing, since superseded) |
| 14 | 2026-12-31 | Review of swing pricing, `303c107` | "Review 14" | R14-1–R14-5 | R14-1, R14-5 fixed; R14-2 accepted (API vaults; nothing is charged for a left-out perp now); R14-3 moot (no charge); R14-4 closed by pay at fulfilment, the lesser-of rule removed |
| 15 | 2026-12-31 | Review of the fixed-amount claim | "Pay at fulfilment" | R15-1–R15-3, A1 | led to pay at fulfilment; tests `review15/` kept as regressions |
| 16 | 2026-12-31 | Review of the closing charge | "Pay at fulfilment" (decision 4) | R16-1, R16-2 | charge removed, round fee added (`review16/`) |
| 17 | 2026-12-31 | Review of `c8fc303`, strict fees | "Pay at fulfilment" (Residuals) | R17-1 band-edge counterparty; R17-2 same-block round fee; R17-3 moved functions' access (info) | R17-1, R17-2 accepted (residuals: the narrow default band; block granularity); R17-3 sound. PoCs `test/review17/R17_StrictFees.t.sol` are on commit `cbc9655`, not on this branch |
| 18 | 2026-12-31 | Review of draft public vaults | "Draft public vaults" | R18-1 | fixed in `00ea23c` (`review18/R18_DraftWalk.test_R18_1_fixed_trackedTokensCapped`, `R18_SpotCapGas`, `R18_DraftHeld`) |


## 1. NAV sources

| #   | Issue                                                                                                                                                                                                                                                | Fix                                                                                                                                                                                                                                                                                                                                                                                                             | Status                                                                        |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| 1.1 | `trackSpot(token, spotIndex)` did not check that the pair is the token's: a worthless token priced by the UBTC pair inflated the NAV, then the performance fee and an inflated withdrawal took real USDC. Works in strict mode.                      | `spotInfo(spotIndex).tokens == [token, USDC]` or revert `SpotMismatch`.                                                                                                                                                                                                                                                                                                                                         | done                                                                          |
| 1.2 | A non-existent dex, spot pair or HyperCore vault added by the leader made every NAV read revert: deposits and withdrawal requests frozen for good.                                                                                                   | `addPerpDex`, `trackSpot`, `trackCoreVault` read the precompile once, so a bad entry reverts when added. A strict vault's perp markets are read the same way at creation (`perpAssetInfo`, audit H-10).                                                                                                                                                                                                         | done                                                                          |
| 1.3 | Strict mode: `addMarket` let the leader add any asset id after deposits, including spot pairs (`10000 + k`, banded by an unrelated HIP-3 perp's oracle) and HIP-3 perps (oracle set by the dex deployer), then trade them against their own account. | `addMarket` removed; markets fixed at creation; HIP-3 refused.                                                                                                                                                                                                                                                                                                                                                  | done                                                                          |
| 1.4 | Spot in strict mode had no safe price.                                                                                                                                                                                                               | Factory allowlist `setSpotMarket(spotIndex, oraclePerp)`; each pair is banded by the same coin's perp oracle and valued at that oracle only (no spot-book price, knowledge R16); `moveUsdc` funds spot orders.                                                                                                                                                                                                  | done (contracts); site: terminal spot orders, `moveUsdc`, admin form are open |
| 1.5 | Tracked spot without an oracle is valued at the spot price minus 10%: a thin book can be pumped for one block before a withdrawal.                                                                                                                   | Since 9.1 only pairs the factory allows (each with a perp oracle) can be tracked, valued at the perp oracle only; a token without an oracle counts 0.                                                                                                                                                                                                                                                           | done                                                                          |
| 1.6 | HIP-3 dexes in Agent mode: the deployer sets the oracle (can liquidate the vault into a colluding account); their collateral cannot be moved back for withdrawals; non-USDC collateral is added 1:1.                                                 | `recover` kind 1 moves free USDC back from an untracked dex; closes handle HIP-3 asset ids. After a stop `addPerpDex`, `trackSpot` and `trackCoreVault` are refused, a dex sweep is not counted as USDC asked for, and the distribution runs in rounds, so a dex whose collateral cannot move no longer blocks it (audit H-4). A factory allowlist of dexes, or no HIP-3 in pooled vaults, is still a decision. | partly                                                                        |

## 2. Pricing time

| #   | Issue                                                                                                                                                                     | Fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Status                                                                                                                    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| 2.1 | Assumed: the live NAV lags CEX prices by seconds, so one could enter before a known move and leave two blocks later. Rejected: no source shows such a lag (knowledge M5). | Was: two-step pricing, 10 s between request and settlement, at the worse of the two prices. Replaced: the delay was removed by product decision. Deposits and withdrawals are priced at once at the live share price, as on Hyperliquid's own vaults (knowledge V1), with an optional lock-up the leader sets at creation (`lockupSeconds`, up to 7 days; locked shares cannot be withdrawn; shares are never transferable). Tracked spot is valued at the perp oracle only, so a push on a spot book does not move the price. | replaced; the stale-oracle window (the oracle updates about every 3 s, knowledge M1, M3) is accepted, as Hyperliquid does |

## 3. Withdrawals

| #   | Issue                                                                                                                                                                                                                                                  | Fix                                                                                                     | Status                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 3.1 | The amount is fixed before closing; closes use IOCs up to `closeSlippageBps` (≤ 10%) from the oracle while only `closeFeeBps` (≤ 1%) is charged. Remaining holders pay the rest; a withdrawer with their own resting order on a thin book captures it. | Charge the worst case (slippage bound + taker fee) once at request, lower the cap to ~1%, retries free. | done: the worst case (slippage cap + taker fee + close fee) is charged once, when the withdrawal is made; the cap is now 3% (was 10%); close prices are set off the worse of oracle and mark. Strict mode then keeps only the measured cost; a window that cannot be measured keeps the whole worst case, and the measurement takes `perpOut` as of the block's start (audit H-6, H-7) |
| 3.2 | `processWithdrawal` charges the close fee on the notional it tried to close, again on every call, by anyone. Unfilled or still-queued IOCs let a griefer shrink a withdrawal to dust in under a minute.                                                | Fee once at request; retries free and spaced by ≥ N seconds.                                            | done: retries are free; a new round needs the previous one sent and 30 s                                                                                                                                                                                                                                                                                                               |
| 3.3 | The retry fraction is computed from perp margin and applied to spot and HLP too: a retry can sell all spot.                                                                                                                                            | Fraction of the whole Core value.                                                                       | done: a retry closes what is missing as a fraction of all closable value                                                                                                                                                                                                                                                                                                               |
| 3.4 | Payouts are not in order: a later withdrawal can take USDC bridged for an earlier one.                                                                                                                                                                 | Pay oldest first.                                                                                       | done: payouts strictly in request order (payHead, cumulative owed)                                                                                                                                                                                                                                                                                                                     |
| 3.5 | Withdrawals paid from free margin close nothing: the first out leaves the rest at higher leverage; later ones pay the closes.                                                                                                                          | Close pro rata whenever the withdrawal raises the remaining leverage.                                   | done: since 2026-12-25 every withdrawal closes its share (slices under 10 USD skipped); before, only those over free USDC or over 10% of the holder's position in a day                                                                                                                                                                                                                                                              |
| 3.6 | Closing every listed market in one transaction does not fit a 3M-gas small block beyond ~15 markets; an API key can open dust in 20.                                                                                                                   | Record the withdrawal first, close in chunks.                                                           | done: closeFor closes market by market, as many per call as fit; a strict vault lists any number of markets and closes the ones it holds `CLOSES_PER_CALL` (8) per call (was: all in one call, at most 6 listed, audit M-9; see "No caps on a strict vault's markets" below)                                                                                                                                                                                                                         |
| 3.7 | The freed-margin transfer is sent behind the closing orders in the same transaction; CoreWriter delays orders (and maybe all actions), so the transfer can run first and fail, taking the bridge of free USDC with it. Spot `hold` is counted as free. | Send only what is free now (`total - hold`); pull freed margin on a later call.                         | done: only free USDC (spot minus holds, withdrawable) is sent; freed margin is picked up by a later call                                                                                                                                                                                                                                                                               |

Status now (pay at fulfilment, 2026-12-31): 3.1 superseded: nothing is charged at the request; a payment pays the
platform's close fee and, after a closing round, the round fee, and the rounds' fills are every holder's pro rata.
3.2 and 3.3 superseded: no retry rounds; the queue sends a new round, sized on what it still needs, at most once per
`coreCreditBlocks`. 3.4 holds (`payHead`, request order). 3.5 superseded: rounds are the queue's, sized on its
shortfall, not a withdrawal's share. 3.6 holds without `closeFor`: anyone's `processWithdrawal` sends the next
`CLOSES_PER_CALL` (8) closes. 3.7 holds (`_requestFunds` asks only for free USDC).

## 4. Emergency stop

| #   | Issue                                                                                                                                                     | Fix                                                                                                     | Status                                                                                                                                                                                                                                                                                           |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 4.1 | `emergencyReduce`: anyone sends reduce-only IOCs of any size up to 5% from the oracle and fills them with their own resting order.                        | Contract-sized pro-rata close with a price band that widens over time (Dutch auction).                  | done: emergencyClose, 25% steps a minute apart, band from 0.5% widening 0.5%/h to 5%                                                                                                                                                                                                             |
| 4.2 | Anyone triggers the stop for 10 USDC: request a withdrawal and never call `processWithdrawal` after the USDC arrives; after 24 h it is "overdue".         | In the overdue branch pay it if the USDC is there; count overdue only while Core cannot free the funds. | done: overdue only if HyperEVM cash and free HyperCore USDC cannot pay it and everything before it                                                                                                                                                                                               |
| 4.3 | The drawdown trigger reads one block: a one-block dip stops the vault for good. A daily rolling checkpoint lets a slow bleed under the limit run forever. | Two reads minutes apart; a second limit from the high-water mark over 7–30 days.                        | done: a drawdown must hold 10 min; 2x the limit below the highest daily checkpoint also counts; a drawdown is forgotten only after two readings above the limit 10 blocks apart, and the daily checkpoint does not roll while one is being confirmed (audit C-1, M-6)                            |
| 4.4 | The leader can trigger the stop and exit first (the minimum-share check is skipped).                                                                      | Leader exits after the others in a stop they triggered.                                                 | done: after a stop nobody withdraws; every holder, the leader too, is paid in the same distribution rounds. Before a stop the leader's withdrawals always close their share, so the leader cannot leave on free USDC and then stop (audit M-7)                                                   |
| 4.5 | Revoking the API key at the stop cannot be retried if the CoreWriter action fails.                                                                        | Anyone can resend the revoke.                                                                           | done: revokeAgent() by anyone during a stop; each revocation registers a fresh address derived from the vault, a counter (`revocations`) and the last block hash, not `0x…dEaD` (knowledge A13, R1); an address already used is skipped, so the leader cannot register it in advance (audit H-5) |

## 5. Freezes

| #   | Issue                                                                                                                                                                                                                 | Fix                                                                       | Status                                                                                                                                                                                                                          |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 5.1 | Any EVM↔Core transfer blocks deposits, withdrawal requests and the drawdown check for 2 blocks. A 1-wei deposit, `processWithdrawal`, or the leader's `withdrawFromCore` every other block freezes them indefinitely. | Track amounts in flight and add them to the NAV instead of a global lock. | done: no global lock; USDC sent to HyperCore counts in its block. An arrival once seen is final; no USDC leaves HyperCore while a deposit is unseen in flight, and none is sent in within 10 blocks of USDC leaving (audit C-1) |
| 5.2 | HYPE on Core pays every Core→EVM transfer; it can be spent down (and in Agent mode sold or staked by the key).                                                                                                        | Top it up from HyperEVM inside the transfer.                              | open: anyone can top up with fundCoreGas; no automatic top-up yet                                                                                                                                                               |

## 6. Agent mode

An approved API key can, per the Hyperliquid docs and a third-party mainnet test: trade any market at any price
(including buying a token the leader created), move funds between the account's dexes and spot (`agentSendAsset`),
deposit the account into any Hyperliquid vault (`vaultTransfer`), stake HYPE and switch the account to unified or
portfolio margin (`agentSetAbstraction`). None of this can be limited by the contract.

Money the key moves within the account is recoverable by anyone (`recover`, done):

| Where                       | Recovery                                              | Stops the vault (Agent mode)                    |
| --------------------------- | ----------------------------------------------------- | ----------------------------------------------- |
| Untracked Hyperliquid vault | `vaultTransfer` out once its lock ends (1 day, HLP 4) | yes: only the key can deposit the account there |
| Staking balance             | staking withdraw (HyperCore's unstaking queue)        | yes                                             |
| Lending (Earn)              | withdraw the whole supply                             | yes                                             |
| HIP-3 dex balance           | `sendAsset` free USDC to the default dex              | no: anyone can send USDC there                  |
| Sub-account                 | `sendAsset` its free perp and spot USDC               | no: anyone can send USDC there                  |
| Account mode                | set standard mode                                     | no: the mode cannot be read                     |

Not recoverable: deposits into a HIP-3 dex's backstop liquidator (no CoreWriter action for it, 1000-USDC steps),
anything bought from or sold to another account (the money has left), fees burned by `reserveRequestWeight`, priority
gossip bids or deploy auctions, and a referrer code the key sets first.

| Option | What it means                                                                                                | Status                                                                               |
| ------ | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| A      | Strict mode only, with an EVM session key for the leader's bot.                                              | done: strict mode is the main mode, with a trading key (`setTrader`)                   |
| C      | Key on a separate desk account capped at the leader's own stake; desk losses burn the leader's shares first. | not taken: API vaults are trusted to their key (owner decision 2026-12-27)           |

## 7. Other

| #    | Issue                                                                                                                                                                                                                                                                                                        | Fix                                                                                                                                                                                                                                           | Status                                                                                                                                                                                                                                                                                                              |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 7.1  | Strict orders: the band is up to 10% around the oracle, per-order cap only. A leader can trade a listed thin market against their own account within the band.                                                                                                                                               | Check against the book (`bbo` precompile), cap the band at 1–2%, cap notional per window, factory market allowlist.                                                                                                                           | partly: the band cap is now 2% (was 10%); total perp notional is capped per vault (`maxExposureBps`, set at creation, none at 50x; was 3x for all, audit H-12); deposits and withdrawals value held perps at the worse of mark and oracle for the person trading shares (since 2026-12-25; was a pause beyond 1%, `MARK_BAND_BPS`, audit H-11). No order-book check, notional window or main-dex market allowlist yet |
| 7.2  | The performance fee is taken at any `checkpoint()`, on a transient mark spike.                                                                                                                                                                                                                               | Use the lower of the live and a lagged price.                                                                                                                                                                                                 | done: the fee is taken on the lower of the price now and 10 min earlier                                                                                                                                                                                                                                             |
| 7.3  | New HyperCore accounts may default to unified account mode, where per-dex perp states "are not meaningful" and the NAV formula may double count.                                                                                                                                                             | Set standard mode (CoreWriter action 16) on `activate`; `recover` sets it again.                                                                                                                                                              | done                                                                                                                                                                                                                                                                                                                |
| 7.4  | `VaultAccount`: the first deposit creates the Core account and sends `vaultTransfer` in the same block, which HyperCore rejects. The USDC stays on Core (recoverable) instead of entering the vault.                                                                                                         | Two steps: bridge first, invest in a later block.                                                                                                                                                                                             | done: first deposit arrives, investPending() from the next block                                                                                                                                                                                                                                                    |
| 7.4a | `VaultAccount.withdraw` sent the vault withdrawal, perp to spot and spot to HyperEVM in one transaction. HyperCore runs the vault transfer about 4 s after the others, so both transfers were refused and the USDC stayed on HyperCore with no button on the site to move it (issue #5, reported by 0xKube). | `withdraw` only takes the money out of the vault; the owner's `collect` sends free USDC to HyperEVM; the site offers it whenever USDC waits on HyperCore. The test simulator now runs vault transfers 4 s late (`LateVaultCoreWriter`).       | done: `VaultAccount.test_withdraw_sendsOnlyTheVaultTransfer_collectMovesTheMoneyOnceOut`                                                                                                                                                                                                                            |
| 7.5  | OpenVault was 24.4 KB of 24.576 KB.                                                                                                                                                                                                                                                                          | Split: OpenVault (22.9 KB) forwards the queue to OpenVaultQueue (23.8 KB), leader and trading functions to OpenVaultOps (20.2 KB), and the stop, distribution and recovery to OpenVaultStop (19.2 KB), by DELEGATECALL over one storage base. | done                                                                                                                                                                                                                                                                                                                |

## Checked and fine

First-depositor inflation (dead shares plus seed; since audit H-9 a vault cannot activate in its creation block, where the seed is still in flight), share and fee rounding (while the share price has digits: deposits are refused below 1e-6 USDC a share, audit H-8), the performance-fee mint, reentrancy, the
`maxPrice`/`minAssets` guards, agent replacement pruning the old key, tick and lot rounding, and
the $10 minimum (a reduce-only order that closes the whole position is exempt, which is what the code sends).

## Found while fixing

| #   | Issue                                                                                                                                                                                   | Fix                                                                                                                                                                                                                       | Status |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| 8.1 | A withdrawal made without closing could stay unpaid for good if the free USDC it counted on was traded away afterwards.                                                                 | Free cash when the withdrawal is made is net of what earlier withdrawals are owed; closeFor works for such a withdrawal too, sized to what is missing.                                                                    | done   |
| 8.2 | A deposit's USDC was margin before its shares existed: a loss in those seconds was paid partly by the newcomer, and with NAV at zero the deposit could be neither settled nor refunded. | Was: deposits waited on HyperEVM apart from the vault's money. Now shares are minted in the deposit transaction, before the USDC becomes margin, and a deposit into a vault with nothing left reverts (`VaultInsolvent`). | done   |
| 8.3 | Cancelling an escrowed withdrawal (below its minAssets) could put the leader under their minimum share.                                                                                 | No escrow and no cancel any more: `withdraw` burns at once and reverts below `minAssets`; the leader's minimum share is checked on the shares left after the burn.                                                        | done   |
| 8.4 | The deposit mock in tests credited HyperCore at once; HyperCore credits after the EVM block.                                                                                            | Mock queues credits to the end of the block, as on HyperCore; tests activate vaults a block after creation.                                                                                                               | done   |

Status now: 8.1 and 8.3 superseded by pay at fulfilment (no `closeFor`, no burn at the request: shares are locked and
paid at the price of each payment; the leader's minimum share counts locked shares as gone).

## Second review (of the rewritten code)

| #   | Issue                                                                                                                                                                                                                                                                                                                                                                                                      | Fix                                                                                                                    | Status |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------ |
| 9.1 | `trackSpot` accepted any token with a USDC pair, valued at its spot price less 10%: a leader could price a token of their own on a thin book and lift the NAV, in Strict mode too.                                                                                                                                                                                                                         | `trackSpot` only for pairs the factory allows (each with a perp oracle); a token without an oracle is valued at 0.     | done   |
| 9.2 | USDC moved to HyperCore in the same block was not counted as free, so pushing idle cash across just before a settlement forced a small withdrawal to pay for closing.                                                                                                                                                                                                                                      | Free cash includes USDC in flight.                                                                                     | done   |
| 9.3 | Each unpaid withdrawal could start a closing round sized to the whole shortfall: many tiny ones could close most of the book.                                                                                                                                                                                                                                                                              | A round closes the withdrawal's own part of what is missing.                                                           | done   |
| 9.4 | `emergencyClose` with a market listed twice closed it twice in one step; an empty call used up the step for every market.                                                                                                                                                                                                                                                                                  | Markets must be strictly increasing; each market has its own step timer.                                               | done   |
| 9.5 | One payout the USDC contract refuses (a blacklisted owner) froze every withdrawal behind it.                                                                                                                                                                                                                                                                                                               | Refused payouts and refunds are held for the owner (`claimHeld`); the queue moves on.                                  | done   |
| 9.6 | A drawdown seen once stayed "seen" through a recovery, so two separate dips could stop the vault.                                                                                                                                                                                                                                                                                                          | Was: any sync above the limit forgets it. Now only two readings above the limit 10 blocks apart forget it (audit C-1). | done   |
| 9.7 | A large holder could donate USDC just before settling someone's deposit to make them overpay.                                                                                                                                                                                                                                                                                                              | The depositor sets `maxPrice`; above it the deposit reverts.                                                           | done   |
| 9.8 | Splitting a large withdrawal into pieces under 10% of NAV avoided closing.                                                                                                                                                                                                                                                                                                                                 | Withdrawals that close nothing add up over a day against the 10%.                                                      | done   |
| 9.9 | Minor: a long queue reverted on the batch limit; deposits pending at a stop were minted into it (no pending deposits any more); a drawdown limit under 1% could trip on the account fee; `recover` could sweep a dex the leader trades on; a second first-deposit could redirect the first; spot "reduce-only" orders skipped the size cap in Strict mode; anyone could spam `withdrawFromCore` in a stop. | Progress kept; refunded; floor of 3%; tracked dexes refused; same target required; cap applied; spaced 10 s.           | done   |

## Third pass: fewer signatures (`OpenVaultQueue`)

| Finding                                                                                                                           | Fix                                                                                                    | Test                                                                                             |
| --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| A crash in the 10 s after a deposit made the depositor buy in at the old price (a vault going to near zero took almost all of it) | No longer applies: the delay is gone and a deposit mints at the live price, reverting above `maxPrice` | `BetweenSteps.test_deposit_pricePastLimit_reverts`, `test_deposit_withinLimit_sharesAtLivePrice` |
| USDC brought for a withdrawal could be sent back to HyperCore by the next deposit's `_deployIdle` or the leader's `deployToCore`  | What withdrawals are owed (`totalOwed`) is kept out of `idleAssets`                                    | `BetweenSteps.test_withdraw_leaderCannotRedeployOwedUsdc`                                        |
| A call that paid its own withdrawal returned before asking HyperCore for the rest of the queue                                    | `withdraw` and `processWithdrawal` always ask for what the whole queue is owed (`totalOwed`)           | `BetweenSteps.test_withdraw_sameBlock_allPaid`                                                   |
| A second request within 10 s was not brought over (the funds request was rate-limited by time)                                    | Once per block instead: the precompiles only lag within a block                                        | same                                                                                             |
| A permit seen in the mempool and used first would make `depositWithPermit` revert                                                 | The permit call is tried; with the allowance already set the deposit goes on                           | `UserFlow.test_depositWithPermit_frontRunPermitStillDeposits`                                    |

| HyperCore's account fee showed as the vault's first loss (−$1 PnL, share price 0.9995) | At activation the leader's shares are cut to what the seed is worth on HyperCore, read from the account itself | `OpenVault.test_activation_accountFeeComesOutOfTheLeadersSeed` |
| Activation was a second transaction for every leader | Every call that needs activation activates first once the HyperCore account exists (`_whenActivated`); it runs before the call does anything, so no shares but the leader's exist and nothing has traded | `UserFlow.test_firstDepositActivates`, `test_firstOrderActivates`, `test_activationHappensOnce` |
| The site's deposit cap, closing rule and drawdown check differed from the contract | One module (`web/lib/vaults/math.ts`) on constants generated from the Solidity sources | `UserFlow.test_siteDepositCapMatchesTheContract`, `web/lib/vaults/math.test.ts` |

A deposit pays at most `ON_THE_SIDE` (5) waiting withdrawals, so it never pays for a long queue.

## Fourth pass: instant pricing and the open risks

The settlement delay was removed (item 2.1). Fixes for risks in `docs/knowledge/open-risks.md`:

| Finding                                                                                                                | Fix                                                                                                                                                                                              | Test                                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Waiting for a settlement cost every user a second transaction                                                          | `deposit` mints at once; `withdraw` burns and fixes the amount at once and pays in the same call when HyperEVM holds the USDC; `liquidityBufferBps` (up to 20% of NAV) keeps USDC there for that | `OpenVault.test_deposit_mintsAtTheLivePriceAtOnce`, `UserFlow.test_withdraw_withBuffer_paidInTheSameTransaction`, `test_withdraw_noBuffer_paidByOneLaterCall` |
| Instant pricing lets a deposit and a quick exit trade the oracle lag                                                   | Optional lock-up (`lockupSeconds`, up to 7 days) from the latest deposit; locked shares cannot be withdrawn; shares are never transferable                                                       | `BetweenSteps.test_lockup_blocksWithdrawAndTransferUntilItEnds`, `test_lockup_restartsOnDeposit`                                                              |
| R1: the stop registered `0x…dEaD`, an existing HyperCore user, which action 9 may ignore                               | A fresh address derived from the vault, a counter and the last block hash on every revocation; used addresses skipped (audit H-5)                                                                | `UserFlow.test_stop_revokesToAFreshAddress`, `StrictAndEmergency.test_revokeAgent_anyoneCanResendInAStop`; testnet item 37                                    |
| R2: USDC borrowed by the key raised the NAV                                                                            | `coreValue` subtracts `borrowLendUserState(...).borrow.value` for USDC, read with a fixed 30k gas allowance; a failing read means no debt                                                        | `Recovery.test_borrowedUsdcDoesNotRaiseTheNav`                                                                                                                |
| R4: activation could burn most of the leader's shares if the account existed before the seed landed                    | Activation reverts (`NotActivated`) in the creation block (audit H-9) and while the account is short of the seed by more than `MAX_ACTIVATION_CUT` (1 USDC, the account fee)                     | `UserFlow.test_activation_waitsForTheSeed`                                                                                                                    |
| R8, R10: `recover` asked a sub-account for more than it could move, and missed its HIP-3 dex balances and account mode | Kind 3 sets the sub-account to standard mode and uses `withdrawable` for its main-dex margin; kind 6 sweeps a sub-account's free USDC on a HIP-3 dex                                             | `Recovery.test_subAccount_marginInPositionsStaysOut`, `test_subAccount_modeSetBackToStandard`, `test_subAccount_hip3DexPulledBack`                            |
| R11: untracked spot tokens could not be sold after a stop                                                              | `sellUntrackedSpot`: anyone sells 25% of the token on its own book per step, once a minute per token, within the emergency band under the spot price                                             | `SpotMarkets.test_untrackedSpotSoldAfterAStop`                                                                                                                |
| R16: tracked spot was valued at min(spot price, perp oracle), so a push on the spot book lowered the price             | Valued at the perp oracle only                                                                                                                                                                   | `SpotMarkets.test_spotBookPushes_doNotMoveTheNav`                                                                                                             |

## Costs this puts on users

History: the state after the fourth pass. The closing-cost hold described here was removed (Model A, then pay at
fulfilment); what a user pays now is under "Where things stand" at the top.

- A deposit is one transaction (plus a free permit signature when the vault has no allowance); its shares are minted in it.
- A withdrawal is one transaction when HyperEVM holds the USDC; otherwise a second transaction a few seconds later (`processWithdrawal`, which anyone can send), unless another transaction paid it first. One whose closes do not free enough USDC may need more.
- Shares in a vault with a lock-up cannot be withdrawn until it ends (shares are never transferable); each deposit restarts the depositor's lock.
- A withdrawal that closes positions has the worst case of closing held back: at 8x leverage and the site's default 1% slippage cap (plus the 0.05% taker and 0.05% close fee) that is about 9% of the amount. In strict mode the measured cost is kept and the rest comes back as a second payout; when the cost cannot be measured, the whole hold is kept. The leader's slippage setting decides the bound; lower is cheaper for leavers but may need retry rounds on thin books.
- A holder's shares cannot be withdrawn for 10 blocks (a few seconds) after their latest deposit.
- In strict mode a deposit values each held perp at the worse of mark and oracle for the depositor, and a withdrawal at the worse for the leaver (`quotePrices`); while the two differ, both pay L × the gap to the holders who stay. (Until 2026-12-25 they reverted `MarkOffOracle` while a mark was more than 1% from its oracle.)
- Every withdrawal closes its share of the positions and pays the close fee on it (strict mode: plus the worst case held back until measured); two withdrawals within `coreCreditBlocks` of each other leave the later one unmeasured, so it keeps the worst case.

## Audit #1 (0xKube, Dec 2026)

Security review of commit `066aded` by a team member, GitHub issue #1 of OpenVaultsX/app (not an outside audit). Each Critical and High finding came with a
Foundry proof of concept; they are kept as regression tests in `contracts/test/audit/`, rewritten to assert the
fixed behaviour. Medium findings have no file of their own.

| Id   | Finding                                                                                                                                                               | Fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Test                                                            |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| C-1  | A landed deposit counted as in flight again after the vault's own HyperCore→HyperEVM transfer (NAV double count); one reading above the limit reset the drawdown stop | `_settleInFlight` makes an observed arrival final; no HyperCore→HyperEVM transfer while a deposit is unseen in flight; no deposit sent to HyperCore within `CORE_CREDIT_BLOCKS` of USDC leaving it (it stays on HyperEVM, counted in the NAV); deposits in one block add up against one baseline; shares wait `CORE_CREDIT_BLOCKS` after the holder's latest deposit (`depositBlock`); a drawdown is forgotten only after two readings above the limit `CORE_CREDIT_BLOCKS` apart, never by `_sync`. Found while fixing it: a loss or money parked by the key in the block the credit lands, with no call to the vault in it, made the deposit count again; now deposits and withdrawals wait (`NotReady`) while USDC sent in an earlier block is not shown on HyperCore, at most `CORE_CREDIT_BLOCKS` | `C1_InFlightDoubleCount.t.sol`, `OutsiderAttacks.t.sol`         |
| H-1  | Platform trade fee charged on the unsized notional of a reduce-only order                                                                                             | Trade fee removed: no `setPlatformTradeFee`, no `platformTradeFeeBps`, no `TradeFeeTaken`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `H1_TradeFeeUnsizedOrder.t.sol`                                 |
| H-2  | Final price fixed once after a stop; USDC that arrived later was paid to nobody                                                                                       | Distribution in rounds (`paidPerShare`, `holderPaidPerShare`, `distributionOwed`); shares are not burned; USDC that arrives later is paid in a later round (at least 10 USDC); `finalPrice` removed. A call that asks HyperCore for USDC pays it a block later, so `distribute` has to be called again after a call that paid nothing; the stop panel keeps its button on                                                                                                                                                                                                                                                                                                                                                                                                                              | `H2_FinalPriceLateUsdc.t.sol`                                   |
| H-3  | The site opened any address as a vault and approved `maxUint256` to it                                                                                                | The site checks `factory.isVault` before showing the deposit form and the terminal, and approves the exact amount. Accepted residual: a copy of the code deployed outside the factory still takes deposits sent to it directly, from a phishing page or a block explorer. A check in `initialize` would not help, since the copy can drop it; as with any open-source protocol, users rely on the factory's list                                                                                                                                                                                                                                                                                                                                                                                       | `H3_RogueClone.t.sol`                                           |
| H-4  | A tracked HIP-3 dex with non-USDC collateral blocked the final price                                                                                                  | `addPerpDex`, `trackSpot`, `trackCoreVault` refused after a stop; a dex sweep is not counted as USDC asked for; the first round needs only `onlyDust`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `H4_Hip3DexBlocksFinalPrice.t.sol`                              |
| H-5  | The leader could register the next revocation address in advance, so no stop could start                                                                              | The revocation address includes the last block hash, and a used one is skipped                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `H5_RevocationAddressPreburn.t.sol`                             |
| H-6  | Closing-cost baseline mixed the block-start `rawUsd` with a same-block `perpOut`                                                                                      | Baseline and settlement use `perpOut` as of the block's start; a window with a perp USD move within `CORE_CREDIT_BLOCKS` before the closes is not measured                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `H6_CloseCostStaleBaseline.t.sol`                               |
| H-7  | An unmeasurable closing-cost window charged 0                                                                                                                         | Such a window (sends within `CORE_CREDIT_BLOCKS` before; sends, deposits, closes or orders after; an hour boundary) keeps the whole worst case, except when the leader's orders spoiled a non-leader's window (nothing is charged); the measurement no longer expires after `CORE_CREDIT_BLOCKS`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `H7_CloseCostVoided.t.sol`                                      |
| H-8  | After a near wipe-out the share price had a few wei of precision                                                                                                      | Deposits refused below a share price of 1e-6 USDC (`MIN_DEPOSIT_PRICE`); `SafeCast` on the stored close fraction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `H8_SharePricePrecision.t.sol`                                  |
| H-9  | A pre-created HyperCore account let anyone activate in the creation block                                                                                             | No activation in the creation block; activation also waits while the account is short of the seed by more than HyperCore's 1 USDC account fee (was 5 USDC, which an account funded with nearly the whole seed could use)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `H9_PredictableVaultAddress.t.sol`                              |
| H-10 | An unknown perp id in a strict market list made every close and every stop revert                                                                                     | `perpAssetInfo` read for every strict perp market at creation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `H10_UnknownPerpId.t.sol`                                       |
| H-11 | Share price taken at a mark that can be pushed on a thin market                                                                                                       | Since 2026-12-25: no pause; a deposit values held perps at the worse of mark and oracle for the depositor and a withdrawal at the worse for the leaver, so a pushed mark gains nobody (see "Owner decisions of 2026-12-25"). Was: strict vaults refused deposits and withdrawals while a held perp's mark was more than 1% from its oracle (`MARK_BAND_BPS`). Accepted residual then: within the 1% band a deposit or withdrawal at a pushed mark can still move up to L × X (at most 3%) of its own amount from the other holders, likely as on Hyperliquid's own vaults, whose deposit price the docs leave unstated (presumably equity at the mark, knowledge V1); a vault's markets are fixed and public, so depositors see which markets it trades                                                                                                                                                                                                                                                                                         | `H11_MarkPushSharePrice.t.sol`                                  |
| H-12 | A pushed mark liquidates a strict vault; per-order caps add up to the market's top leverage                                                                           | Total perp notional of a strict vault capped at 3x the NAV (`MAX_EXPOSURE_BPS`; since 2026-12-25 per vault, `maxExposureBps` chosen at creation, none at 50x). The cap also counts opening IOCs the positions have not grown by yet (orders in one block were a way round it) and every resting opening order until `cancelOrder` releases it by its client id (`CloidRequired` without one); a filled resting order counts twice until then                                                                                                                                                                                                                                                                                                                                                                                                                                         | `H12_MarkPushLiquidation.t.sol`, `H11_MarkPushSharePrice.t.sol` |
| H-1 (repeat) | The platform trading fee of the next factory (PR #57) was charged on an order's full size × limit price, reduce-only IOCs with a size that can never fill included, and sent from the vault's HyperCore account at once with 30% to the leader's referrer, who the leader can be: one order could drain almost all of a public vault. Found by an outside review (2026-12-30) | The fee is charged on at most the order cap (`maxOrderNotionalBps` of the NAV) and paid by the leader alone: shares of theirs worth the fee are burnt, so the other holders' share price does not move; an order that only closes pays nothing; `LeaderStakeTooLow(sharesNeeded, sharesFree)` stops an opening order the leader's free shares (above the minimum share) cannot pay for; `chargeLimitOrders` removed, IOC only | `attack/TradeFeeDrain.t.sol`, `PlatformTradeFee.t.sol`, `H1_TradeFeeUnsizedOrder.t.sol` |
| M-1  | Closing-cost holds outside the NAV until settlement                                                                                                                   | Deposits are priced with the holds counted (`totalHeld`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | —                                                               |
| M-2  | 25% HIP-3 cap checked against the block-start balance                                                                                                                 | Was: one `moveDexUsdc` to a dex per `CORE_CREDIT_BLOCKS`. The cap itself was removed later (2026-12-21): the platform's dex allowlist is the guard                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | —                                                               |
| M-3  | A pushed HIP-3 mark costs more than the dex's 25% share                                                                                                               | Covered by the H-11 mark band, which includes HIP-3 perps the vault holds; the 25% cap is gone since 2026-12-21, so a misbehaving deployer can cost what the vault holds on that dex                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | —                                                               |
| M-4  | Every sale tied to the oracle: a far mark blocks reducing                                                                                                             | A day after a stop `emergencyClose` prices perp closes off the mark alone. Accepted residual (2026-12-23): before a stop nothing can reduce a strict vault's position while its mark is further from the oracle than the band; with the 3x exposure cap a liquidation needs a move of about 30%                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | —                                                               |
| M-5  | A tracked spot token priced and sold only by one perp's oracle                                                                                                        | `sellUntrackedSpot` sells a tracked token whose oracle cannot be read, stopped or not (a quarter a minute, banded under the highest spot price seen), and any tracked token a day after a stop                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `M5_TrackedTokenLostOracle.t.sol`                               |
| M-6  | The daily checkpoint rolled while a drawdown was being confirmed                                                                                                      | The checkpoint does not roll while a confirmation is in progress                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | —                                                               |
| M-7  | The leader withdrew on free USDC first, then stopped                                                                                                                  | The leader's withdrawals always close their share                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | —                                                               |
| M-8  | Anyone could delay the payout of a stopped vault                                                                                                                      | Distribution in rounds (H-2): late USDC no longer holds back the first round                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | —                                                               |
| M-9  | 14-16 markets do not fit a small block                                                                                                                                | Was: `MAX_MARKETS` 32 → 6 (a withdrawal closing 6 markets about 2.15M gas at the chain's precompile and CoreWriter costs). Since 2026-12-25 no cap: walks read only the markets the vault holds and closing rounds and stop steps take `CLOSES_PER_CALL` (8) markets per call, anyone sending the next; see "No caps on a strict vault's markets" below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `M9_MarketsFitASmallBlock.t.sol` (rewritten: 60 listed, 25 perps and 10 tokens held)                                |
| M-10 | A queue owed more than the vault holds stopped at the first withdrawal it could not pay                                                                               | After a stop the head of the queue takes partial payment                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | —                                                               |
| M-11 | Agent mode: empty `closeFor` calls widened the band                                                                                                                   | A retry round counts as done only for a call that lists markets                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | —                                                               |
| M-12 | The leader's entry fee was shared with the depositor who paid it                                                                                                      | Shares are priced as if the fee were already in the vault, so it goes only to existing holders. Accepted residual (2026-12-23): a deposit just in front of a large one still takes its pro-rata share of that one's entry fee                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | —                                                               |
| M-13 | Which margin summary 0x80F returns with isolated positions is undocumented                                                                                            | Nothing to fix: a mainnet read on 2026-12-23 (knowledge P7, testnet item 48) shows 0x80F returns cross and isolated together, equal to the API's `marginSummary`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | —                                                               |

Status now (2026-12-31): H-6, H-7 and M-1 went with the closing-cost holds (Model A); M-7 is superseded by the
queue's closing rounds (the leader's withdrawal waits in the queue like any other, and the leader's minimum share counts
it as gone); M-10 by the distribution, which pays queued shares as any holder's after a stop; M-11 went with
`closeFor`. The others hold as written.

New structure: the stop, distribution and recovery moved to a third shared module, `OpenVaultStop`; the `OpenVault`
constructor takes `(ops, queue, stop)`. Low and Info items are tracked in a separate issue.

## No caps on a strict vault's markets (2026-12-25, branch `feat/no-market-caps`)

Design: `docs/design/NO_LIST_CAPS.md`. Needs a new OpenVault implementation, new modules and libraries and a new
VaultFactory (its `implementation` is immutable); existing vaults keep the caps. (Reviewed afterwards: see "Reviews in order" at the top.)

What changed (Strict mode; Agent mode only gains the untracks in the last row):

- `MAX_MARKETS` is gone. The markets listed at creation (`_markets`, `isMarket`) are only permissions. Listing reads
  nothing into the NAV; creating a vault costs about 60k simulator gas per listed market (60 markets: 3.75M), so a
  long list is created in a big block (the site has to say so).
- The contract keeps the **active** set itself: a perp enters `_active` on its first order that may open (any order
  that is not reduce-only, an IOC that does not fill included), a spot token enters `_trackedSpots` on the vault's
  first buy, a HIP-3 dex enters `_perpDexes` when `moveDexUsdc` moves USDC to it or a perp of it activates.
  `MAX_TRACKED_SPOTS` and `MAX_PERP_DEXES` no longer bound a strict vault (the listed markets and the platform's dex
  allowlist do).
- Every resting (not IOC) order that may open a perp or buy a token needs a client id of its own (`CloidRequired`, was
  perps only) and is counted on its market (`AssetState.resting`) until `cancelOrder` releases it; `cancelOrder` now
  cancels a counted order on the market it was placed on, whatever market the call names.
- `prune(asset)`, anyone: takes an active market off the walks when it is flat (perp: no position; token: worth less
  than 10 USD at its oracle, and never while that oracle cannot be read), no resting order on it is counted and its last
  opening order or cancel is older than `CORE_CREDIT_BLOCKS` (an action lands up to a few seconds late, knowledge W5).
  For a HIP-3 market it also takes the dex once no perp of it is active, it holds no position and less than 10 USD,
  and no `moveDexUsdc` to or from it is that recent. Works after a stop too.
- Mark check (`requireMarksNearOracle`), the closing-cost positions hash, the NAV's dex and spot terms, the closable
  value, `spotOraclesOk` and `onlyDust` read the active sets only.
- Closing in chunks: a withdrawal round and a stop step send at most `CLOSES_PER_CALL` = 8 orders (perps and tokens
  together) per call and look at most at `CoreOrders.MARKETS_PER_CALL` = 16 markets; a round remembers where its last
  call stopped (`_walk`, since RA-6; was a mark per market in `_closedInRound`), a step marks each market
  (`emergencyClosedAt`, spot tokens as 10000 + spot index); the round is done when every active market was walked; HyperCore vault exits go with the last
  call of a round and once a minute in a stop. `closeFor`, `processWithdrawal` (for an unfinished round also without a
  market list) and `emergencyClose` go on with it; `emergencyClose` reverts `NotReady` once every due market went out.
- A withdrawal whose round needs more than one call sends none of it in the withdrawal itself (its own mark check and
  NAV walk over the held markets already take most of a block) and keeps the worst-case closing cost, settled at
  once (`UNMEASURED`). A round that fits one call (at most 8 active markets) goes out with the withdrawal and is
  measured as before. Deviation from the design doc, which had the withdrawal send the first chunk.
- An unfinished round goes on whatever was paid meanwhile: the withdrawal's share was fixed when it was made, as
  when the round went out in one call. Without this, a many-market withdrawal that free USDC can pay would never
  close its share (item 3.5).
- Gas cuts that made the walks fit: tracked tokens keep their size and wei decimals (`TrackedSpot.szDecimals`,
  `weiDecimals`, read once when tracked), a perp close reads the asset info and mark once, the mark check compares
  mark and oracle unscaled, a deposit reads the HyperCore value once, a withdrawal takes value and closable value
  from one walk.
- Agent mode keeps its caps (every NAV read walks the leader-declared lists); the leader can now untrack a spot token
  (`untrackSpot`), a HIP-3 dex (`removePerpDex`) or, in either mode, a HyperCore vault (`untrackCoreVault`) whose
  balance is exactly zero; refused after a stop.

Measured with `test/audit/M9_MarketsFitASmallBlock.t.sol`: a strict vault listing 60 markets (50 perps, 10 spot pairs)
with 25 perp positions and 10 token balances. The estimate is the EVM work with every precompile read answered by a
mock of its own result and the CoreWriter mocked out, plus 2000 + 65 gas per byte in and out for each read (30k for a
read that fails), 30k per CoreWriter action, 80k per CoreDepositWallet credit and the transaction's base cost. It
replaces the old fixed simulator budget, which under-counted read-heavy calls. Budget 2.5M of a 3M small block (W9).

| Call | Precompile reads | CoreWriter actions | Chain gas (estimate) |
|---|---|---|---|
| deposit | 119 | 0 | 1.97M |
| withdrawal, round over several calls (sends none) | 112 | 2 | 2.08M |
| withdrawal, whole round of 8 markets in the call (measured) | 62 | 10 | 2.07M |
| `closeFor` / `processWithdrawal`, 8 closes | 32 | 8 | 1.03M - 1.08M |
| stop (`triggerEmergency`), 8 closes | 32 | 8 | 1.05M |
| `emergencyClose`, 8 closes | 32 | 8 | 1.03M - 1.07M |

Risks and what bounds them:

| # | Risk | Bound | Status | Test |
|---|---|---|---|---|
| NC-1 | A position or balance in a market the walks do not read would escape the mark check, the closes and the stop. | In strict mode the account changes only through the vault's own orders; every order that may open activates its market; prune needs a flat market, no counted resting order and no opening order or cancel within `CORE_CREDIT_BLOCKS`. Tokens or USDC anyone sends to the account are not counted until the vault buys that token (an undercount, as for an untracked token; sold after a stop by `sellUntrackedSpot`). | done | `ActiveMarkets.test_prune_*` |
| NC-2 | A resting order HyperCore cancels by itself (margin, self-trade) stays counted until `cancelOrder` releases it, so its market stays active; after a stop, orders cancelled by HyperCore order id (`triggerEmergency`, `emergencyCancel`) keep their count unless the leader or trading key also cancels them by client id. | It only keeps a market in the walks (gas), never hides one. | accepted | — |
| NC-3 | The walks grow with what the vault holds, and the leader decides that: with every listed market held (or kept active by resting orders) a deposit or withdrawal reads every held perp (~30-35k chain gas each: position, mark, oracle) and token (~40k). At 25 perps + 10 tokens a deposit is about 1.97M and a withdrawal 2.08M; somewhere past about 35 held perps with 10 tokens they no longer fit 2.5M of a small block and must be sent in a big block (30M, `evmUserModify`). Closes and the stop stay bounded by `CLOSES_PER_CALL`. | Not capped. A cap on the active set would bound it but limit what a vault can hold at once. Closed 2026-12-25: at most 30 active (`MAX_ACTIVE`), measured within 2.5M (see the next subsection). | done | `M9_MarketsFitASmallBlock` |
| NC-4 | Anyone can prune; dust below 10 USD on a pruned token or dex leaves the NAV. | At most 10 USD per token or dex, and only once flat; `recover` kind 1 brings a pruned dex's USDC back; the next buy counts the token again. | accepted | `ActiveMarkets.test_prune_spotOnlyBelowDust`, `test_prune_hip3DexOnceEmptyAndQuiet` |
| NC-5 | A round spread over calls closes each market when its call comes: a market the leader opens mid-round is closed by the same fraction too, and the leader's trades between calls change what each fraction takes. The worst case stays held (the round is unmeasured), so the leaver pays nothing for it; the stayers carry the band on those closes. | Calls a few seconds apart, sent by the site; no market twice per round. | accepted | `ActiveMarkets.test_round_spreadOverCallsClosesEachMarketOnceBySameFraction` |
| NC-6 | Vaults holding 9 or more markets lose the closing-cost measurement (worst case kept); 6 to 8 now measured where the old cap allowed 6. | As designed (doc, change 5). | accepted | `M9.test_fixed_roundThatFitsOneCallGoesOutWithTheWithdrawalAndIsMeasured`, `test_fixed_chunkedWithdrawalFitsAndIsPaid` |
| NC-7 | The positions hash is now a sum of `keccak256(asset, size)` over open positions (order of the list and flat markets do not matter, so a prune does not spoil a measurement); a sum is weaker against collisions than a chained hash. | Finding another set of positions with the same sum needs a k-sum search over 256 bits with positions the vault actually holds after its own closes. | accepted | `ActiveMarkets.test_prune_betweenClosesAndMeasurementKeepsTheMeasurement` |
| NC-8 | Token decimals are read once when a token is tracked (strict: at creation). Assumed fixed once a spot token is deployed; not checked against a source. | A change would misprice the token in the NAV. | testnet / knowledge item needed | `SpotMarkets.test_strictSpot_onlyWhenTheFactoryAllowsIt` |
| NC-9 | HyperCore vault exits (`_coreVaults`, at most 4) are not counted in `CLOSES_PER_CALL`. | At most 4 reads and 4 actions on top of a call (~200k). | accepted | — |

Interface changes (web ABIs to sync): new `prune(uint32)`, `untrackSpot(uint64)`, `removePerpDex(uint32)`,
`untrackCoreVault(address)`, views `activeMarkets(uint32)` and `closedInRound(uint256,uint32)`, constant
`CLOSES_PER_CALL`; `MAX_MARKETS` removed; `TrackedSpot` (in `lists()`) gains `szDecimals` and `weiDecimals`; new events
`MarketActivated`, `MarketPruned`, `PerpDexRemoved`, `SpotUntracked`, `CoreVaultUntracked`; new error `CannotPrune`.

### Owner decisions of 2026-12-25 (second pass, same branch)

Design: `docs/design/NO_LIST_CAPS.md`, "Owner decisions, 2026-12-25". (Reviewed afterwards: see "Reviews in order" at the top.)

What changed:

- **Exposure cap per vault.** `MAX_EXPOSURE_BPS` (3x) is gone; `VaultParams.maxExposureBps` (uint32) is fixed at
  creation, validated by the factory in strict mode to 10_000 (1x, `MIN_EXPOSURE_BPS`) – 500_000 (50x,
  `NO_EXPOSURE_CAP_BPS`); at 50x the check is skipped and no exposure bookkeeping is kept. View: `maxExposureBps()`.
- **No mark-band pause.** `MARK_BAND_BPS` and `requireMarksNearOracle` are gone. `CoreValuation.markSkew(_active)`
  walks the held perps once (position, mark, oracle: the same reads the band check made) and returns what valuing
  them at the side worse for the person trading shares adds (`up`: longs at max(mark, oracle), shorts at min) or
  takes off (`down`: longs at min, shorts at max). A deposit is priced at NAV + held-back closing costs + `up`, a
  withdrawal at NAV − `down` (also for the performance fee it pays and the price it records). New view
  `quotePrices()` returns both, so the site sets `maxPrice` and `minAssets` from them. The NAV everywhere else (the
  drawdown checkpoint and stop, `sharePrice`, order size and exposure, the liquidity buffer, activation) stays at the
  mark: valuing those at a worse side would let anyone who moves a mark trigger a drawdown sighting in either
  direction, and the mark is what HyperCore liquidates on (M2). In-flight accounting reads the unadjusted HyperCore
  value, so the adjustment cannot make a landed deposit look in flight or the other way round. HIP-3 order checks
  (`requireInHip3Band`) are unchanged.
- **No unclosed allowance.** `UNCLOSED_WITHDRAWAL_BPS`, `UNCLOSED_WINDOW`, `unclosedOut`, `unclosedSince` and
  `_mustClose` are gone. Every withdrawal is paid at once from HyperEVM cash as far as it goes (in request order, as
  before) and starts closing its share of every position whether paid or not: in the call when the strict vault holds
  at most `CLOSES_PER_CALL` markets, otherwise through `closeFor` / `processWithdrawal` with the worst case kept
  (`UNMEASURED`). It pays `closeFeeBps` on its share's notional and, in strict mode, holds back the worst case
  (`closeSlippageBps` + taker fee), settled to the measured cost as before. Slices under 10 USD are skipped as
  before (the close fee is still charged on them; the hold comes back in full once measured).
- **Platform parameters in VaultFactory.** `MIN_WITHDRAWAL`, `TAKER_FEE_BPS`, `CLOSE_SLIPPAGE_CAP_BPS`,
  `CLOSE_RETRY_DELAY`, `MAX_TRADER_TTL` and `CORE_CREDIT_BLOCKS` are gone from the vault. `PlatformTunables` (one
  storage slot) is set by `setTunables` (owner only, each field within bounds in code, event `TunablesSet`) and read
  by every vault of the factory through one `tunables()` call when it uses them (`_tunables`, `_creditBlocks`).
  Defaults are the old constants. Bounds and their reasons: `docs/PARAMETERS.md` section 2a.
- **At most 30 active assets** (`MAX_ACTIVE`, perps and tokens together, strict mode): an order that would activate
  a 31st reverts `TooManyOpen(30)`; `prune` frees a slot. Basis: knowledge V9. Agent mode keeps its own caps.
- **Size.** OpenVault 24,178 B, OpenVaultQueue 24,316 B, OpenVaultOps 24,060 B, OpenVaultStop 19,689 B (limit
  24,576): removing the band check, the allowance and nine public constants paid for the new code, so no module was
  split further. Queue keeps 260 B, OpenVault 398 B, Ops 516 B.

Measured with `test/audit/M9_MarketsFitASmallBlock.t.sol` (method above): 60 listed, 30 held (22 perps + 8 tokens;
the 25 + 5 split measured too), every held perp's mark 0.4% off its oracle so the worse-side walk prices each one.
The factory read is a contract call and is inside the EVM part of each estimate.

| Call | Precompile reads | CoreWriter actions | Chain gas (estimate), 22 + 8 | 25 + 5 |
|---|---|---|---|---|
| deposit | 102 | 0 | 1.75M | 1.69M (99 reads) |
| withdrawal, round over several calls (sends none) | 95 | 2 | 1.87M | 1.82M |
| withdrawal, whole round of 8 markets in the call (measured) | 60 | 10 | 2.07M | — |
| `closeFor` / `processWithdrawal`, 8 closes | 18-32 | 6-8 | 0.86M - 1.09M | 0.88M - 1.09M |
| stop (`triggerEmergency`), 8 closes | 32 | 8 | 1.05M | 1.05M |
| `emergencyClose`, 8 closes | 18-32 | 6-8 | 0.70M - 1.05M | 0.72M - 1.07M |

All within 2.5M of a small block, so `MAX_ACTIVE` = 30 fits; NC-3 is closed by it.

Risks and what bounds them:

| # | Risk | Bound | Status | Test |
|---|---|---|---|---|
| OD-1 | (Since the independent review: `prune` waits at least 30 blocks and an in-flight deposit at least 10, fixed when sent; a late fill after a prune is brought back by `reactivate`. What follows is the state before.) `coreCreditBlocks` shorter than HyperCore's real delay (5 blocks allowed). It times: a deposit counted in flight (ends early: the NAV is short by it until it lands, so shares sell cheap and leavers get less); the wait after a deposit; `prune` (an opening order still on its way when the market is pruned fills into a position the closes, the stop and the worse-side pricing do not read, though the NAV counts it through the dex summary); the closing-cost windows (a late order or close enters the measurement: the positions hash catches a position change, a pure realised-USD change it does not); the exposure count of recent IOCs (ends early: more than the cap can be sent in a burst); the drawdown reset (a lift held a shorter time forgets a drawdown). Lowering it while a deposit is in flight ends that deposit's count at once. | Owner = Safe, bounds 5–60, default 10 (about twice "a few seconds", W5). No money can move to the owner through it. A fixed floor for `prune` and in-flight deposits would remove (a) and (b) whatever the parameter: not done, the owner asked for 5–60. | open (owner discipline), testnet 45, 49 | `PlatformTunables.test_existingVault_readsCoreCreditBlocks` |
| OD-2 | (Fixed by the independent review's M-1: one measurement at a time, see the next subsection.) Every withdrawal now closes, so withdrawals within `coreCreditBlocks` of each other make the later one's window unmeasurable: it keeps the whole worst case (with the stayers). Busy vaults charge leavers the worst case often; a vault holding more than 8 markets always does (NC-6). Someone can also make the next leaver pay the worst case by withdrawing a few dollars just before (griefing for the cost of their own close fee). | The worst case is what the leaver was quoted (`quotePrices` / `minAssets`); it stays in the vault, not with the griefer. | accepted (cost on users) | `H6.test_otherHoldersWithdrawalFirstInBlock_windowNotMeasured_worstCaseKept` |
| OD-3 | The close fee is charged on the share's whole notional, including slices under 10 USD that are skipped, and in Agent mode the taker fee too even if the caller lists no markets. | Small: `closeFeeBps` ≤ 1% of a slice under 10 USD per market; the site lists markets in Agent mode. | accepted | `PlatformTunables.test_smallStrictWithdrawal_subTenDollarSliceSkipped` |
| OD-4 | Worse-side pricing makes depositors and leavers pay L × |mark − oracle| whenever the two differ for real (fast markets, mark leading the oracle), not only when pushed. | Paid to the holders who stay; the gap is usually a few bps (M1). The site shows both prices. | accepted (product) | `H11.test_fixed_quotePricesFollowTheWorseSide` |
| OD-5 | A position the worse-side walk does not read: Agent mode (no active set; unchanged, the band check was strict-only too) and OD-1 (b). | Agent mode rests on trust (R15). | accepted | — |
| OD-6 | The drawdown stop and `sharePrice` still read the mark: a pushed mark can start a drawdown sighting, as before. | It must hold `PRICE_CONFIRM_DELAY` (10 min) with sightings 2.5 min apart; a deployer or book push of 10 minutes is visible and costly. Unchanged by this pass. | accepted | — |
| OD-7 | `maxExposureBps` at 50x removes the H-12 bound: a strict vault can reach the market's top leverage with orders each within `maxOrderNotionalBps`, and a pushed mark can liquidate it at prices no band checks. | The leader chooses it at creation and the site shows it as the vault's risk level; depositors choose the vault. | accepted (product) | `PlatformTunables.test_maxExposure_offAtFiftyX` |
| OD-8 | Tunables change existing vaults' behaviour: `minWithdrawal` up to 100 USDC (a full exit is always allowed), `closeRetryDelay` up to 10 min, `maxTraderTtl` (a key already set keeps its expiry), `closeSlippageCapBps` 1–5% (retry bands; the first round's hold uses the vault's own `closeSlippageBps`, so a cap of 5% widens later rounds the stayers pay for). | Bounds in code; every change evented; no path to the owner's benefit. | accepted | `PlatformTunables.test_tunables_*`, `test_existingVault_*` |
| OD-9 | A rogue factory (a clone initialized by anyone) answers `tunables()` with any values, `coreCreditBlocks` 0 included. | Such clones are not `factory.isVault` and the site does not open them (H-3). | accepted | `H3_RogueClone` |

Old tests that encoded removed rules and were changed (each says so in its comment):
`OpenVault.test_withdraw_smallOneClosesItsShareAndPaysTheFee` (was `smallOneLeavesPositionsAloneAndPaysNoFee`),
`ReviewFixes.test_inFlightUsdc_withdrawalClosesItsShareEitherWay` (was `inFlightUsdcCountsAsFree_noForcedClose`),
`ReviewFixes.test_splitWithdrawalsStillClose`, `LeaderStrict.test_fixed_leaderConsumesUnclosedQuota`,
`OutsiderAttacks.test_fixed_frontRunUnclosedWindow_victimUnaffected`, three tests of `H6_CloseCostStaleBaseline`
(another holder's withdrawal now closes too), and
`H11_MarkPushSharePrice` (rewritten: the band tests became pushed-mark tests, up and down 1% and 10%, longs and
shorts, for deposits and withdrawals). `EmergencyDistribution.test_distribute_honoursWithdrawalsRequestedBeforeTheStop`
lets the withdrawal's close land before the stop (the simulator does not hold a reduce-only close to what is left).
New: `test/PlatformTunables.t.sol`, `ActiveMarkets.test_maxActive_thirtyFirstRefusedUntilAPrune`,
`M9.test_fixed_variant25PerpsAnd5TokensFits`, `M9.test_fixed_thirtyFirstAssetRefused`.

Interface changes (web ABIs to sync, `npm run contracts:sync`): `VaultParams` gains `maxExposureBps` (uint32, last
field); new vault views `maxExposureBps()`, `quotePrices()`, constant `MAX_ACTIVE`; removed vault constants
`MIN_WITHDRAWAL`, `UNCLOSED_WITHDRAWAL_BPS`, `TAKER_FEE_BPS`, `CLOSE_SLIPPAGE_CAP_BPS`, `CORE_CREDIT_BLOCKS`,
`CLOSE_RETRY_DELAY`, `MAX_TRADER_TTL`, `UNCLOSED_WINDOW`, `MAX_EXPOSURE_BPS` and getters `unclosedOut`,
`unclosedSince`; new error `TooManyOpen(uint256)`; `MarkOffOracle` stays (HIP-3 order checks). VaultFactory: new
`setTunables(PlatformTunables)`, `tunables()`, event `TunablesSet(PlatformTunables)`, constants `MIN_EXPOSURE_BPS`,
`NO_EXPOSURE_CAP_BPS` and the bounds `MIN_MIN_WITHDRAWAL` … `MAX_CORE_CREDIT_BLOCKS`. The site's terms must read
the live tunables from the factory (the generated constants in `web/lib/vaults/math.ts` no longer exist in the vault).

### Independent review of the branch (2026-12-25) and fixes

Findings of the independent review of `feat/no-market-caps` (PoCs in `contracts/test/review/`), and what was done.
(Reviewed afterwards: see "Reviews in order" at the top.)

| # | Finding | Fix | Status | Tests |
|---|---|---|---|---|
| H-1 | A fill that lands after `prune` (an order HyperCore runs later than `coreCreditBlocks`, which can be 5) leaves a perp position outside `_active`: withdrawals, the worse-side pricing and the strict stop never read it, and `distribute` reverts `PositionsOpen` for good. | (1) `reactivate(asset)`, anyone: a listed perp (`isMarket`, not a spot pair) holding a position outside the active set joins it again; allowed after a stop and past `MAX_ACTIVE` (a position the walks do not read must never stay so). (2) A strict `emergencyClose` / `triggerEmergency` first activates any such perp the caller names, so the same step closes it. (3) `prune` waits at least `PRUNE_FLOOR_BLOCKS` = 30 blocks after the market's last opening order or cancel (and a HIP-3 dex after its last USDC move), whatever the parameter: 30 s at one small block a second (W9), about seven times the longest action delay observed (~4 s, V7) against "up to a few seconds" (W5); pruning only saves gas, so the wait costs nothing. | done | `ReviewActiveSet.test_fixed_*`, `test_reactivate_*`; `ReviewFloorsAndPricing.test_fixed_L2_pruneWindowIsTheLargerOfParameterAndFloor` |
| H-2 | A pruned spot token whose resting buy fills later (a released cancel that did not take effect, W6/W8) leaves the NAV short by the buy; an accomplice deposits cheap and leaves after `trackSpot` or a one-unit buy. | Owner's choice (follow-up below): a strict `prune` of a spot token also needs no USDC on hold on the vault's spot account (`spotBalance(vault, USDC).hold == 0`: no resting spot buy of any token), and none of the token itself on hold (no resting sell of it); a cancel releases a counted order only once it is `PRUNE_FLOOR_BLOCKS` and 30 s old. Resting (GTC/ALO) orders stay allowed on every market. | done | `ReviewActiveSet.test_fixed_H2_*` (were `test_openH2_*`) |
| H-3 | The leader can force `UNMEASURED` (a 9th active asset with an order that fills nothing, kept by a resting order, or `moveUsdc` / `withdrawFromCore` in the window) so a leaver forfeits the whole worst case. | (1) Measurability counts only the perp closes the withdrawal would send (a position whose slice reaches 10 USD, from the worse-side walk the withdrawal makes anyway); a round sends at most `CLOSES_PER_CALL` orders and markets with nothing to send cost only their reads, so flat markets never push a round into more calls. (2) The leader exception applies on the unmeasured path: the leader's orders, `moveUsdc`, `moveDexUsdc`, the leader's `withdrawFromCore` and the leader's stop all set `lastOrderBlock`; a round that cannot be measured with any of them within `coreCreditBlocks` keeps nothing from a non-leader (`_unmeasured`). (3) The hold is at most `MAX_HOLD_BPS` = 5% of what the withdrawal is worth: it covers the defaults (1% band + 5 bps) up to ~4.7x and any measured cost up to 5% of the exit; above it the stayers carry the excess, as for every Agent-mode exit. | done | `ReviewWorstCase.test_fixed_leaderFlipsToNineActive_holdComesBack`, `test_fixed_restingOrderKeepsNinthActive_exitStillMeasured`, `test_fixed_unmeasuredRound_leaderActivityInTheWindow_nothingKept`, `test_fixed_magnitudeAtTenTimes_holdCappedAtFivePercent`, `M9.test_fixed_flatActivesDoNotPushTheRoundOut_measured` |
| M-1 | Overlapping withdrawals spoil each other's measurement (any close, perp USD move or deposit within the window makes the later one unmeasured), and a griefer who withdraws just before profits pro rata from the forfeited hold. | One measurement at a time instead of a joint settlement (see below). | done | `ReviewWorstCase.test_fixed_OD2_grieferGainsNothing`, `test_fixed_overlappingWithdrawals_bothMeasured`; `H6.test_fixed_otherHoldersWithdrawalFirstInBlock_bothMeasured`, `test_fixed_sendInTheBlockBefore_measuredAfterTheEarlierOneSettles`; `H7.test_fixed_withdrawalSplitInTwoCallsInOneBlock_eachMeasured` |
| L-1 | `withdraw` pays up to 30 queued withdrawals on top of a 30-asset walk and can exceed a small block. | A withdrawal (like a deposit) pays at most 5 queued ones; `processWithdrawal` and `distribute` at most `MAX_PER_CALL` = 10 (was 30), and `processWithdrawal` 5 when it also goes on with a closing round. | done | `ReviewQueueGas.test_fixed_paymentsPerCallCapped`, `ReviewFixes.test_longQueuePaidInBatches` |
| L-2 | The prune and in-flight windows read the tunable alone, at use time: a low value, or one lowered while a deposit is in flight, cuts them short. | Floors in code: prune 30 blocks (H-1), in-flight `IN_FLIGHT_FLOOR_BLOCKS` = 10 (the default; ~25x the measured 0.35-0.43 s credit, X2). A deposit's in-flight window is fixed when it is sent (`pendingToCoreUntil` = send block + max(parameter, 10)), so lowering the parameter cannot end its count; this also saves a factory call in every NAV read. The prune window has no per-item snapshot: the 30-block floor already bounds a lowered value. | done | `ReviewFloorsAndPricing.test_fixed_L2_*` |
| Info | At extreme leverage × mark-oracle gap withdrawals revert `VaultInsolvent` while deposits go through; the close fee was charged on slices no close sends. | Both revert while the NAV minus the leaver-side adjustment is not positive, and `quotePrices` returns (0, 0) then. The close fee and the hold are charged only on the slices the closes send (perps at the price their close is banded from, tokens at their oracle, each at least 10 USD); a withdrawal with nothing to send starts no round. | done | `ReviewFloorsAndPricing.test_fixed_info_*`, `PlatformTunables.test_smallStrictWithdrawal_subTenDollarSliceSkipped` |

**M-1, how the scheme works and why it is sound.** A joint settlement needs the positions every member's closes
leave, but a member that sends before the previous member's closes land reads stale positions (precompiles show the
block's start, P2; actions land after the block, W5), so its expected positions are wrong. Instead:

- Only one closing-cost measurement runs at a time (`_measuring`). Any strict withdrawal close call for another
  withdrawal (first round, chunk or retry) first tries to settle it and sends nothing in that call (the round goes out
  with the next call; the site keeps calling `processWithdrawal`). A measurement settles as soon as its positions are
  where its closes leave them, or after `coreCreditBlocks` with the worst case if they never get there, so the wait is
  a block or two and at most the window. No withdrawal's closes ever land in another's window, so nobody can make
  someone else's exit unmeasured; a griefer only delays it and pays for his own closes.
- While a measurement runs, no deposit is sent to HyperCore (it stays on HyperEVM, counted in the NAV) and the queue
  moves no perp USD to spot except in the measurement's own send block; `processWithdrawal` and `distribute` settle it
  before asking HyperCore for USDC.
- A first round that holds back a cost is `PENDING` until it goes out and is measured from then (against its send
  block's mark, as a chunked round already was). Its baseline is the accounts now if quiet (no USDC in flight, no
  unsettled close or perp move newer than the window, `_cleanBaseline`), else `_closeBase`: the realised USD taken when
  the queue first moved perp USD to spot in a quiet period, valid while no perp close, leader activity or deposit came
  after it and in the same funding hour; moves after it are counted in `perpOut`. Otherwise it waits. Moves and closes
  of a measurement settled with its positions matched count as landed (`_landedThrough`).
- A slice under 10 USD is no close (no fee, no round), so a few-dollar withdrawal touches nothing.
- Residual: a stop step by the drawdown or overdue rule during a measurement spoils it (worst case kept); the leader's
  stop counts as leader activity. A chain of withdrawals each sending closes can delay a waiting round (each costs its
  sender his own close fee and slippage; no money moves to him).

Deviations from the review's suggestions, with reasons:

- H-3 "fits one call" counts perps only, not tokens at or above dust. Spot sales do not move the perp accounts'
  realised USD or the positions hash, so a round whose perp closes go out in one call is measurable however many
  token sales follow; counting tokens would let anyone push the count by sending a tracked token to the account.
- M-1: one measurement at a time instead of joint settlement (above).
- The withdrawal call itself sends its round only while the vault holds at most `CLOSES_PER_CALL` active assets (the
  gas rule as before); otherwise the round is `PENDING` and measured in the next call, which sends every perp close.
  Measured in M9: sending 8 closes after both walks over 30 assets in one call was 3.36M.
- Size: deposits moved from `OpenVaultQueue` to `OpenVaultStop` and the distribution from `OpenVaultStop` to
  `OpenVaultQueue`; Queue and Stop activate the vault by calling its own `activate` (code in Ops).

Gas (`test/audit/M9_MarketsFitASmallBlock.t.sol`, method above; 60 listed, 22 perps + 8 tokens held unless stated):

| Call | Precompile reads | CoreWriter actions | Chain gas (estimate) |
|---|---|---|---|
| deposit | 102 | 0 | 1.78M (25 + 5: 1.72M) |
| withdrawal, round over several calls (sends none) | 96 | 2 | 1.94M (25 + 5: 1.90M) |
| withdrawal, whole round of 8 markets in the call (measured) | 60 | 10 | 2.10M |
| withdrawal, 30 active of which 8 perps hold (sends none, `PENDING`) | 68 | 2 | 1.72M |
| `closeFor`, those 8 perp closes plus 14 flat perps read (measured) | 49 | 8 | 1.78M |
| `closeFor` / `processWithdrawal`, 8 closes | 18-36 | 6-8 | 0.86M - 1.15M |
| stop (`triggerEmergency`), 8 closes | 36 | 8 | 1.11M |
| `emergencyClose`, 8 closes | 18-36 | 6-8 | 0.70M - 1.12M |

All within 2.5M of a small block. The 4 extra reads per chunk (36 against 32) are the look-ahead past the call's
last order (a market with nothing to send is marked done without taking a place).

Interface changes (web ABIs to sync, `npm run contracts:sync`): new `reactivate(uint32)`; new constants
`PRUNE_FLOOR_BLOCKS` (30), `IN_FLIGHT_FLOOR_BLOCKS` (10); new getter `pendingToCoreUntil()`; `MAX_PER_CALL` is 10
(was 30); `emergencyClose(uint32[])` now reads its list in strict mode; `quotePrices()` returns (0, 0) while the
vault is worth nothing at the leaver's side; `deposit` and `depositWithPermit` revert `VaultInsolvent` in that case.
No event or error added. Internal: `CloseCost` gains `baseBlock`; `CoreOrders.closeRound` returns a `CloseResult`;
`CoreValuation.markSkew` and `valueAndClosable` take the withdrawal's fraction. Deposits run in `OpenVaultStop`,
`distribute` in `OpenVaultQueue` (same vault ABI).

Sizes: OpenVault 24,026 B, OpenVaultQueue 24,012 B, OpenVaultOps 24,405 B, OpenVaultStop 21,279 B, CoreOrders
11,723 B, CoreValuation 11,020 B (limit 24,576).

Old tests changed (each says so): `ActiveMarkets.test_prune_*` and `test_maxActive_*` wait the prune floor;
`H6.test_otherHoldersWithdrawalFirstInBlock_*` and `test_sendInTheBlockBefore_*` (were "worst case kept", now both
measured); `H7.test_fixed_withdrawalSplitInTwoCallsInOneBlock_*` (now each part measured); `EmergencyDistribution.
test_distribute_honoursWithdrawalsRequestedBeforeTheStop` (the hold comes back: the leader's stop spoiled it);
`LeaderStrict.test_fixed_leaderConsumesUnclosedQuota` (hold cap); `PlatformTunables.test_smallStrictWithdrawal_*`
(fee only on slices sent); `ReviewFixes.test_longQueuePaidInBatches` (10 per call); `Recovery.
test_opsModule_calledDirectly_doesNothing` (module split).

### Follow-up fixes (2026-12-25): H-2, exposure release on cancel, builder re-approval

(Reviewed afterwards: see "Reviews in order" at the top.)

| # | Issue | Fix | Status | Tests |
|---|---|---|---|---|
| H-2 | See the table above: a resting buy whose released cancel did not take effect fills after its token was pruned. | `prune` (strict, spot token) reverts `CannotPrune` while `PrecompileLib.spotBalance(vault, USDC).hold` is not 0, on top of the existing conditions (no counted resting order, prune window passed, balance under 10 USD at a readable oracle). USDC on hold is the USDC the vault's resting spot buys lock, perp margin not included (knowledge P8; see "Facts this relies on"). So a buy whose cancel failed keeps every token unprunable until it fills (its token then holds a balance, is counted in the NAV and cannot be pruned) or is really gone. The reverse path: a token's own `hold` is what a resting sell of it locks; `CoreValuation.untrackSpot` also refuses a token with any of it on hold. It does not change the NAV (the sell's fill brings USDC, which is always counted, and `total` already includes the held tokens, which the dust check reads), but it keeps "nothing rests on a pruned token" and costs no extra read. | done | `ReviewActiveSet.test_fixed_H2_releasedCancelLeavesRestingBuy_pruneRefusedWhileUsdcOnHold_fillCounted`, `test_fixed_H2_tradingKeyAlone_pruneRefused_oneUnitBuyMovesNothing`, `test_fixed_H2_cancelTookEffect_pruneAllowed`, `test_fixed_H2_buyRestingOnAnotherToken_noTokenPruned`, `test_fixed_H2_restingSellOfDust_pruneRefusedUntilGone` |
| ER-1 | A cancel sent soon after its order can run first on HyperCore and find nothing (the order of actions is not documented, W8; failures are silent, W6). `cancelOrder` released the order's notional from `restingOpen` at once, so resting opening perp orders could stack past `maxExposureBps` (place, cancel in the same block, repeat). | `cancelOrder` releases a counted order (its notional from `restingOpen` and its market's `resting` count) only if the order was placed at least `PRUNE_FLOOR_BLOCKS` (30) blocks and `CANCEL_RELEASE_SECONDS` (30) seconds earlier. An earlier cancel still sends the HyperCore cancel, and the order stays counted until a later `cancelOrder` (resending a cancel is harmless). Each client id's placement block and time are stored for good (`cloidPlaced`), and any order naming a client id used before reverts `CloidRequired`, so a cancel by id can only ever reach the order it was given to. The market count is kept with the notional (not only the notional) so a market whose early cancel failed also waits for its prune. | done | `ReviewCancelRelease.test_cancelBeforeTheFloor_sentButKeepsTheOrderCounted`, `test_cancelNeedsBlocksAndSeconds`, `test_failedEarlyCancels_cannotStackRestingOrdersPastTheCap`, `test_cloidNeverReused` |
| B-1 | A vault approves the builder fee only at activation, so a later `VaultFactory.setBuilder` never reached existing vaults (design doc, "Next mainnet deploy"). | `approveBuilder()` on the vault: reads the factory's current `builder` and `builderMaxFeeRate`; does nothing when the builder is zero; otherwise stores them on the vault (`builder()`, `builderMaxFeeRate()`), sends `approveBuilderFee` and emits `BuilderApproved`. Anyone can call it when the factory's values differ from the vault's; when they are the same only the leader can (to resend after a silent failure), and an outsider's call does nothing, so nobody can make the vault's account send a stream of actions. Before activation it activates first (as every call does). Strict-vault CoreWriter orders carry no builder field, so the fee applies only to orders sent through the HyperCore API (the Agent-mode key); that is expected. | done | `BuilderApproval.test_approveBuilder_*` |

Why the rules are sound:

- **No fill on a pruned token.** A spot buy is the only way a token balance grows from the vault's own orders, and
  every buy goes through `placeOrder`, which activates the token. A buy that is still on its way is covered by the
  prune window (orders and cancels at least 30 blocks old); a buy that rests holds USDC, so `hold` is not 0 and no token
  leaves; a buy that filled left a balance, so its token fails the dust check. The precompile shows the account as of
  the block's start (P2), which is after the 30-block window, so a resting buy is visible. Only the vault's own orders
  can put USDC on hold, so an outsider cannot block a prune; the leader can (by resting a buy), as he already can with
  any counted order, and that only keeps an asset in the walks (gas, `MAX_ACTIVE`).
- **No stacking past the cap.** HyperCore runs an action "up to a few seconds" after its block (W5; ~4 s observed, V7).
  A cancel sent 30 blocks and 30 seconds after its order cannot run before it, so the race of W8 cannot leave a released
  order resting. A cancel that fails for another reason after that (W6) still releases; that order then rests outside
  `restingOpen` until it fills or the leader cancels it again: bounded by one order per failed late cancel, not
  repeatable at will within a block.
- **Builder approval.** The approved rate is the factory's (owner = Safe); an approval only allows orders that name
  the builder to pay up to that rate, and only the Agent-mode key's API orders can name it. No money moves.

Facts this relies on: the H-2 fix assumes the spot-balance precompile's `hold` for USDC equals the USDC locked by
resting spot buys and excludes perp margin (the owner's statement, named P7 in the brief). **It is not in
`docs/knowledge/hyperliquid-facts.md` yet** (that file's P7 is the `accountMarginSummary` fact); it should be added
with its source, and confirmed on testnet: a resting spot buy shows in `hold`, a filled or cancelled one leaves it, open
perp positions leave it at 0 in standard account mode (the vault sets standard mode at activation; in unified mode, X8,
holds may include more and prunes of tokens would be refused while perps are open, which costs gas, not money). If
`hold` read 0 for a resting buy, the fix would fall back to the release rule (ER-1) alone, which closes the W8 race but
not a cancel that fails late.

Simulator: the stock simulator returns `hold` 0 and ignores cancels. `lib/hyper-evm-lib` is a submodule, so it is not
changed; `test/mocks/SpotHoldSim.sol` (`SpotHoldHyperCore`, etched over the simulator's HyperCore with no storage of its
own, and `SpotHoldPrecompile` at 0x801) adds the hold of an account's resting spot orders (a buy holds its quote at the
limit price, a sell its base) and `dropPending` to model a cancel that took effect. Only the H-2 tests install it.

Interface changes (web ABIs to sync, `npm run contracts:sync`): new `approveBuilder()`, event
`BuilderApproved(address indexed builder, uint64 maxFeeRate)`, getter `cloidPlaced(uint128) returns (uint64 blockNumber,
uint64 timestamp)`, constant `CANCEL_RELEASE_SECONDS` (30). Changed behaviour: `cancelOrder` releases only orders past
both floors; `placeOrder` reverts `CloidRequired` for any client id used before (IOC and reduce-only included; 0 still
means none); `prune` refuses a token while USDC or the token is on hold. `prune` and `approveBuilder` run in
`OpenVaultStop` (same vault ABI). The factory is unchanged (the vault reads its existing `builder()` and
`builderMaxFeeRate()` through `IPlatformBuilder`). The site's terminal should wait 30 blocks / 30 s before a cancel it
relies on to free room, or call cancel again later.

Old tests changed (each says so): `ActiveMarkets.test_prune_restingOrderCountedUntilReleasedAndLanded` and
`H1_TradeFeeUnsizedOrder.test_fixed_sizedOrdersThatNeverFillTakeNothing` wait the release floors before their cancels;
`ReviewActiveSet.test_openH2_*` became `test_fixed_H2_*`.

Sizes after the follow-up: OpenVault 24,150 B, OpenVaultQueue 24,113 B, OpenVaultOps 23,727 B, OpenVaultStop
23,160 B, CoreOrders 11,723 B, CoreValuation 11,045 B (limit 24,576). Gas (M9) unchanged within noise: worst call
2.10M chain gas (withdrawal with its one-call round), deposit 1.78M, every chunk under 1.2M. A `placeOrder` with a
client id costs one more storage write (~22k); a strict token `prune` one more precompile read.

### Second independent review (2026-12-25) and fixes

Findings of the second review of `feat/no-market-caps` (PoCs in `contracts/test/review2/`, now regressions named
`test_fixed_*`), and what was done. (Reviewed afterwards: see "Reviews in order" at the top.)

| # | Finding | Fix | Status | Tests (`test/review2/`) |
|---|---|---|---|---|
| R2-H3 | **H-3 residual.** "Fits one call" was still the leader's to set: eight 100 USD dust positions made every large exit count 9 perp slices, `UNMEASURED`, and its whole hold (up to 5%) was kept; and the leader's second address, leaving right after one no-fill order of the leader, got its whole hold back (the leader exception). | A first round is **measured over all its calls**: the baseline is taken before its first call, each call adds what its orders should add (`expected`) and the hash of what each market it walked holds once they fill (`positions`, a sum), and the cost settles after the last call (`CloseCost.sentBlock`: PENDING → SENDING → the last call's block). The "fits one call" distinction is gone. The withdrawal that starts a round **holds the measurement** (`_measuring`) from its first try until its round is out and settled: no other withdrawal's closes, no funds request and no deposit to HyperCore go out meanwhile, and any `processWithdrawal`/`closeFor` call sends that round's next chunk, so it never waits on a caller. The baseline waits for a **quiet account** (no close, funds request, leader activity or deposit in flight within `coreCreditBlocks`, not in an hour's last 2 × `coreCreditBlocks` seconds), at most 4 × `coreCreditBlocks` blocks; the leader's order before an exit therefore only delays it. A window that still cannot be measured keeps **one fixed estimate from everyone alike** (`CloseCost.keep` = half the hold, at most 5% of the withdrawal): no leader exception, no all-or-nothing. | done | `R2_H3Residual.test_fixed_H3residual_dustPositions_roundMeasuredOverTwoCalls`, `test_fixed_H3residual_leaderAltPaysTheSame`, `test_fixed_H3residual_leaderTradesInTheWindow_sameEstimateForAnyone`; `R2_Fixes.test_view_closeCostFollowsTheRound`; `review/ReviewWorstCase.test_fixed_nineSlicesMeasuredOverTwoCalls_leaderActivityOnlyDelays`; `audit/M9.*` |
| R2-M1 | A round that waited could be followed by a retry in the same block (stale `roundAt`, free USDC read at the block's start): over-closing at a doubled band and voiding its own measurement. | `roundAt` is set when a strict round's last call goes out; a new round is refused while this withdrawal's measurement runs or within `coreCreditBlocks` of the vault's last close (`_busy`). | done | `R2_RetryRightAfterRound.test_fixed_retryInTheBlockRoundOneGoesOut_refused`, `test_fixed_noRetryWhileOwnMeasurementRuns` |
| R2-M2a | Spot sales were never measured: a round with no perp close refunded the hold before the sale ran, and its band-edge fill was the stayers'. | A sale adds its notional at the token's oracle to `expected` and the token's balance once sold to `positions`; the measurement reads `CoreValuation.cashValue`: the realised USD of every perp dex **plus spot USDC plus HyperCore vault equity**, so a sale's USDC counts and moves between perp, spot and dexes, and vault exits, change nothing. | done | `R2_SocializedSlippage.test_fixed_spotSale_measured_leaverPaysTheSlippage` |
| R2-M2b | The hold was capped at 5% of the exit, so a measured cost above it was the stayers'. | The hold is the whole worst case (`closeSlippageBps` + taker fee on the close notional, at most what the withdrawal is worth); a measured cost is charged in full. The 5% cap (`MAX_HOLD_BPS`) bounds only what an unmeasured round keeps. | done | `R2_SocializedSlippage.test_fixed_holdNotCapped_measuredCostChargedInFull`; `review/ReviewWorstCase.test_fixed_magnitudeAtTenTimes_measuredAndRefunded` |
| R2-M2c | The queue's perp→spot move in the measurement's send block was booked in `perpOut` when sent; refused (W6), the cost read 0. | No funds request at all while a measurement runs (`_requestFunds` returns while `_measuring` is set); `perpOut`, `perpOutBlock`, `_closeBase` and `_noteBase` are gone (the measurement reads perp and spot USD together, so a move between them needs no bookkeeping); a baseline waits until the last funds request is `coreCreditBlocks` old, so a request (landed or refused) is in it either way. | done | `R2_SocializedSlippage.test_fixed_refusedTransfer_cannotZeroTheCost`, `test_fixed_refusedTransferBeforeTheRound_measuredAfterIt` |
| R2-L | `approveBuilder` let the owner raise every existing vault's builder-fee cap without bound (`setBuilder` had none). | `VaultFactory.MAX_BUILDER_FEE_RATE` = 100 tenths of a bp (0.1% of an API order's notional), checked in `setBuilder` and the constructor. The knowledge file states no Hyperliquid limit, so this is the platform's own bound, chosen so that the owner can never make an existing vault pay more than 0.1% on API orders; the next deploy plans 50 (`docs/PARAMETERS.md`). An outsider passes on only a rate no higher than the vault's; a raise needs the leader's call. | done | `R2_BuilderRate.test_fixed_setBuilder_rateCappedInCode`, `test_fixed_outsiderCannotRaiseTheRate_leaderCan`, `test_fixed_outsiderPassesOnALowerRateOrANewBuilder`; `BuilderApproval.*` |
| R2-I1 | `count`/`closeNotional` were sized on the shares before the performance fee, so a slice the close (sized on the burned shares) skipped could be charged. | `CoreValuation.markSkew` and `valueAndClosable` return each position's size and close price and each token's value; the withdrawal sizes its slices on the burned shares, whole size units as `closeRound` does (`_perpSlices`, `_slices`). `count` is gone. | done | `PlatformTunables.test_smallStrictWithdrawal_closesItsShareAndPays` (exact to 2 micro-USDC) |
| R2-I2 | A `closeFor` that settled another withdrawal's measurement then reverted `NotReady`, rolling the settlement back. | `_closeOwnMarkets` returns `SETTLED` in that case and `_sendCloses` returns true: the call succeeds and the settlement stands. | done | `R2_Fixes.test_fixed_closeFor_settlesAnotherMeasurementWithoutReverting` |
| R2-I3 | `SPOT_HAIRCUT_BPS` was declared but unused, and the NatSpec said tokens were valued with a haircut. | Constant deleted; `coreValue` NatSpec: tokens at their perp's oracle, no haircut. | done | — |
| R2-I4 | A late IOC buy that filled after its token was pruned could not be brought back by anyone. | `reactivate(asset)` also takes a listed spot pair whose token the vault holds at least 10 USD of (at its oracle) off the tracked list: anyone, outside `MAX_ACTIVE`, also after a stop; it waits (`NotReady`) while a measurement runs, except after a stop. | done | `R2_Fixes.test_fixed_reactivateSpot_anyone_aboveDustOnly`, `test_fixed_reactivateSpot_pastMaxActive`, `test_fixed_reactivateSpot_waitsForAMeasurement_notAfterAStop` |
| R2-I5 | Deposits add all of `totalHeld` to the NAV they are priced at, though part will be refunded. | Kept, documented in `_deposit`: counting it in full is the conservative side for the holders already in (a deposit priced below it could be timed just before a kept hold settles and take part of it); the depositor pays at most their share of what is later refunded, and `quotePrices` shows it. | accepted (documented) | — |
| R2-UX1 | The site could not show a withdrawal's pending hold. | New views `closeCost(id)` (the `CloseCost` struct: `held`, `keep`, `sentBlock` state, baseline) and `measuring()` (whose round holds the measurement). | done | `R2_Fixes.test_view_closeCostFollowsTheRound` |
| R2-UX2 | A strict `processWithdrawal` could start a retry round only with a market list. | A strict vault closes its own markets, so `processWithdrawal` starts the retry with an empty list. | done | `R2_Fixes.test_fixed_strictRetryFromProcessWithdrawal_emptyList` |
| R2-UX3 | Can anyone continue a round after the withdrawal is paid? | Yes, and confirmed by a test: `closeFor` and `processWithdrawal` take no signature of the withdrawer's; NatSpec says so. | done (confirmed) | `R2_Fixes.test_fixed_paidWithdrawal_roundContinuedByAnyone` |
| R2-M9 | The reviewer estimated 2.6-2.9M for the worst unmeasured call with tracked HIP-3 dexes and a payment queue. | Measured (below) with 8 perp dexes and 10 queued payments: a withdrawal sending its 8-market round in the call reached 2.56M with 5 payments on the side. Now a deposit or withdrawal pays at most 3 queued withdrawals on the side (`ON_THE_SIDE`, was 5) and a withdrawal that sends its whole round itself at most 1; `processWithdrawal` with a round 3 (was 5). Every call under 2.5M. | done | `audit/M9_MarketsFitASmallBlock.*` |

**Why the measurement over several calls is sound.** The settlement compares two numbers the vault reads as of a
block's start (knowledge P2), the account's USD (`cashValue`) and the positions hash, with what its own orders should
have produced. That holds only if nothing else changed them between the baseline and the settlement:

- Nothing of the vault's own does: while a withdrawal holds the measurement no other withdrawal's closes go out (they
  wait, or the call is redirected to the holder's round), no funds request (`_requestFunds` returns), no deposit to
  HyperCore (`_deployIdle` returns), no token or HIP-3 dex is pruned and nothing is reactivated (both refuse), the
  leader adds no token, perp dex or HyperCore vault to the lists and nothing is recovered into the account (all
  revert `NotReady`; review 3, L-1), and a retry of the same withdrawal is refused. Moves between perp, spot and dexes, and HyperCore vault exits, leave `cashValue` unchanged.
- Whatever was sent before has landed: the baseline needs the last close, funds request and leader activity to be
  `coreCreditBlocks` old (W5) or a settled measurement to have seen its closes land, and no deposit in flight.
- The leader's activity after the baseline, any stop step or other close (`closeSends`, counted from the baseline
  plus the round's own sending calls since review 3, R3-1), a funds request or deposit after the
  baseline, or a new funding hour (M6) make the window unmeasurable; a position or balance that differs from the sum
  after `coreCreditBlocks` (a partial fill, a resting order that filled, a token sent in) does too. Then the fixed
  estimate is kept, whoever withdraws.
- Each call's `expected` is priced at its own block (the perp mark, M2, and the token oracle), and each market is walked
  once per round (since RA-6 by list position, `_walk`: one round partly sent at a time and no `prune` meanwhile; was
  `_closedInRound`), so the sums over calls equal one call over all markets. A flat market adds nothing to the hash,
  so pruning a flat perp between rounds changes nothing; a token with dust would, so tokens wait for the measurement.

**Why one fixed estimate.** Any rule that keeps more or less depending on who spoiled a window lets the leader pick who
pays (R2-H3). With one estimate the leader's second address pays like anyone. Half the worst case: a leaver who spoils
their own window (below) gains only when the real cost is above half the band; someone who spoils another's gains at
most their share of half the hold. Capped at 5% of the withdrawal.

Deviations from the review's suggestions, with reasons:

- Spot sales are measured by the same hash-and-USD scheme rather than by keeping the spot share of the hold; spot USDC
  is read with the perp accounts, which also removed `perpOut`.
- The retry guard uses the vault's last close (any withdrawal's or the stop's), not only this withdrawal's.
- No funds request runs during a measurement (stricter than "no perp USD in its send block"): spot USDC is now
  measured too, so a bridge out of spot would show as cost.
- The baseline waits for a quiet account instead of measuring across leader activity; it also skips an hour's last
  2 × `coreCreditBlocks` seconds, which the review did not ask for, so that a last-second exit is measured in the next
  hour instead of keeping the estimate.
- `sellUntrackedSpot`'s checks moved into `CoreOrders.sellOffList` (size; same vault ABI and event).

Residual risks:

| # | Risk | Bound | Status |
|---|---|---|---|
| R2-1 | A leaver can make their own window unmeasurable and keep the estimate instead of the measured cost: by sending a tracked token to the vault's account during it, by withholding the round's calls until the hour turns (if nobody else calls), or by pulling the bids its closes would hit (a partial fill). | Pays at least half the worst case; gains only when the real cost is above that (thin books), at most half the hold. | accepted |
| R2-2 | The leader (by trading during someone's window) or anyone (by sending a tracked token to the account) can make another holder's window unmeasurable. | The victim pays the estimate instead of the measured cost: at most half the hold, at most 5% of the exit; the spoiler gains only their share of the difference and pays a token transfer or an order. | accepted |
| R2-3 | While a measurement runs, no USDC comes from HyperCore and deposits stay on HyperEVM; each measured round also waits up to `coreCreditBlocks` after the last funds request. Payments that need HyperCore USDC can lag by about `coreCreditBlocks` + the round's calls per measured withdrawal ahead (seconds each), longer while the leader keeps trading (at most 4 × `coreCreditBlocks` blocks, then unmeasured). | Payments from HyperEVM cash (the liquidity buffer) are not delayed; anyone's call pushes the open round. | accepted (cost on users) |
| R2-4 | HyperCore vault equity is in the measured USD: its PnL during the window (seconds) enters the measured cost, either way. | Small (seconds of a vault's PnL on the vault's stake); no strict vault adds HyperCore vaults by trading. | accepted |
| R2-5 | Measurements are not first come, first served: a later withdrawal may take the measurement before an earlier waiting one. | Delay only; each pays its own closes. | accepted |
| R2-6 | Spot measurement assumes a sale's USDC shows in spot `total` when its token balance shows the sale, and that the spot taker fee is taken from the USDC received (so it is in the measured cost). Neither is in the knowledge file. A fee taken in the token would leave the balance off the hash: the round keeps the estimate. | Worst case the estimate for vaults holding tokens. | testnet item |
| R2-7 | The hour margin and the 4-window wait assume about one small block a second (W9). | Slower blocks only lengthen the wait; faster ones shorten it. | accepted |

Gas (`test/audit/M9_MarketsFitASmallBlock.t.sol`, method above, plus 40k per USDC transfer for Circle's proxied token
beyond the mock's; 67 listed, 22 perps + 8 tokens held, 7 HIP-3 dexes with USDC (8 perp dexes in every NAV read), 10
withdrawals queued when Alice leaves):

| Call | Precompile reads | CoreWriter actions | USDC transfers | Chain gas (estimate) |
|---|---|---|---|---|
| deposit (pays 3 queued) | 109 | 0 | 6 | 2.29M (25 + 5: 2.23M) |
| withdrawal, round over several calls (sends none, pays 3) | 102 | 2 | 3 | 2.20M (25 + 5: 2.13M) |
| withdrawal, whole round of 8 markets in the call (pays 1) | 73 | 8 | 1 | 2.26M |
| withdrawal, 30 active of which 8 perps hold (sends none) | 74 | 2 | 3 | 2.00M |
| `closeFor`, those 8 perp closes plus 14 flat perps read | 58 | 8 | 0 | 1.92M |
| `closeFor` / `processWithdrawal`, a chunk (pays up to 3) | 18-45 | 6-8 | 0-3 | 1.05M - 1.41M |
| `processWithdrawal` settling a round (pays up to 10) | 21-39 | 0-2 | 1-9 | 1.06M - 1.64M |
| stop (`triggerEmergency`), 8 closes | 36 | 8 | 0 | 1.11M |
| `emergencyClose`, 8 closes | 18-36 | 6-8 | 0 | 0.70M - 1.12M |

Interface changes (web ABIs to sync, `npm run contracts:sync`): new views `closeCost(uint256) returns (CloseCost)` and
`measuring() returns (uint256)`; getters `perpOut()` and `perpOutBlock()` removed; `CloseCost` gains `keep` (uint120)
and `sent` (bool); `reactivate(uint32)` also takes listed spot pairs and reverts `NotReady` while a measurement runs
(not after a stop); `approveBuilder()` sends a higher rate only for the leader; VaultFactory: constant
`MAX_BUILDER_FEE_RATE` (100), `setBuilder` and the constructor revert `InvalidParams("builderMaxFeeRate")` above it. No
event or error added. Internal constants (read by the site from source): `ON_THE_SIDE` 3 (was 5), `MAX_HOLD_BPS` now
caps what an unmeasured round keeps, not the hold (`web/lib/vaults/math.ts` caps the hold with it and must change: the
hold is the whole worst case, the unmeasured keep min(hold / 2, 5% of the withdrawal)), new `UNMEASURED_KEEP_BPS`
(5000) and `SENDING`; `SPOT_HAIRCUT_BPS` removed. Libraries (relinked at deploy): `CoreValuation.markSkew(perps)` and
`valueAndClosable(dexes, spots, vaults)` return per-market arrays, new `cashValue`, `rawUsd` removed;
`CoreOrders.positionsHash(perps, spots)`, `sellUntrackedSpot` replaced by `sellOffList`; `CloseResult.sent` replaces
`perpsDone`/`perpSent`; `CloseBase` removed. `ARCHITECTURE.md` (ON_THE_SIDE 5, `perpOut` in the measurement) and the
generated `gitbook/reference` need a refresh.

Old tests changed (each says so in its comment): `H6_CloseCostStaleBaseline` (drivers run longer: a round waits for a
quiet account), `H7_CloseCostVoided` (`test_fixed_withdrawalInLastBlockOfHour_waitsForTheNextHourAndIsMeasured`, was
"worst case kept"; `test_fixed_leaderOrderJustBeforeOwnExit_roundWaitsAndIsMeasured`, was "worst case kept"; new
`test_fixed_roundCrossingTheHour_keepsTheFixedEstimate`), `ReviewWorstCase` (`test_fixed_nineSlicesMeasuredOverTwoCalls_
leaderActivityOnlyDelays` replaces the leader exception test; `test_fixed_magnitudeAtTenTimes_measuredAndRefunded`
replaces the 5% hold cap test; the others wait for the funds request), `LeaderStrict`
(`test_fixed_leaderOrderInTheWindow_fixedEstimateKept`, was "nothing charged"; the quota test's hold is uncapped),
`EmergencyDistribution.test_distribute_honoursWithdrawalsRequestedBeforeTheStop` (the stop keeps the estimate),
`ReviewQueueGas` (3 on the side), `BuilderApproval` (raises need the leader), `WithdrawalClosing` and
`PlatformTunables.test_existingVault_readsCloseRetryDelay` (retries wait `coreCreditBlocks` after the last close),
`ActiveMarkets.test_round_*`, `OutsiderAttacks.test_fixed_withdrawWithNoMarkets_*`, `H3_RogueClone`, `H11` control
(more calls), `M9` (new scenario).

Sizes: OpenVault 23,680 B, OpenVaultQueue 24,425 B, OpenVaultOps 23,532 B, OpenVaultStop 23,978 B, CoreOrders
12,814 B, CoreValuation 11,316 B, VaultFactory 14,866 B (limit 24,576).

### Random-action campaign (2026-12-25) and fixes

A stateful fuzz campaign against one strict (Public) vault: `contracts/test/invariant/StrictRandomSim.sol` (simulator
pieces), `StrictRandomHandler.sol` (actions and checks), `StrictRandomInvariants.t.sol` (setup, the invariant, the
liveness drive, a seeded walk and two sanity tests), `StrictRandomRegressions.t.sol` (its findings as standalone tests,
named `test_fixed_*`). (Reviewed afterwards: see "Reviews in order" at the top.)

**What it does.** 32 listed perps and 4 listed spot pairs (so the active set can reach `MAX_ACTIVE` and a round needs
several calls), four depositors, the leader, its trading key and two outsiders. Actions in any order: deposits (with or
without the quoted `maxPrice`), withdrawals (part or all), `processWithdrawal` and `closeFor` on any id (someone
else's, a paid one, one that does not exist), orders of every kind (any listed or an unlisted market, either side, in
and out of the band, IOC / GTC / ALO, opening or reduce-only, fresh, reused or no client id) by the leader, the key and
outsiders, several perps opened at once, early and late cancels, spot buys and sells with USD moves, `prune` and
`reactivate` on any asset, oracle and mark moves (one market or all, small or large, mark off the oracle), block and
time jumps (to just before and after an hour, a day), USDC and token gifts to the HyperCore account, platform tunables
and builder changes, stops of every kind, `emergencyClose`, `distribute`. HyperCore misbehaves on and off: orders run
late (within and beyond `coreCreditBlocks`), one action kind is refused, cancels by client id are ignored. The simulator
keeps HyperCore's account value (whole unrealised PnL), reduce-only, IOC expiry, cancels, spot holds and transfer margin.

**What it checks after every call** (nothing reverts on a broken rule; every rule that breaks is recorded):
conservation of the NAV within a call (only deposits, what withdrawals are owed and held, settled costs and distribution
set-asides move it) and across blocks (only price moves on what the vault holds, gifts and its own fills); no dilution
(a deposit at no less than the mark price, a withdrawal no more than its shares at the mark, the price for those who stay
never falls); each withdrawal at its quoted price and charged no more than close fee + worst case on what its closes
send; a measured closing cost equal to what its round's orders really cost (slippage against the send block's mark or
oracle plus fees, from the simulator's own fill ledger), an unmeasured one exactly the fixed estimate, cost + refund =
hold; the USDC-gift rule below; `totalOwed`, `totalHeld`, `cumOwed`, `cumPaid` against the records and payment strictly in
request order; every perp position and listed token at or above dust active or reactivatable by anyone, at most
`MAX_ACTIVE` active; resting counts against client ids; every accepted opening order within the exposure cap as the
contract counts it (and how far over the cap what is really in flight goes); outsiders' calls never move shares,
outsiders never trade, client ids never reused; the chain-gas estimate (M9 method) of every deposit, withdrawal,
`processWithdrawal`, `closeFor`, stop, `emergencyClose` and `distribute` under 3M (over 2.5M counted). Afterwards
(`afterInvariant`) HyperCore heals and anyone drives every withdrawal to payment, then the leader stops the vault and
anyone closes and distributes with `emergencyClose` and `distribute` only, until every holder is paid and nothing is owed.

**What it cannot express.** Fills come from a book-less simulator: a perp IOC fills at the mark, a spot IOC at the spot
price set to the oracle, so slippage, partial fills of IOCs and fills better than the mark never happen (the gift rule's
residual and the "better fill keeps the estimate" path below are exercised only by gifts); fees are the simulator's
(perp 1.5 bps, not HyperCore's tiers); funding is never paid (only the hour boundary is); prices stay within 8% so the
vault is never liquidated; one main perp dex, no HIP-3 dex and no HyperCore vault (HLP); tokens of one shape (8 wei
decimals, lots of 0.01); `sellUntrackedSpot`, `recover`, `moveDexUsdc`, `withdrawFromCore`, `deployToCore` and a USDC
contract that refuses a payment (`claimHeld`) are not among the actions; Agent mode is not covered (it has its own
`VaultInvariants`); the order of actions within and between neighbouring blocks (W8) only as far as late orders model it;
gas is the M9 estimate, not HyperEVM.

| # | Finding | Fix | Tests |
|---|---|---|---|
| RA-1 | **USDC sent into a measurement window was booked as negative closing cost** (low; an outsider's action changed claims). The measured quantity (`cashValue`: realised USD of every perp dex + spot USDC + HyperCore vault equity, one sum) rose by the gift and the positions hash does not see USDC, so the window counted as clean: the leaver's refund grew by min(gift, real cost) and the stayers got the rest of the gift. Found at step 85 of a default-profile run (a 100-plus USD spot gift two blocks after a two-order round; measured 0 against 0.21 USD real). | The account's USD is measured **where the round's orders add it** (`CoreValuation.roundCost`): the realised USD of every perp dex with HyperCore vault equity for perp closes (`CloseCost.rawBase`, `perpSent`), spot USDC for token sales (`spotBase`, `sold`). A place none of its orders adds to is **not read**, so USDC sent there changes nothing. A place that grew by **more** than its orders add at their send blocks' prices is unexplained and the round keeps the fixed estimate, as any spoiled window. Why this option, below. | `StrictRandomRegressions.test_fixed_usdcSentInsideTheWindowIsNotBookedAsNegativeCost`, `test_fixed_usdcSentToThePerpAccountKeepsTheFixedEstimate`, control `test_measuredCost_noDonation_isTheRealCost`; campaign rule; `StrictRandomInvariants.test_sanity_usdcGiftInsideAMeasurementIsChecked` (fails under the old single sum) |
| RA-2 | **Token dust just under the order minimum blocked `distribute` after a stop** (liveness, griefable by anyone holding a listed token). `onlyDust` valued a token at its oracle (10 USD or more blocks), but a sale is sized in whole lots and skipped under the 10 USD order minimum, and `sellUntrackedSpot` sells a quarter: a balance worth 10 USD or more whose whole lots are worth less was never sold, and `distribute` reverted `PositionsOpen` while the oracle stayed in that band. Anyone could make it: send that amount of a listed token, then `reactivate` it. Found by the CI-profile campaign. | `onlyDust` uses the test the sale uses: `CoreValuation.sellable`, the value at the oracle of the balance's whole lots (what `CoreOrders._sellSpot` would order for all of it), below 10 USD is dust. "Nothing above dust is left to close" keeps its meaning: what stays can never be sold by an order (under one lot, plus whole lots under the minimum). | `test_fixed_subLotTokenDustDoesNotBlockTheDistribution`, control `test_sellableTokenStillHoldsTheDistributionUntilSold`; campaign rule (a `distribute` that reverts `PositionsOpen` with every perp flat and every tracked token's whole lots under the minimum is a violation; the driver no longer sends the extra lot) |
| RA-3 | `closeFor` on an id that does not exist panicked (0x11: `cumAssets - cumPaid` on an empty record) instead of `UnknownWithdrawal`, which `processWithdrawal` returns (informational). | `closeFor` reverts `UnknownWithdrawal` for `id >= nextWithdrawalId`. | `test_fixed_closeForUnknownIdRevertsUnknownWithdrawal` |
| RA-4 | (NatSpec corrected in review 3, R3-1: after a stop every open hold keeps the fixed estimate; the "measured if its last call went out after the stop's last step" case below never existed and a stop step between a round's calls was missed.) After a stop `distribute` settled only the measurement in progress; other withdrawals' holds (refunds and kept costs) stayed in `totalOwed` until someone called `processWithdrawal(id)` for each, paid or not (behaviour). | Each `distribute` call first settles up to `ON_THE_SIDE` (3) outstanding holds in request order (`_settleHolds`, from `_holdCursor`, looking at most 4 × `MAX_PER_CALL` ids per call; one that may still be landing waits, and those after it), then pays the queue, refunds included. The stop spoils every open window (its closes count in `closeSends`; no baseline is taken after it), so these keep the fixed estimate, or the measurement if their round's last call went out after the stop's last closing step and the window stayed clean. | `test_fixed_distributeSettlesEveryHoldAfterAStop` (fails without the change); campaign drive calls no `processWithdrawal` after the stop and requires `totalOwed` = 0 |
| RA-5 | Found by the CI-profile campaign after RA-4 (liveness): a round whose cost was kept unmeasured before all its calls were out held the measurement slot (`measuring`) until its last chunk was sent. After a stop only `processWithdrawal`/`closeFor` sent it; `distribute` asked HyperCore for no USDC while the slot was held (`_requestFunds` returns), so what sat on HyperCore never reached the holders. | After a stop the slot frees once the measuring withdrawal's cost is settled (`_settleOpen`, which `distribute` and `processWithdrawal` run): the stop closes the round's rest. | `test_fixed_distributeFreesTheSlotOfARoundKeptUnmeasuredBeforeItWasOut` (fails without the change) |

**Why RA-1 is fixed this way.** On HyperCore a close's USDC and USDC someone sends land in the same balance, and no
precompile shows fills (only positions, balances, account summaries, prices and the top of the book), so one number
cannot tell a gift from a better fill. The three options:

- *A hash or exact expectation over USDC.* Where the round's orders add USDC, the amount depends on the fill price, which
  the vault cannot know, so it cannot be hashed. Where they add none, an exact expectation is "unchanged". Not reading
  that place at all gives the same protection and adds no way to spoil a window (a gift there changes nothing, rather
  than forcing the estimate).
- *A lower bound from the fill evidence.* The evidence is that every IOC filled in full within its band: that bounds the
  cost from above (the hold), not from below. A sell can fill above the mark when bids sit above it, and the fee rate
  is not fixed (HyperCore's tiers; the simulator's 1.5 bps against the platform's 5): any floor above zero overcharges
  some real round, and a floor of zero is what the code already had.
- *Spoil on unexplained USDC* (chosen, per place). A place the round adds to may grow by at most what its orders add at
  the mark (perps) or oracle (tokens); more is unexplained and keeps the fixed estimate.

Nobody can game it, the leaver included: a gift to a place the round does not add to does nothing; a gift to a place
it adds to changes the outcome to the estimate only if it exceeds what the orders there really cost, and then the leaver
has paid the gift plus the estimate, more than the real cost; a smaller gift lowers her cost by exactly its amount, so she
gets back what she sent and nobody else gains or loses. A third party's gift to an untouched place now goes wholly to the
holders (the regression case: a perp-only round and a spot gift measure exactly).

Residuals, added to the list above:

| # | Risk | Bound | Status |
|---|---|---|---|
| RA-R1 | USDC someone sends to a place the round's orders add to (spot USDC for a round that sells tokens, a perp dex for one that closes perps), less than what those orders cost there, cannot be told from a better fill and lowers the leaver's measured cost by its amount. | At most the real cost of the orders there (at most the hold); the sender loses the whole gift; the stayers receive the gift less that amount. A larger gift spoils the window (fixed estimate). | accepted (inherent: no fill data on HyperEVM) |
| RA-R2 | A round whose fills beat the mark (perps) or oracle (tokens) by more than their fees in one place now keeps the fixed estimate instead of charging nothing. | Real books rarely give a taker more than the mark plus the fee; the leaver then pays at most half the worst case, as in any spoiled window (R2-1). | accepted |
| RA-R3 | After a stop holds settle three per `distribute` call; the distribution's first round can start before all of them are settled (holds stay in `totalOwed`, so `idleAssets` excludes them) and later rounds share what they keep. | Delay only. | accepted |

**Campaign results** (after the fixes, no rule tolerated): default profile (32 runs × 40 calls) and CI profile (128 ×
60) pass, as do the seeded 150-action walk and the sanity tests; deep profile for `invariant_strictRandom` with a
10-minute limit, two runs. The first reached 101 runs × 200 calls (20,200 calls, 440 s), then the liveness drive ran
out of the test's gas (~1.07B) in its pay rounds, before the stop: each drive call it gas-estimates runs twice more, and
with 30 active assets every fourth was too many. The drive now estimates every sixteenth (the campaign still estimates
every call); the replay passes. The second reached 62 runs (12,206 calls) and found RA-6 (fixed, below). One unrelated finding of this session: the Agent-mode `VaultInvariants` liveness drive gave
each retry round 2 blocks, while a retry waits `coreCreditBlocks` after the vault's last close (R2-M1); a 4-call
sequence (deposit, open long, withdrawal, the leader's withdrawal) left 5,922 USDC unpaid after its 8 rounds. Its drive
now waits `coreCreditBlocks` + 1 blocks per round (test change only).

Gas (M9 scenario): worst call 2.28M (the withdrawal sending its whole round of 8 markets in the call, was 2.26M: one more
storage slot per measured round for `spotBase`, `sold`, `perpSent`), deposit 2.29M unchanged, chunks 1.05-1.43M,
settlements 1.07-1.64M, stop steps 0.70-1.12M. `distribute` (campaign estimate): at most 0.33M seen in the sanity and
seeded runs; settling 3 holds adds about 0.4M at most (three refund records) plus one storage read per id looked at.

**RA-6 (fixed 2026-12-26; found by the deep run, predates the fixes above).** A `closeFor` chunk of a round still going
out (here on a paid withdrawal, no measurement running) with 27 active perps and 3 tokens was estimated at 3.07M chain
gas, over the 3M small block: 8 closes (0.24M), about 1.6M of precompile reads (each walked perp reads position, asset
info, mark and oracle, and the walk went on past the eighth order through every market with nothing to send) and 1.2M
of EVM gas, mostly one new `_closedInRound` storage write per market walked. The M9 scenario (22 perps + 8 tokens,
1.92M) did not reach it.

Fix (`CoreOrders.closeRound`, `closeDue`, `OpenVaultQueue`, `OpenVaultStop.prune`):

- A call stops at its `CLOSES_PER_CALL`-th order and also after looking at `CoreOrders.MARKETS_PER_CALL` = 16 markets
  (orders or not), so its reads are bounded whatever the active set holds. The stop's steps (`closeDue`) follow the
  same two limits (their marks per market stay: a step needs them per minute).
- No storage write per market: a strict round keeps one cursor, `_walk` (withdrawal id + 1, perps walked, tokens
  walked; one slot appended to `OpenVaultBase`), written once per call and cleared when the round is out. Agent mode
  keeps `_closedInRound` (its markets come from the caller).
- Rounds stay correct: the cursor walks `_active`, then `_trackedSpots`, by position. Only one strict round is partly
  sent at a time: `closeFor` and `processWithdrawal` go on with it whatever id they name (as they already did for the
  measuring round), and a withdrawal's own call sends nothing while another round is partly sent; `prune` reverts
  `CannotPrune` until the round is out (anyone can send its rest), so the lists only grow meanwhile (new perps and
  tokens are appended and walked in the same round, as with the marks) and every active asset is walked exactly once.
  A round's calls still add to one hold, so its cost is measured over all of them.
- Behaviour change: a market with nothing to send still costs no order but costs a look, and the 8th order ends the
  call, so a round can take one call more (a flat 9th market: two calls, still measured as one;
  `ReviewWorstCase.test_fixed_leaderFlipsToNineActive_holdComesBack` updated). `closedInRound(id, asset)` keeps its
  signature; for a strict vault the first value now comes from the cursor (the current round for an active market its
  calls have walked or once the round is out, otherwise the round before).

Tests: `M9.test_fixed_variant27PerpsAnd3TokensFits`, `test_fixed_variant30PerpsFits` (deposit, chunked withdrawal and
chunked stop), `test_fixed_slicesUnderTheMinimumCostLooksNotCalls` (27 + 3 with every other perp so small that half of
Alice's shares close a slice under the minimum: each such market is read in full and sends nothing, the RA-6 shape;
15 looks and 8 orders, then 14 and 8, then 1), `test_fixed_flatActivesDoNotPushTheRoundOut_measured` (now three calls:
8 orders, 16 looks, the last 6 tokens), `ActiveMarkets.test_round_partlySentRoundGoesFirstAndPruneWaits`. No
counterexample file is left under `contracts/cache/invariant/` (the campaign runs of this fix persisted into
`contracts/cache/qa-invariant*`). Campaign after the fix: default and CI profile (128 runs × 60 calls) pass. A
deep-profile run (10-minute limit) reported one failure of `invariant_strictRandom` ("EvmError: Revert", no rule
named) and then shrank it for hours until it was stopped; no sequence was printed or persisted. **Open:** reproduce
with a bounded deep run (fixed runs/depth, a small `shrink_run_limit`) and look at the sequence.

Gas after RA-6 (M9 estimate, every call within 2.5M):

| Scenario | Deposit | Withdrawal | Round chunks | Settles | Stop steps |
|---|---|---|---|---|---|
| 22 perps + 8 tokens | 2.29M | 2.20M | 0.88-1.16M (4 calls) | 1.19M | 0.70-1.05M |
| 25 + 5 | 2.23M | 2.13M | 0.86-1.16M (4) | 1.07M | 0.71-1.07M |
| 27 + 3 (RA-6) | 2.18M | 2.10M | 0.88-1.16M (4) | 1.07M | 0.73-1.07M |
| 30 + 0 | 2.12M | 2.05M | 0.89-1.16M (4) | 1.08M | 0.76-1.07M |
| 27 + 3, half the perps under the minimum | — | 2.13M | 1.57M, 1.50M, 0.26M | 1.43M | 0.73-1.07M |
| 8 of 22 perps holding + 8 tokens | — | 2.00M | 1.16M, 0.59M, 0.67M | 1.64M | — |
| one-call round (6 perps + 2 tokens) | — | 2.11M | in the withdrawal | 1.43M | — |

Interface changes (web ABIs to sync, `npm run contracts:sync`): `closeCost(uint256)` returns `CloseCost` with three new
trailing fields `spotBase` (uint128), `sold` (uint120), `perpSent` (bool), and `rawBase` now holds only the perp dexes'
realised USD with HyperCore vault equity (spot USDC moved to `spotBase`); `closeFor` reverts `UnknownWithdrawal` for an
unknown id; `distribute` also settles up to 3 holds per call and, after a stop, frees the measurement slot once its cost
is settled. No event or error added. Libraries (relinked at deploy): `CoreValuation.cashValue` removed, new
`recordBase(hold, dexes, vaults)` and `roundCost(hold, dexes, vaults)` (external), `cashParts` and `sellable` (internal);
`onlyDust` measures tokens by `sellable`; `CoreOrders.closeRound` takes the hold and `closeSends` after the call and adds
the call's orders to the hold itself (moved out of `OpenVaultQueue` for size); `CloseResult` gains `sold` and
`perpSent`. Storage: `_holdCursor` appended to `OpenVaultBase`.

Sizes: OpenVault 23,829 B, OpenVaultQueue 24,347 B (229 B left), OpenVaultOps 23,532 B, OpenVaultStop 23,978 B,
CoreOrders 13,560 B, CoreValuation 11,915 B, VaultFactory 14,866 B (limit 24,576).

### RA-6 fix and code-quality pass (2026-12-26)

RA-6 is described above. A strict read of `contracts/src` against `contracts/AGENTS.md` and `contracts/docs/CODESTYLE.md`
(the branch's diff from `master`) followed; storage layouts of OpenVault and the three modules were compared with
`forge inspect <C> storageLayout` before and after: unchanged but for `_walk` appended at slot 77, and the four
identical but for the contract name.

Fixed: the unused error `AlreadyPaid` removed; CoreValuation's own copies of `SpotTracked`, `SpotUntracked`,
`PerpDexRemoved`, `CoreVaultUntracked` removed (it emits IOpenVault's, same topics) and its unused
`MIN_ORDER_NOTIONAL`; the dead `send` flag of `CoreOrders._closePerp` / `_sellSpot` (only the old walk peeked);
literal asset offsets in the libraries named (`SPOT_ASSET_OFFSET`, `HIP3_ASSET_OFFSET`), the HIP-3 dex id
(`HIP3_DEX_ASSETS`, `_dexOf`), the spot range check (`_isSpotAsset`, was five copies), the account mode
(`ABSTRACTION_STANDARD`); shared helpers for repeated code (`_spotFree` for `_coreFree` and `_requestFunds`,
`_closable` through `_coreValue`, `CoreOrders._exitVaults`); unused imports (`forge lint --only-lint unused-import`
clean for `src`); `claimHeld` emits the new `HeldClaimed(owner, to, amount)` and `withdrawFromCore` emits
`CoreFundsRequested` (no event before); NatSpec brought in line with the code (module placement in OpenVault,
OpenVaultBase and IOpenVault titles, `CloseCostSettled` priced at the send blocks or the fixed estimate,
`ON_THE_SIDE` / `MAX_PER_CALL`, `emergencyClosedAt`, `CLOSES_PER_CALL` counting orders, the deposit-block wait of
`withdraw`, a double `@notice` on `FactoryLimits`, over-long lines); `_closeFor`'s flag `strict` renamed `reverts` (it
read as the trading mode).

Left, with reasons: `MAX_HOLD_BPS` now caps what an unmeasured round keeps, not the hold, but the site reads it by name
(`web/lib/vaults/math.ts`); `sellOffList` reverts `SpotMismatch` for a tracked token whose oracle works before a day
after the stop (a misleading error; changing it changes what callers see); CoreRecovery keeps its own `Recovered`
event and errors outside IOpenVault and a literal 30,000 for the precompile gas (not in this branch's diff; moving them
changes the vault ABI); `_gainFee` (distribution) repeats `_performanceFeeShares` at another scale (unifying changes
rounding); `ON_THE_SIDE` is internal while `MAX_PER_CALL` is public (a getter would cost the near-full modules);
constants repeated across libraries (USDC token, 10 USD minimum, offsets) for want of a shared constants file; no event
for `moveUsdc`, `emergencyCancel` or a measurement taking the slot (`measuring()` shows it); error names reused for
neighbouring meanings (`CannotPrune` for untracks, `NothingToClose` from `reactivate`, `TooMany` vs `TooManyOpen`);
VaultFactory's default tunables are literals. Outside the edited folders: `ARCHITECTURE.md` (CLOSES_PER_CALL "per
call", `ON_THE_SIDE`, `perpOut`) and the generated `gitbook/reference` need a refresh.

Interface changes (web ABIs to sync, `npm run contracts:sync`): event `HeldClaimed` added, error `AlreadyPaid` removed;
`withdrawFromCore` emits `CoreFundsRequested`; `prune` reverts `CannotPrune` while a closing round is partly sent;
`closeFor` / `processWithdrawal` go on with the partly sent round whatever id they name; `closedInRound` same signature,
strict values from the cursor (the site reads only its second value). Libraries (relinked at deploy):
`CoreOrders.closeRound(perps, spots, walk, id, c, hold, sends)` (was `sent` mapping and `round`), new view
`CoreOrders.walked`; CoreValuation's ABI loses its event copies. Type `RoundWalk` added; storage `_walk` appended.

Sizes: OpenVault 24,119 B, OpenVaultQueue 24,218 B, OpenVaultOps 23,559 B, OpenVaultStop 23,929 B, CoreOrders
14,179 B, CoreValuation 11,915 B, VaultFactory 14,866 B (limit 24,576).

### Third review (2026-12-26) and fixes

Findings of the third review of `feat/no-market-caps` (PoCs in `contracts/test/review3/`, now regressions named
`test_fixed_*`, controls kept). (Reviewed afterwards: see "Reviews in order" at the top.)

| # | Finding | Fix | Status | Tests (`test/review3/`) |
|---|---|---|---|---|
| R3-1 (Medium) | **A stop step inside a measured multi-call round was charged to the leaver.** `_settleCost` compared `closeSends` with the value the round wrote at its *last* sending call (`closeRound` overwrote `hold.closeSends`), so a stop step (drawdown or overdue stop, `emergencyClose`) between two of its calls was not seen; the stop's buy-backs on markets the round walked afterwards moved the measured realised USD, and the leaver paid up to the whole hold (in the PoC 1,050 USD, ~11% of the withdrawal, for closes that cost ~2 USD). Reachable through the site's own flow (another leaver's `processWithdrawal` redirected to the round). | The round records `closeSends` **at its baseline** (`_baseline`) and `CoreOrders.closeRound` adds one per sending call of the round (the vault counts each such call once in `_sendCloses`), so any other close or stop step in the window, before, between or after the round's calls, leaves `closeSends` ahead and the round keeps the fixed estimate. No baseline is taken after a stop and the stop's first step goes out with the stop itself, so **after a stop no hold is measured**: each keeps the fixed estimate (a round that sent nothing keeps nothing). `_settleHolds`/RA-4 NatSpec corrected (the "measured if its last call went out after the stop's last step" case did not exist). | fixed | `R3_StopInsideMeasuredRound.test_fixed_R3_1_drawdownStopInsideTheRound_fixedEstimate`, `test_fixed_R3_1_leveragedBook_fixedEstimateCapped`, `test_fixed_R3_1_honestFlow_anotherLeaversProcessWithdrawalCompletesTheRound`; controls `test_R3_1_control_leaderStopKeepsTheFixedEstimate`, `test_R3_1_control_noStop_roundOverThreeCallsStillMeasured` (16 looks, 8 closes, 6 closes: measured) |
| R3-2 (Medium) | **Anyone could make an unseen deposit look landed.** A deposit counted as in flight only while the HyperCore value stayed below its value at the send plus half the deposit: a USDC or token gift, anyone's `reactivate` of a listed token held off the list, `recover` kind 1, or the leader's `trackSpot` / `addPerpDex` / `trackCoreVault` lifted it, the `NotReady` guard fell and deposits went through at a NAV short by the deposit (PoC: 6,100 USDC taken with a 6,000 USD token; profit after a 5,000 USDC gift with a 500,000 USDC deposit). | `_inFlight`: a deposit counts as landed only once **both** the HyperCore value and the **main perp dex's account value** (where the CoreDepositWallet credits it, knowledge X2; snapshotted at the send in the new `_pendingPerpBase`, read through `CoreValuation.mainPerpValue`) have risen by **all** of it; until then it stays counted and deposits and withdrawals wait (`NotReady`), at most until `pendingToCoreUntil` as before. `reactivate`, `recover`, `trackSpot`, `addPerpDex` and `trackCoreVault` revert `NotReady` while a deposit is unseen (`_whenListsFixed`, also in its send block). Found by the bounded deep campaign after the fix: the reading is a view and a landing becomes final only when a call settles it (`_settleInFlight`); with the whole-amount rule a deposit that landed exactly read as unseen again once a `prune` took 5 USD of dust off the NAV, which then counted the 10,000 twice. `prune`, a sized order (`_checkOrder`) and a drawdown sighting now settle a landed deposit before they read or change the NAV; deposits and withdrawals already did (and revert while it reads unseen). Views (`netAssets`, `sharePrice`) can still flap between a landing and the next settling call (residual R3-R5). Why both: the account value (not `rawUsd`, which moves by the whole notional of every perp fill, so any close or short would fake or hide a landing) moves only by PnL, fees, funding and transfers; a move within the account (spot→perp, HIP-3 dex→main, a HyperCore vault exit) lifts only the perp dex, a gift to spot or a token only the HyperCore value; lifting both by the deposit takes USDC sent to the main perp dex worth the whole deposit, and then the gift stands in for the unseen deposit: the sender's gain (their share f < 1 of the deposit) is below the gift. | fixed | `R3_InFlightMisread.test_fixed_R3_2_reactivateWaitsWhileADepositIsUnseen`, `test_fixed_R3_2_usdcGiftDoesNotLiftTheGuard` (half and whole deposit to spot), `test_fixed_R3_2_moveWithinTheAccountDoesNotLiftTheGuard`, `test_fixed_R3_2_giftOfTheWholeDepositCostsMoreThanItReturns`, `test_fixed_R3_2_listChangesWaitWhileADepositIsUnseen`, `test_fixed_R3_2_lossInTheWindowDelaysTheReadingUntilTheWindowEnds` (R5), `test_fixed_R3_2_pruneAfterTheCreditLandedDoesNotCountItAgain` |
| L-1 (Low) | During a measurement the leader's strict `trackSpot` / `addPerpDex` and anyone's prune of a HIP-3 dex changed the lists the measured USD and positions are read from (shifting the measured amount by a dex's USD, or forcing the estimate). The "why sound" note above claimed only that tokens wait. | `trackSpot`, `addPerpDex`, `trackCoreVault` and `recover` revert `NotReady` while a measurement runs (`_whenListsFixed`); `prune` leaves a HIP-3 dex on the list while one runs (`CannotPrune` if nothing else was pruned). Note above corrected. | fixed | `R3_Fixes.test_fixed_L1_listChangesWaitForTheMeasurement` |
| I-1 | `processWithdrawal` on an id whose own round was done, redirected to another withdrawal's partly sent or measured round, paid up to MAX_PER_CALL (10) and then sent a chunk. | It pays at most ON_THE_SIDE (3) whenever a round is partly sent or a measurement holds the slot (`rounds` also true for `_walk.id != 0 \|\| _measuring != 0`). Found while fixing: `_closeFor` computed `cumAssets - cumPaid` before checking `paid` and panicked (0x11) for a paid withdrawal it was redirected from or called on; it now reads a paid withdrawal as owing nothing. | fixed | `R3_DistributeGas.test_fixed_I1_redirectedProcessWithdrawalPaysThreeAndFits` (3 payments + an 8-close chunk: 1.16M) |
| I-2 | `distribute` worst case (holds, payments, first-round walks, HIP-3 sweeps) was not measured together. | Measured, no bound needed: after R3-1 no settlement in `distribute` walks the positions. The first `distribute(1)` in the M9 vault settling 3 holds, paying 10 queued withdrawals, walking every dex and token (`onlyDust`), asking HyperCore for USDC and sweeping all 7 HIP-3 dexes: 2.38M (41 reads, 9 CoreWriter actions, 11 transfers); without sweeps 2.16M. `maxHolders` is the caller's bound on the holder loop (~50-70k per holder paid). | done | `R3_DistributeGas.test_fixed_I2_distributeWithHip3SweepsFits`, `test_R3_firstDistributeWithHoldsAndQueue_gas` (now asserts ≤ 2.5M) |
| I-3 | `distribute` before the first round reverted `PositionsOpen` while positions were open, rolling back the holds it had settled and the withdrawals it had paid. | A call that settled a hold or paid anything (`totalHeld` or `cumPaid` changed) returns 0 instead of reverting; one that did nothing still reverts `PositionsOpen`. | fixed | `R3_Fixes.test_fixed_I3_distributeKeepsItsSettlementsWhilePositionsAreOpen` |
| I-5 | Prune NatSpec said "less than 10 USD", the code took up to and including 10 USD (tokens and HIP-3 dexes). | Code made strict: `CoreValuation.untrackSpot` refuses a balance worth 10 USD or more, `removeDex` an account value of 10 USD or more (Agent mode's `maxLeft` 0 unchanged: removable at zero or below). Complements `reactivate` (at least 10 USD). | fixed | `R3_Fixes.test_fixed_I5_pruneStrictlyBelowTenUsd` |
| I-6 | Anyone could `reactivate` donated listed tokens past MAX_ACTIVE without bound: 10 USD of each of N listed tokens pushes every deposit's and withdrawal's walk past the gas budget (listed markets are uncapped). | Decision: with the active set at MAX_ACTIVE, a token comes back only if worth at least 1% of the NAV (`REACTIVATE_PAST_MAX_BPS` = 100, `TooManyOpen` otherwise); perps are unchanged (a position needs the vault's own orders, nobody can donate one). Pushing walks ~20 assets past the budget now costs gifts of about 20% of the NAV, all to the holders. Why not "only after a stop": a large late fill of a pruned token (up to `maxOrderNotionalBps` of the NAV) would stay out of the NAV while the set is full, mispricing every deposit; with the 1% rule what can stay out is under 1% of the NAV per token, until a `prune` frees room or a stop (then `sellUntrackedSpot`). | fixed (decision) | `review2/R2_Fixes.test_fixed_reactivateSpot_pastMaxActive` (50 USD refused, 1% accepted) |
| R3-F (found while fixing, predates review 3) | **A fill of something else before the round walked it was measured as the leaver's cost.** Each call of a measured round hashed what the markets it walked held *at the walk*, so an order resting from before the baseline (here the leader's spot buy) that filled after the baseline on a market the round had not walked yet was absorbed into the expected positions, while its USD moved the measured perp or spot USD: the leaver paid for the leader's fill (deep run: 7.43 USD charged, the whole hold, for 0.09 USD of real cost). | The baseline records the hash of every active position and tracked balance (`CoreOrders.positionsHash`, in `_baseline`) and each walk that sends an order swaps the market's hash at the walk for what its order leaves (`closeRound` gets the position or balance before the order from `_closePerp` / `_sellSpot`), so anything that changed a market between the baseline and its walk leaves the sum apart at the settlement and the window keeps the fixed estimate. A market with nothing to send no longer adds to the hash (its term cancels). Costs one walk of the positions in the call that takes the baseline. | fixed | `R3_StopInsideMeasuredRound.test_fixed_restingFillBeforeTheWalk_keepsTheFixedEstimate`; control `test_R3_1_control_noStop_roundOverThreeCallsStillMeasured` |
| Campaign | Harness: the liveness drive gave up after 30 pay rounds (the deep-run counterexample needed 31); the MAX_ACTIVE flag was set only from a reactivation try, which the check skips during a measurement; the distribution was called done while USDC asked from HyperCore was on its way. | `settleAll` pays until nothing is owed (at most `PAY_ROUNDS` = 120) and runs up to 60 distribution rounds; `_checkCoverage` sets the flag whenever the active set plus the hidden assets exceed MAX_ACTIVE (a per-asset rule was not enough: the first bounded deep run after the fixes reported "more than MAX_ACTIVE active" in the liveness drive, step 210, where several hidden assets can come back at once; its replay passes with this rule) and `_hidden` accepts a `NotReady` only while a measurement runs or a deposit is in flight, and `TooManyOpen` only for a token under 1% of the NAV past MAX_ACTIVE (I-6, counted in `tokensWaitingForRoom`); "done" also needs the last funds request two blocks old; and `settleHeal` now waits out the longest lateness `chaos` gives an order (40 s, beyond the `coreCreditBlocks` the contracts assume, W5) before the drive (a bounded deep run after the fixes found a leader's order sent 40 s late landing inside a drive round's measurement, which closed and measured it as the leaver's cost: 1.24 USD against 0.01 real; outside the contracts' assumption, the replay passes with the longer heal); at the heal the leader also resends the cancels HyperCore ignored while it misbehaved (the simulator drops the vault's resting orders), as an honest leader does after a silent failure (W6): another deep run's drive was "stuck" 834 USDC short with 1,009 USDC of spot USDC on hold for a resting spot buy whose cancel had been ignored, which before a stop only the leader can cancel (anyone's way out is the overdue stop after WITHDRAWAL_GRACE, then `emergencyCancel`; not a contract fault). The same late orders inside the campaign itself: a measured cost is not checked against the round's own orders when `chaos` delayed orders beyond `coreCreditBlocks` within MAX_CHAOS_DELAY before the round (counted in `measuredAfterLateOrders`): an order sent before the baseline that runs inside the window is measured with the round, which the contracts exclude only by assuming W5 (`lastOrderBlock` + `coreCreditBlocks` before the baseline; open risk R21 for a window shorter than HyperCore's real delay). `R3_CampaignDiag` (the reviewer's variant with rules tolerated) was removed once it tolerated nothing: it duplicated the main campaign. | fixed | `R3_CampaignRepro.test_fixed_campaignCounterexample_paidByTheLongerDrive` (31 rounds) |

Kept as regressions: `R3_WalkSlot` (`_walk` in slot 77 for every module), `R3_DistributeGas`.

**Campaign results** (no rule tolerated; failures persisted under `contracts/cache/fix3/`): default profile (32 runs ×
40 calls) and CI profile (128 × 60) pass. Bounded deep runs of `invariant_strictRandom` (deep profile, depth 200,
`FOUNDRY_INVARIANT_TIMEOUT` 420-540 s, shrink limit 10-50) found, in order: the MAX_ACTIVE flag rule (harness), the
in-flight double count after a `prune` (contract, fixed above under R3-2), a leader order 40 s late landing in a drive
window (harness), a drive "stuck" on a resting buy's spot hold (harness), late orders inside a campaign window
(harness rule), and R3-F (contract, fixed). Each replay passes after its fix (checked by replaying the persisted
sequence, and for the `prune` case also failing again with the fix taken out). The last run, with every fix: 1,533
runs × 200 calls (306,600 calls) in 7 min 9 s, no failure; no call over 2.5M.

**Soundness of the R3-1 count.** `closeSends` is raised by exactly two code paths: `_sendCloses` (once per call that sent
an order: a withdrawal's chunk or round) and `_closeStep` (every stop step, the first inside `triggerEmergency`). A
measured round writes the counter's value at its baseline and adds one in `closeRound` for each of its calls that sent,
in the same call that `_sendCloses` raises the counter. So at settlement the two are equal exactly when no other
withdrawal's call and no stop step sent anything between the baseline and the settlement. Other withdrawals' closes are
already held back while the measurement runs; what this adds is the stop. `sellUntrackedSpot` (after a stop only) does
not count, but every window open at a stop is already spoiled by the stop's first step.

**Residuals** (added to the lists above):

| # | Risk | Bound | Status |
|---|---|---|---|
| R3-R1 | A gain of the whole pending deposit within its in-flight window, on the main perp dex and on the account (or USDC worth the whole deposit sent to the main perp dex), still reads a late credit as landed (R5). | At most the pending amount, for at most max(`coreCreditBlocks`, 10) blocks; a gift costs the sender more than it returns. | accepted |
| R3-R2 | A loss, fee or funding in the window keeps a landed deposit counted until `pendingToCoreUntil`: deposits, withdrawals, `reactivate`, `recover` and the leader's list changes wait meanwhile (was: tolerated up to half the deposit). | Delay only, at most max(`coreCreditBlocks`, 10) blocks (~10 s) after a deposit. | accepted (cost on users) |
| R3-R3 | `recover` and the leader's list changes also wait while a measurement runs. | Delay only (a measurement lasts a few blocks, at most 4 × `coreCreditBlocks` to start). | accepted |
| R3-R5 | Between a deposit's landing and the next call that settles it, a loss (or any drop of the account value) makes the views `netAssets` / `sharePrice` / `quotePrices` count the deposit again; the same was possible before for a loss of half the deposit. | Shares are never priced on it: deposits and withdrawals settle it first or revert `NotReady`; `prune`, `reactivate`, the list changes and a drawdown sighting settle it or wait. An order sent while the deposit reads unseen is sized against that NAV, so the order-size and exposure caps can be passed by at most the deposit × `maxOrderNotionalBps` / `maxExposureBps`, for at most `pendingToCoreUntil` (about 10 blocks); no money moves because of it. Refusing orders in that window would also stop orders right after every honest deposit. Eighth pass (R8-2): an order is now sized without USDC that reads unseen from an earlier block, so the caps and the fee's price never count a deposit twice; the views still flap. | accepted (order sizing fixed, R8-2) |
| R3-R4 | Past MAX_ACTIVE a listed token worth less than 1% of the NAV stays out of the NAV until a `prune` frees room or a stop. | Under 1% of the NAV per such token; holders lose nothing (the token stays on the account), a deposit meanwhile buys at a price that leaves it out. | accepted |

Gas (M9 estimate, every call within 2.5M): deposit 2.31M (was 2.29M: one more precompile read and one storage write for
`_pendingPerpBase`), withdrawal 2.20M, one-call round 2.25M (was 2.11M: the baseline now hashes every position,
R3-F), the round call that takes the baseline up to 2.13M (27 + 3 with half the perps under the minimum), other chunks
0.59-1.16M, settlements 0.97-1.28M, stop steps 0.70-1.05M; `distribute` worst built 2.38M; redirected
`processWithdrawal` with a chunk 1.16M.

Interface changes (web ABIs to sync, `npm run contracts:sync`): no external function, event or error added or removed on
the vault. Behaviour: `reactivate` also reverts `NotReady` while a deposit is unseen and `TooManyOpen(30)` for a token
under 1% of the NAV past MAX_ACTIVE; `trackSpot`, `addPerpDex`, `trackCoreVault`, `recover` revert `NotReady` while a
deposit is unseen or a measurement runs; `prune` keeps a HIP-3 dex while a measurement runs and takes tokens and dexes
strictly under 10 USD; `distribute` returns 0 instead of reverting `PositionsOpen` when it settled or paid something;
`processWithdrawal` pays at most 3 while a round is partly sent or measured; `closeCost(id).closeSends` now holds
`closeSends` at the baseline plus the round's sending calls. Libraries (relinked at deploy):
`CoreOrders.closeRound(..., CloseCost hold, bool measured)` (was `uint64 sends`; `CloseResult.positions` is now a
net swap of hashes, `closeCost(id).positions` starts from the baseline's hash), new `CoreValuation.mainPerpValue()`.
Storage: `_pendingPerpBase` (int256) appended at slot 78; `forge inspect <C> storageLayout` of OpenVault, OpenVaultQueue,
OpenVaultOps and OpenVaultStop identical but for the contract name.

Sizes: OpenVault 24,279 B, OpenVaultQueue 24,495 B (81 B left), OpenVaultOps 23,830 B, OpenVaultStop 24,262 B,
CoreOrders 14,417 B, CoreValuation 11,972 B, VaultFactory 14,866 B (limit 24,576).

Old tests changed (each says so): `review2/R2_Fixes.test_fixed_reactivateSpot_pastMaxActive` (I-6),
`review/ReviewActiveSet.test_reactivate_refusedUnlistedSpotFlatOrActive` (waits out the in-flight window, R3-2).

### Fourth pass (2026-12-29): the CI campaign's stuck withdrawal

Found by the CI-profile random campaign on the referral-codes branch (seed 0x19fb1edc…dd83, shrunk to seven actions;
replay `contracts/test/review4/R4_CampaignRepro.t.sol`); reproduces on `main` and on the code the two mainnet factories
deployed (0x0f22…, 2026-12-24; 0xAdE7…, 2026-12-26: same withdrawal price and sale paths), whose vaults are immutable.

| # | Finding | Fix | Status | Tests |
|---|---|---|---|---|
| R4-1 (Low, liveness) | **A withdrawal was priced on token value no sale can take.** The withdrawal price counted every tracked token at its oracle, but a closing round sells a token in whole lots and sends no order under HyperCore's 10 USD minimum (`CoreOrders._sellSpot`), so a tracked balance whose whole lots are worth less (the campaign: 0.2 of a 25 USD token, 5 USD, sent by an outsider and counted from the trading key's first buy on that market; in practice also a bought token that fell under 10 USD, or the sub-lot rest of a sale) was paid to no leaver. Earlier leavers were paid out of free USDC and retry rounds that closed the shortfall from the positions; the last one, with nothing else left, stayed short by that value for good: `_closeFor` sized retry round after retry round from a `_closable` that counted the dust and `_sendCloses` sent nothing (round number up, `tried` set, no order), and only the overdue stop a day later (`triggerEmergency`, anyone) paid what there was, the rest owed forever (`distribute` cannot sell it either). Bounded under 10 USD per tracked token; anyone holding a listed token could set it up for the last leaver, usually the leader. | A withdrawal is priced without what no sale can take: `CoreValuation.unsellable` (a balance whose whole lots are under the minimum in full, the sub-lot rest of the others, from the balance read `valueAndClosable` already makes) comes off the NAV with the mark skew in `OpenVaultQueue._exitQuote`; `quotePrices` shows the same through `CoreValuation.quoteSkew`. The dust stays with the holders who remain (a deposit still pays for it, the conservative side); the last leaver is paid in full at once. | fixed | `StrictRandomRegressions.test_fixed_unsellableTokenIsNotPricedToTheLeaver` (fails without the change: the withdrawal quote counts the gift, and the leader's withdrawal would stay unpaid), control `test_sellableTokenIsPricedToTheLeaverButForItsSubLotRest`; `review4/R4_CampaignRepro.test_fixed_campaignCounterexample_unsellableTokenDoesNotStrandTheLastLeaver` (120 pay rounds and two liveness rules broken before, one round now) |

Noted, not changed then (fixed in the fifth pass, R5-3): a retry round (`round > 1`) grows a perp slice under the
minimum to it (`_slice`, `atLeastMinimum`) but a token slice not (`_sellSpot` skips it), so a shortfall under 10 USD
against a sellable token balance (a first round's IOC sale that did not fill) waits for the leader's own sale or the
overdue stop. Not seen in a campaign (the healed simulator fills every IOC); the same class, bounded the same way.

Interface changes: none on the vault (`quotePrices` keeps its signature; its withdrawal price now leaves the unsellable
value out). Libraries (relinked at deploy): `CoreValuation.valueAndClosable` returns a fourth value (`stuck`), new
`CoreValuation.quoteSkew(perps, spots)`. No storage change. Sizes: OpenVault 24,287 B (289 B left; one library call in
`quotePrices` instead of one that decoded an unused array), OpenVaultQueue 23,954 B, CoreValuation 12,558 B.


### Fifth pass (2026-12-29): the trading fee's USDC send

Independent review of PR #61 (the leader-paid trading fee on public vaults). Three findings with one root cause: the
fee left the vault's HyperCore account as USDC in the order's call while the leader's shares for it were burnt at once,
and the NAV could shield the send only for its own block (`_tradeFeeOut`). The review's PoCs are kept as regression
tests in `contracts/test/review5/`, their assertions turned round: each scenario now costs the other holders 0.

| # | Finding | Fix | Status | Tests |
|---|---|---|---|---|
| R5-1 (Medium) | **A late fee send inflated every share for a block.** HyperCore runs a CoreWriter send after the block (W5: "up to a few seconds"); the NAV took the fee off itself in the order's block only, so from the next block until the send showed it counted the fee again while the shares were already burnt. A reduce-only market order is charged on the order cap whatever its size and one that cannot fill still pays, so the leader could churn such orders in block N and withdraw (or have an accomplice deposit or withdraw) in block N+1 at the inflated price; with the leader referrer an alt of the leader, 30% of the fee came back and the leader ended ahead. PoC: ten orders, about 1% of the NAV; Alice (9% of the vault) lost most of it. | **The fee is paid in shares.** The amount is the same (min(notional, order cap) × `platformTradeFeeBps` × the leader's share of the vault, in USDC terms, IOC orders only); it is converted to shares at the withdrawal price (`nav − CoreValuation.quoteSkew.down`, the price an exit gets, rounded up against the leader) and moved from the leader with `ERC20._update`, exactly as the performance fee is (`OpenVaultQueue._payPerformanceFee`): the leader referrer's `referralTradeShareBps` to them, with `entryPrice` blending and `_addHolder`, the rest to the FeeRouter. Nothing is sent on HyperCore, nothing is burnt: the NAV, the supply and every other holder's price are the same to the unit, in the order's block and in every block after, whatever HyperCore's timing. | fixed | `review5/R5_LateFeeSend.test_fixed_lateWriter_churnMovesNoPrice_leaderExitsAtTheirSharesWorth` (the review's late CoreWriter kept: the leader's exit is worth exactly their shares, Alice loses nothing, the leader and the alt are behind by 70% of the fees), `test_fixed_depositorInTheWindowPaysTheRightPrice`; `PlatformTradeFee.*` (every test asserts NAV, supply, share price, both quotes and Alice's value equal to the unit); `attack/TradeFeeDrain.test_withdrawalAfterAFee_pricedExactlyAsBefore` |
| R5-1b (Medium) | **A fee sent in a deposit's block kept the deposit in flight.** `_inFlight` rests on "no USDC leaves HyperCore while some is on its way in"; the fee's send did not wait, so the account rose by less than the deposit and the deposit stayed counted for the whole `coreCreditBlocks` window on top of the account that held it: every order in the window was sized against a NAV up by the deposit and every fee's burn priced at it (the leader burnt about two thirds of the fee's worth in the PoC). | Same fix: nothing leaves HyperCore for a fee, so the deposit shows landed the next block, the NAV `placeOrder` reads is the account's worth, the order cap and the fee's shares are read off it. | fixed | `review5/R5_FeeWhileDepositInFlight.test_fixed_feeInTheDepositsBlock_depositLands_feePricedOnTheTrueNav` (the leader's shares moved are worth the fee at the true price; Alice's value the same to the unit; `placeOrder` with the fee about 0.58M gas in the simulator) |
| R5-3 (Low, liveness) | **A token shortfall under the minimum stalled a retry round** (review 4's residual). A retry round (`round > 1`) grew a perp slice under the exchange minimum to it (`CoreOrders._slice`, `atLeastMinimum`) but not a token slice (`_sellSpot` skipped it), so a shortfall under 10 USD against a sellable token balance (a first round's IOC sale that did not fill) sent nothing round after round, until the leader's own sale or the overdue stop a day later. | `_sellSpot` takes the round's `CloseArgs` and, with `atLeastMinimum` (a retry round, in `closeRound`, `closeRest` and the stop's `closeDue`), grows a slice under the minimum to the minimum in whole lots, at most the balance's whole lots (`_spotSlice`); a balance whose whole lots are under the minimum still sends nothing (no order can take it, `CoreValuation.unsellable`). `closeRest(..., atLeastMinimum)` gets the flag from `OpenVaultQueue._sendCloses` (`round > 1`) and the stop (`true`). | fixed | `review5/R5_SpotShortfallGrowth.test_fixed_agentVault_retryRoundGrowsTheTokenSliceToTheMinimum`, `test_fixed_strictVault_retryRoundGrowsTheTokenSliceToTheMinimum` (a first-round IOC sale rests unfilled under the book, the second round sells the 10 USD minimum at the wider band and pays; both fail without the growth) |
| R5-2 (Low) | **The burn was priced at the mark NAV, not the withdrawal price.** A withdrawal is priced with held perps at the side worse for the leaver (`markSkew.down`) and without the token value no sale can take; the fee's burn used the plain NAV, so with the mark over the oracle on a long the leader took the fee's USDC out for fewer shares than any leaver would have to give, and the other holders' withdrawal price fell: the one path on which a pushed mark paid a leaver out of the holders who stay. | The fee's shares are priced at the withdrawal price (`quoteSkew`: the mark skew and the unsellable token value both off the NAV), rounded up. While the vault is worth nothing at that side (deposits and withdrawals revert `VaultInsolvent` too) an opening order reverts `VaultInsolvent`, a closing one pays nothing. | fixed | `review5/R5_FeeBurnSkew.test_fixed_markAboveOracleOnALong_feePricedAtTheWithdrawalPrice_othersUnchanged` (the withdrawal and mark prices the same to the wei after the fee; more shares taken than the mark price would ask), `test_markAtOracle_noEffect`; `PlatformTradeFee.test_insolventAtTheLeaversSide_openingRefused_closingFree` |

Kept: closing orders (a reduce-only perp order, a spot sell) pay 0 when the leader's free shares cannot cover the fee,
opening orders revert `LeaderStakeTooLow`; the per-order cap (audit H-1); a leader with no shares pays 0; resting
orders and the vault's own closes pay none. `_leaderFreeShares` now counts for a move, not a burn: the leader's shares
above `ceil(supply × minLeaderShareBps / BPS)`, so the minimum leader share holds exactly after the move (the burn
formula, measured on a shrunk supply, would have let the leader fall under it).

Removed: `_tradeFeeOut` / `_tradeFeeOutBlock` / `_noteTradeFeeOut` and the `leaving` term of `_netAssetsAt`; the
transient `_feeBurn` flag (`_update` is bypassed with `ERC20._update`, as for the performance fee); the CoreWriter
sends and the referrer's HyperCore-account check (X3a no longer applies: a referrer receives shares on HyperEVM);
`CoreOrders.platformTradeFee` and the `TradeFee` struct (the charge lives in `OpenVaultOps._chargeTradeFee`,
`_tradeFeeShares`, `_moveTradeFee`). Events: `PlatformTradeFeePaid(asset, notional, fee, to, shares)`: `fee` the whole
fee in USDC terms, `to` the FeeRouter, `shares` the platform's part of the shares moved; the leader referrer's part
is a `ReferralSharesPaid(referrer, leader, shares, price)` (the same event a performance fee's referral part emits,
with the leader as `user`); `ReferralTradeFeePaid` is gone. `VaultFactory.referralShares.tradeBps` is capped at 50%
(`MAX_REFERRAL_TRADE_SHARE_BPS`; the other three caps stay at 100%): the fee is paid in the leader's shares, so a
referrer who is the leader's accomplice gets at most half of every fee back and every churned order costs the leader
at least half of its fee net (70% at the 30% share set at deploy). The FeeRouter redeems the trading-fee shares as it
does its performance-fee shares (`redeemVaultShares`; `PlatformTradeFee.test_feeRouterRedeemsTheFeeShares`).

Invariant added to the campaign (`StrictRandomHandler._checkTradeFee`): an order never changes the share supply, and
an order that charged a fee leaves the NAV and the share price the same to the unit (an opening order that activates
a market it held a balance on aside, where that balance joins the NAV); the leader's shares move by exactly what the
events say, to the FeeRouter and the leader referrer only; the fee's shares are worth at least the fee at the mark
price. The `_post` conservation check no longer subtracts the fee from the NAV.

Residual: an order sent while a landed deposit still reads as unseen (R3-R5) is priced on a NAV that counts the deposit
twice, so the fee's shares are fewer by at most the deposit's share of the price for at most `pendingToCoreUntil`
blocks; the fee's own send no longer makes that window (R5-1b), and no money moves because of it. The gas of
`placeOrder` with a fee is about 0.58M in the simulator (one `quoteSkew` walk more); before, about 1M with the sends.

Interface changes: `PlatformTradeFeePaid`'s last parameter is `shares` (was `sharesBurnt`) and `to` the FeeRouter (was
the builder); `ReferralTradeFeePaid` removed; new `VaultFactory.MAX_REFERRAL_TRADE_SHARE_BPS`. Libraries (relinked at
deploy): `CoreOrders.platformTradeFee` removed, `CoreOrders.closeRest(..., bool atLeastMinimum)`. Storage: the two
`_tradeFeeOut*` slots and the transient flag are gone (this implementation has not been deployed; `forge inspect <C>
storageLayout` of OpenVault and the four modules identical but for the contract name). Sizes: OpenVault 24,206 B (370
B left; was 24,287), OpenVaultOps 23,000 B (was 22,682), OpenVaultQueue 23,885 B (was 23,954), OpenVaultStop 21,574 B,
CoreOrders 14,666 B (was 16,386), VaultFactory 17,396 B.

### Sixth pass (2026-12-29): the referrer's lock, retry growth, the dust-only deposit

Independent review of PR #61 after the fifth pass. Four findings, Low and Info; the review's PoCs are kept in
`contracts/test/review6/` as regression tests with their assertions turned round (each fails on the code before its
fix), and its checks of what is sound (`R6_TradeFeeSoundness`: the fee stops exactly at the minimum leader share,
closing orders stay free there, the other holders' quotes never move by a unit, a pushed mark never lowers the fee,
the FeeRouter redeems its shares) are kept as they were.

| # | Finding | Fix | Status | Tests |
|---|---|---|---|---|
| R6-1 (Low) | **The trading fee's shares reached the leader referrer with no lock and no wait.** `OpenVaultOps._moveTradeFee` moves the leader's shares with `ERC20._update`, past the lock-up and the `depositBlock` wait (a fee is not its payer cashing out), and set neither on the referrer, so the leader referrer could withdraw them in the block they arrived. A leader whose own shares were locked (their latest deposit within `lockupSeconds`) could turn locked value into USDC in an accomplice's hands by churning IOC orders that never fill (inside the band, off the mark): `referralTradeShareBps` of every fee at once, the rest to the platform. Bounded by `MAX_REFERRAL_TRADE_SHARE_BPS` (50%: the leader loses at least as much as gets out) and the holders' price does not move. | The referrer inherits the lock of the shares they get: `lockedUntil[referrer] = max(lockedUntil[referrer], lockedUntil[leader])`, never past the leader's lock, and their own later lock stays; and `depositBlock[referrer] = block.number`, as a deposit sets it, so no same-block exit. The performance fee's referral part (`OpenVaultQueue._payPerformanceFee`) is unchanged: its payer is a withdrawing depositor whose lock and deposit wait `withdraw` has already checked, so there is none to pass on. The FeeRouter's shares carry no lock either way (the platform is trusted). | fixed | `review6/R6_ReferrerExitBypassesLeaderLock.test_fixed_feeSharesReachTheReferrerUnderTheLeadersLockAndADepositsWait` (locked in the same block and the day before the lock ends, paid at the withdrawal price once it has), `test_fixed_referrersOwnLaterLockStays`, `test_fixed_referrersEarlierLockIsRaisedToTheLeaders_notBeyond`, `test_fixed_unlockedLeader_noLockButTheDepositWait` (`NotReady` in the fee's block, paid after the wait); all four fail without the change |
| R6-2 (Low) | **A retry round grew every asset's slice to the minimum.** With `atLeastMinimum` (round > 1, and the stop) `CoreOrders._slice` and `_spotSlice` grew a slice under the 10 USD exchange minimum to it for EVERY active asset, so a shortfall of a few USD against a vault holding N assets sold or closed 10 USD of each (up to MAX_ACTIVE = 30, so up to ~300 USD) at the retry round's wider band; the retry costs are not held back from the leaver but borne by the holders who stay. PoC: three tokens, a shortfall of 2.4 USD, 30 USD sold. | `CloseArgs.atLeastMinimum` is `CloseArgs.need`: the notional (USDC) the round still has to send before a slice under the minimum is skipped rather than grown. A retry round passes its `closeNum` (the shortfall plus `CLOSE_RETRY_BUFFER_BPS`, `OpenVaultQueue._sendCloses`), a first round 0, the stop (`closeDue`, `closeRest`, an Agent-mode `closePerp`) `type(uint256).max`, so it closes everything as before. The walk takes each order's notional off `need` and grows only while it is above 0; slices at or over the minimum go as before. A strict round is spread over calls, so what it sent so far is carried in `RoundWalk.sent` (uint64, in the walk's one slot) and taken off at each call's start; an Agent-mode round counts within the call (its markets come as the caller lists them). Liveness is kept: a shortfall still grows at least one slice per round until it is covered. | fixed | `review6/R6_RetryGrowthMultiplies.test_fixed_smallShortfall_retryRoundSellsTheMinimumOnceNotOfEveryToken` (10 USD sold, the first token's minimum; the others untouched), `test_fixed_shortfallOfTwoMinimums_growsTwoSlices` (a 14 USD shortfall grows two, not three); both fail without the change. `review5/R5_SpotShortfallGrowth.*`, `review4/R4_CampaignRepro`, the strict random campaign (default, ci and the ci seeds 0x1, 0x2a, 0xbeef, 0x19fb1edc…dd83) stay green |
| R6-3 (Low) | **A dust-only vault took deposits priced on the dust.** Since review 4 a withdrawal, `quotePrices` and the trading fee leave the token value no sale can take (`CoreValuation.unsellable`) out of the price and revert `VaultInsolvent` when nothing else is left (`nav <= down`, `down` = mark skew + unsellable); `OpenVaultHolders._deposit` tested the mark skew alone (`markSkew`), so a vault whose whole worth was unsellable dust showed `quotePrices() == (0, 0)` and refused every withdrawal, yet took a direct deposit with `maxPrice = max`, priced on the dust alone; the depositor's shares were then worth their deposit less the dust's share of it. Bounded by the dust (under 10 USD per tracked token). | `_deposit` tests the same `down` side as the others: the mark skew plus the unsellable token value (`VaultInsolvent` when `nav <= down + stuck`). `stuck` comes from the NAV walk the deposit already makes (`CoreValuation.valueAndClosable`, as `_exitQuote` does), not from a second walk: with `quoteSkew` the deposit with 22 held perps and 8 tokens went to 2.70M gas in the simulator, over the small-block budget (`audit/M9_MarketsFitASmallBlock.test_fixed_depositFitsWithManyMarketsHeld`); it is 1.43M now. The deposit price is unchanged, `nav + totalHeld + up` with the dust counted (the conservative side for the holders already in). | fixed | `review6/R6_DepositOnDustOnlyVault.test_fixed_depositRefusedWhereWithdrawalsAndQuotesSayInsolvent` (fails without the change: the deposit went through at 20× the supply), control `test_depositPricedWithTheDustWhenTheVaultHasValueBesideIt` (the `Deposited` price equals the deposit quote, which counts the dust) |
| R6-4 (Info) | **`VaultProfileRegistry.importLegacy` could be re-run by anyone after a `clear`.** It refused only a vault with a key set, so once the leader cleared their profile anyone could import the legacy copy again. | Refused once the vault's profile was ever written here: `updatedAt[vault] != 0`, which `set`, `clear` and the import itself set. | fixed | `VaultProfileRegistry.test_importLegacy_neverOverwrites_andTheLeaderEditsAfterwards` (changed: the import after a clear is refused), `test_importLegacy_refusedForAVaultWrittenHereFirst_alsoAfterAClear`; both fail without the change |

Old tests changed (each says so): `review3/R3_CampaignRepro.test_fixed_campaignCounterexample_paidByTheLongerDrive`:
with the growth bounded its replayed queue is paid in 9 pay rounds (31 before), so the assertion that it needed more
than the old drive's 30 is gone; it stays as the drive's liveness replay.

Residual of R6-2: the growth goes in list order (perps, then tokens), so a retry round for a shortfall under one
minimum always grows the first asset's slice; a book that never fills a 10 USD IOC inside the widening band holds that
shortfall as it would hold any close of that asset, until the overdue stop (`WITHDRAWAL_GRACE`), while the natural
slices of every other asset go as before. Not seen in a campaign (the healed simulator fills every IOC).

Interface changes: none on the vault's ABI. Libraries (relinked at deploy): `CoreOrders.closePerp(..., uint256 need,
bool atMark)` and `closeRest(..., uint256 need)` (were `bool atLeastMinimum`); `CloseArgs.need` replaces
`atLeastMinimum`. Storage: `RoundWalk` gains `sent` (uint64) inside the walk's one slot (`forge inspect <C>
storageLayout` of OpenVault and the four modules identical but for the contract name; this implementation has not been
deployed). Sizes: OpenVault 24,206 B (370 B left, unchanged), OpenVaultOps 23,148 B (was 23,000), OpenVaultQueue
23,938 B (was 23,885; 638 B left), OpenVaultHolders 21,479 B (was 21,253: `valueAndClosable` decodes the token value list),
OpenVaultStop 21,573 B, CoreOrders 15,015 B (was 14,683), VaultProfileRegistry 7,703 B (was 7,659).

### Seventh pass (2026-12-29): the referrer's lock reworked, the Agent-mode growth bound, growth rotation

Independent review of PR #61 after the sixth pass, of the sixth pass's own fixes. Three findings, Low-Medium to Info;
the review's PoCs are kept in `contracts/test/review7/` as regression tests with their assertions turned round (each
fails on the code before its fix and passes after; both directions were run).

| # | Finding | Fix | Status | Tests |
|---|---|---|---|---|
| R7-1 (Low-Medium) | **R6-1's fix let the leader freeze an innocent referrer's own deposit.** `OpenVaultOps._moveTradeFee` wrote `lockedUntil[referrer] = max(own, leader's)` and `depositBlock[referrer] = block.number` on every fee-paying order. Both are per holder, not per share, so a referrer who had also deposited in the vault (their own lock long over) was locked again for `lockupSeconds` whenever the leader made any deposit (1 USDC resets the leader's own lock) and placed one fee-paying IOC (10 USD, a fee of a few thousandths of a cent); repeated before each expiry, their own deposit never became withdrawable. And every fee-paying IOC renewed the referrer's deposit wait, so a leader trading once per `coreCreditBlocks` kept the referrer's withdrawal at `NotReady` for good, with no lock-up at all. No funds lost; the referrer's exit denied. | The reviewer's minimal design: the fee never writes the referrer's `lockedUntil` or `depositBlock`; while the leader is locked (`block.timestamp < lockedUntil[leader]`) the referrer's part is 0 and the whole fee goes to the FeeRouter, so locked leader value still reaches no referrer early (R6-1 stays closed); an unlocked leader's fee pays the referrer shares with no lock and no wait, as a performance fee's referral part does (`_payPerformanceFee`). The R6-1 regression tests are adapted to the rule (each still fails on the code before review 6). | fixed | `review7/R7_ReferrerLockGriefing.test_fixed_leaderCannotRelockTheReferrersOwnDeposit` (four weeks of 1 USDC deposits and tiny IOCs: the referrer's own lock and wait untouched, the fees to the platform, the referrer paid their shares' worth), `test_fixed_feeOrdersDoNotRenewTheReferrersDepositWait` (twenty orders a window apart; the referrer leaves in the block of the last); `review6/R6_ReferrerExitBypassesLeaderLock.test_fixed_lockedLeader_theWholeFeeGoesToThePlatform_theReferrerGetsNothing` (thirty orders, the referrer gets 0 and the quotes do not move; after the lock their share arrives and is cashed out at the withdrawal price), `test_fixed_referrersOwnLaterLockStays`, `test_fixed_referrersOwnEarlierLockIsNotRaisedToTheLeaders` (the referrer leaves at their own lock's end, the leader still locked), `test_fixed_unlockedLeader_feeSharesComeWithNoLockAndNoWait`; all six fail without the change |
| R7-2 (Info/Low) | **The Agent-mode growth bound was per call.** `OpenVaultQueue._sendCloses` bounded the growth of under-minimum slices by `need` less what THIS CALL closed (`_left(need, closed)`, `closed` local to the call); an Agent-mode round's markets come as the caller lists them, over any number of calls (`_closedInRound`). Anyone (`closeFor`, `processWithdrawal` are permissionless) could list one market per call in one block and have every perp's slice grown to the minimum for a shortfall of a few USD: R6-2 again, in Agent mode. PoC: three perps, a shortfall of 3.6 USD, 30 USD sent (10 in one call). | What the round's earlier calls sent is kept in `_roundSent[id]` (uint64, one new mapping appended to the storage) and taken off `need` at every call, as `RoundWalk.sent` does for a strict round. It is read as 0 at a round's first call (the one that sets `_restClosedInRound`), so no zeroing on a round change is needed and a new round never sees an old one's sends; written only by retry rounds (`need != 0`). The Agent branch of `_sendCloses` moves to `_closeListed` (stack depth). No existing per-withdrawal field fit: `Withdrawal` is in the ABI (`withdrawal(id)`), `_closeCost` is strict-only and shown by `closeCost(id)`, `_walk` redirects every call to its round. | fixed | `review7/R7_AgentSplitGrowth.test_fixed_listingOneMarketPerCall_growsOneSliceForASmallShortfall` (10 USD over three calls, was 30), control `test_control_oneCallListingEveryMarket_growsOneSlice`, `test_naturalSlicesOverTheMinimum_everyCallClosesItsOwn` (slices over the minimum are untouched by the bound) |
| R7-3 (Info) | **Growth went in list order, so an unfillable first asset could hold a shortfall for good.** A strict retry round grew slices under the minimum from the top of the walk (perps, then tokens) until `need` was covered; a first asset whose grown slice never fills (a long whose sell limit sits above the book at every band up to `closeSlippageCapBps`) took the whole need every round, and a token behind it that could pay was never grown: the withdrawal waited for the overdue stop (R6-2's residual). | `CloseArgs.round` (new field; 0 from `closePerp`, `closeRest` and the stop's `closeDue`) and `CoreOrders._growFrom`: a retry round grows only from walk index `(round − 2) mod n` on (`n` the markets walked), so round 2 behaves as before and each later round starts one asset further; markets before the index send their natural slices as always. Agent-mode rounds are unchanged: the caller lists the markets, so the order is theirs (`_closedInRound` lets them rotate it). | fixed | `review7/R7_GrowthRotation.test_fixed_unfillableFirstAsset_theTokenBehindItPaysTheShortfallInAFewRounds` (a long 4% under its oracle first, a token second, a 5.4 USD shortfall: round 2 grows the perp's slice, which rests; round 3 skips it and grows the token's, which fills; paid in 5 process calls; never paid in 12 without the change). `review6/R6_RetryGrowthMultiplies.*` unchanged and green (round 2 starts at the top as before) |

Residual of R7-3: a round whose start index leaves fewer growable assets after it than the shortfall needs covers the
rest a round later (the next start index is one further; the total grown is the same, `need` is recomputed on what is
still missing). With `MAX_ACTIVE` assets all unfillable but one, the one is reached within `n` rounds
(`closeRetryDelay` apart), still inside `WITHDRAWAL_GRACE`.

Interface changes: none on the vault's ABI (`npm run contracts:sync` regenerates the source and doc references only;
`gitbook/security/tests.md` counts 581 test functions, was 575). Libraries (relinked at deploy): `CloseArgs` gains
`round` (`CoreOrders.closeRound`'s argument). Storage: `_roundSent` (mapping) appended after `referralTradeShareBps`
(`forge inspect <C> storageLayout` of OpenVault and the four modules identical but for the contract name, `_walk`
still in slot 77: `review3/R3_WalkSlot`; this implementation has not been deployed). Sizes: OpenVault 24,206 B (370 B
left, unchanged), OpenVaultOps 23,047 B (was 23,148: the lock writes are gone), OpenVaultQueue 24,134 B (was 23,938;
442 B left), OpenVaultStop 21,588 B (was 21,573), OpenVaultHolders 21,479 B (unchanged), CoreOrders 15,319 B (was
15,015).

Checks: `forge fmt --check`; the default and `FOUNDRY_PROFILE=ci` suites (561 tests each) green; the ci
`StrictRandomInvariantTest` campaign green on the seeds 0x1, 0x3, 0x77 and 0x19fb1edc…dd83 (128 runs × 60 calls each).
Seed 0xdead, new to this pass, finds a counterexample unrelated to these fixes: at step 53 a strict spot buy on
market 10302 that tracks its token (`SpotTracked`, `MarketActivated`) moves the NAV by −46,344 USD against +512
booked (`conservation in a call`, kind 5, two records). The persisted sequence replays with the same numbers on
8a99d97, before this pass, so it is a campaign finding of its own (the handler's `_trackedChange` and a token that
joins the NAV on an opening order), left to the next pass; the sequence is kept out of `cache/invariant/failures` so
the other seeds run. `npm run contracts:sync` is idempotent (run twice, identical diff); web `tsc --noEmit` clean.

### Eighth pass (2026-12-29): the 0xdead campaign seed

Root cause of the counterexample the seventh pass left: `FOUNDRY_PROFILE=ci forge test --match-contract
StrictRandomInvariantTest --fuzz-seed 0xdead`, "conservation in a call | kind 5: NAV moved by -46344454996, booked
511860666 | step 53" (two records: the conservation check and "price fell for stayers"), the same on 8a99d97. The
persisted sequence is replayed as a plain test (`review8/R4`-style, `R8_CampaignRepro`); its 53 steps cannot be replayed
as such on origin/main (the handler there has no `feeDrainAttempt`), but the two R8-2 tests below fail on origin/main
exactly as on the code before this pass: the mechanism, the deposit-in-flight reading, predates PR #61 and is on the
mainnet implementation too (below).

What happened (NAV components traced before and after every step; USDC, 6 decimals):

| Step | Block | What | NAV | `pendingToCore` | Main perp account |
|---|---|---|---|---|---|
| 5 | 20 | `donate` kind 3: an outsider sends 19.96 of token 302 (499 USD) to the vault's HyperCore account. The token is listed but not tracked, so the NAV does not count it (anyone may `reactivate` it). | 45,959 | 0 | 43,661 |
| 44 | 159 | state before the deposit | 73,150 | 0 | 39,147 |
| 45 | 160 | `deposit`: a 19,979 USDC deposit; the vault sends what is over its 5% liquidity buffer, 46,856, to the perp account (`_deployIdle`, `pendingCoreBase` = the HyperCore value at the send, `_pendingPerpBase` = 39,147). The credit shows the next block (perp account 86,003 = base + 46,856 exactly). The NAV counts the deposit once: `_inFlight` reads it landed (both values up by all of it). Nothing settles it: `_settleInFlight` runs only in state-changing calls, and steps 46-47 (`setTunables` on the factory, a `closeFor` with nothing to pay) make none. | 93,129 | 46,856 | 86,003 |
| 48 | 162 | `moveOracle`: every oracle down a few bps; the tracked token 301 (20.16 tokens, 492 USD) is worth a few USD less, so the HyperCore value is under `pendingCoreBase + 46,856` by that much. `_inFlight` needs the value up by **all** of the deposit and reads it unseen again: the NAV counts 46,856 on top of the account that holds it. The handler's across-block check allows this (slack = `pendingToCore`, R3-R5). | **139,983** | 46,856 | 86,003 |
| 53 | 165 | `placeOrder`: the trading key's resting spot buy (GTC, 0.5 token) on market 10302. `_checkOrder` settles first (still reads unseen: the token's loss stands), sizes the order on the 139,983 NAV, then `_openOn` activates the market and tracks token 302: the 19.96 tokens (512 USD at the oracle) join the HyperCore value, which is back over `pendingCoreBase + 46,856`, and `_inFlight` reads the deposit landed: −46,856 + 512 = −46,344 inside the call against the +512 the handler booked for the token. | 93,638 | 46,856 | 86,003 |

So the −46,344 is the end of a double count, not a loss: 93,638 after the call is the account's worth (spot USDC 1,975
+ perp 86,003 + token 301 492 + token 302 512) plus 4,656 of HyperEVM cash, the right NAV. The 139,983 of blocks
162-164 was the wrong one.

| # | Finding | Fix | Status | Tests |
|---|---|---|---|---|
| R8-1 (harness) | **The in-call conservation check had no allowance for the R3-R5 reading.** `_advance` (across blocks) gives `pendingToCore` of slack, `_post` (inside a call) gave none, so a call that lifts the HyperCore value back over the landing mark without settling (an opening spot order on a market whose token the account already held: `_checkOrder` settles before `_openOn` tracks) reads the deposit landed and fails conservation, and the price check after it. The simulator did nothing HyperCore cannot: a spot send of a listed token to the vault's address, an oracle a few bps lower, a deposit credited the next block, a buy on a listed pair. The handler's `_trackedChange` was right (it booked the token's 512 USD). | `StrictRandomHandler._pre` records `pendingToCore` and whether it was sent in an earlier block (`pendingStale`); `_post` accepts a NAV move of exactly −`pendingBefore` (within the usual tolerance) once per call when it was, counts it (`inFlightReadLandedInCall`, printed by `_logStats`) and starts the price check from the NAV without it. Nothing else is loosened: the amount must match to the tolerance and the pending must predate the call's block. | fixed | `review8/R8_CampaignRepro.test_theDepositReadsUnseenAgainAfterALoss` (the 52 steps: the deposit's USDC pending, the perp account holding the credit, the NAV 139,982,907,394 counting it twice), `test_fixed_campaignCounterexample_trackingATokenReadsTheDepositLandedInsideTheCall` (step 53: the NAV down by 46,856,315,662 − 511,860,666 exactly, the one flip counted, then the whole liveness drive clean) |
| R8-2 (Low) | **An order was sized on a NAV that counted a landed deposit twice** (R3-R5's accepted residual, now closed on this path). `OpenVaultOps._checkOrder` settled a landed deposit and then read `_netAssets()`; when the deposit read unseen (any loss since the credit: a mark move against a position, an oracle move on a tracked token, a fill's fee) the order cap, the exposure cap and the trading fee's price were up by the deposit for up to `pendingToCoreUntil` blocks (max(`coreCreditBlocks`, 10)). The leader can bring it about: deposit, wait a block, and the first dip gives caps up by the deposit (with a deposit of the vault's size, twice the caps) and a trading fee at up to half the shares. Depositors are not priced across it (`_syncAt` reverts `NotReady` while it reads unseen); the harm is the vault's own rules (`maxOrderNotionalBps`, `maxExposureBps`, the fee) passed by up to 2× for a few blocks. | `_checkOrder` sizes the order on `_orderNav(sized)`: the HyperCore value read once, the landed deposit settled (a sized order, as before), the NAV without what `_inFlight` still reads as unseen from an earlier block (= HyperEVM cash + the account's worth, in which a landed deposit is counted once). In the send block the deposit counts as before (the account cannot show it). A credit that truly is late lowers the caps by the deposit for those blocks, which the third pass's stated reason for accepting R3-R5 (not refusing orders after every honest deposit) does not touch: the order goes through, at the pre-deposit cap, and an honest deposit that landed is sized in full by the first order, which settles it. Reduce-only perp orders, which are not sized, get the same NAV for their fee bound. | fixed | `review8/R8_UnseenDepositSizing.test_fixed_R8_2_orderNotSizedOnADepositThatReadsUnseenAfterALoss` (40,000 deposit, landed, a 1% mark move against a 1,000 USD long: the views count it twice; an order between the true and the read cap is refused `OrderTooLarge`, one within the true cap goes through), `test_fixed_R8_2_lateCredit_orderSizedWithoutTheDepositUntilItShows` (the credit held back a block: an order at 90% of the whole cap refused, one at the reduced cap rests; once the credit shows the whole cap applies and the deposit is settled); both fail without the change. Controls: `test_control_depositLanded_orderSizedOnTheWholeNav` (the common case: the first order settles the deposit and is sized on the whole NAV), `test_sendBlock_orderSizedWithTheDeposit` |

Mainnet: the deployed implementation (`deployments/999.json`, `0x595e…23fD`, factory `0xAdE7…8a65`, written at 1846c45
on 2026-12-26) has `_inFlight` and the `_checkOrder` sizing (`if (sized) _settleInFlight(); nav = _netAssets()`)
identical to the code before this pass, so R8-2 is live there as the accepted R3-R5 residual described: no depositor is
priced across it, the leader's caps can be passed by up to 2× for a few blocks after a deposit. Vaults are immutable;
the fix applies to vaults created from the next factory.

Old tests changed (each says so): `invariant/StrictInvariants.t.sol` (`StrictHandler._cap`, `_underExposureCap`) reads
the vault's sizing NAV (`_sizingNav`: HyperEVM cash not owed plus the account's spot USDC and perp account value) in
place of `netAssets`, which may count a deposit twice; without it the campaign's `invariant_validStrictOrdersGoThrough`
reports an order within `netAssets`'s cap refused once a deposit reads unseen (seen on the first run after R8-2, both
profiles). `test_regression_orderSizedByTheNavOfItsOwnBlock` is unchanged and green (an order in the block the
window ends was already sized without the deposit).

Interface changes: none (`npm run contracts:sync` run twice, identical; `gitbook/security/tests.md` counts 587 test
functions, was 581). Storage: unchanged. Sizes: OpenVault 24,206 B (370 B left, unchanged), OpenVaultQueue 24,134 B
(442 B left, unchanged), OpenVaultOps 23,103 B (was 23,047: `_orderNav`), the others unchanged. Gas: `_orderNav` reads
the HyperCore value once where `_settleInFlight` and `_netAssets` each read it before; an unsettled deposit costs one
`mainPerpValue` read more.

Checks: `forge fmt --check`; the default and `FOUNDRY_PROFILE=ci` suites; the ci `StrictRandomInvariantTest` campaign
on the seeds 0x1, 0x3, 0x77, 0xdead, 0xbeef and 0x19fb1edc…dd83; web `tsc --noEmit` clean.

### Ninth pass (2026-12-30): the owner's own retry call, and whom a fee is shared with

Independent review of PR #61 after the eighth pass. One Low finding, fixed; three checks of earlier fixes kept as
tests (the review's PoCs are in `contracts/test/review9/`; R9-1's has its assertions turned round and was run in both
directions). The same pass carries an owner decision on the referral rule (below).

| # | Finding | Fix | Status | Tests |
|---|---|---|---|---|
| R9-1 (Low) | **R7-2's cross-call bound let the first caller of an Agent-mode retry round pick which slice grows.** `OpenVaultQueue._closeListed` took the round's earlier sends (`_roundSent[id]`) off `need` for every call, whoever made it. A griefer who called `closeFor` first in each retry round, listing an unfillable market (a long whose close limit sits above the book at every band up to the cap), covered the round's `need` with a send that never fills; the withdrawer's own call, listing the market that would fill, grew nothing (`_left(need, sent) == 0`), round after round, until the overdue stop (WITHDRAWAL_GRACE) closed the whole vault. Before R7-2 the withdrawer's call was bounded by its own sends alone and paid. In strict mode R7-3's rotation covers this; in Agent mode the caller orders the markets, so the griefer did. PoC: three perps, a shortfall under one minimum, twelve rounds, never paid, the fillable market's position untouched. | The withdrawal's owner's own call reads the round's earlier sends as 0 (`sent = (first \|\| msg.sender == withdrawals[id].owner) ? 0 : _roundSent[id]`): a griefer's send never uses up the owner's growth; every other caller's bound is unchanged, so R7-2 stays closed for them. The owner's call writes its own sends to `_roundSent`, so a later stranger's call in the round is bounded by what the owner sent. | fixed | `review9/R9_AgentGrowthPreempted.test_fixed_R9_1_grieferListsAnUnfillableMarketFirst_theOwnersOwnCallStillGrowsAndPays` (the griefer lists the unfillable market first in every round; the owner's list grows the fillable slice, the withdrawal is paid within the twelve rounds; fails without the change: never paid, the position never grown), `test_strangerListsAfterTheGriefer_isStillBoundByTheGriefersSend` (a third caller grows nothing: the bound stands for everyone but the owner), control `test_control_withdrawerListsFirst_paidInAFewRounds` |
| R9-2 (Info) | **The mirror image of R7-3's rotation**: when only the FIRST asset of a strict walk fills, rotating the growth start wastes up to n−1 rounds per grown fill, and a grown 10 USD slice at leverage L frees only ~10/L USD, so a sub-minimum shortfall S needs ≈ S·L/10 grown fills. Worst case (30 assets, 29 unfillable for hours, `closeRetryDelay` at its maximum, L = 20) can pass `WITHDRAWAL_GRACE` and reach the overdue stop. Accepted: the precondition is a broken-market state in which the code before R7-3 stalled outright. Test `review9/R9_RotationMirror.t.sol` (3 perps at 5x: paid after 13 process calls). Also kept: `review9/R9_AgentRoundSent.t.sol` (the R7-2 bound holds over split calls; no-op calls don't reset it; the next round doesn't inherit it). | accepted |
| R9-3 (Info) | **R8-2's `_orderNav` while a deposit's credit is genuinely late**: the trading fee's share price is `(NAV − deposit − down)/supply`, so the leader pays up to ~2× the shares for the same fee (never fewer); reduce-only perp closes go through unsized and spot sales are capped at the pre-deposit cap until the credit shows. Direction is against the leader only. Test `review9/R9_OrderNavLateCredit.t.sol`. | accepted |
| R9-4 (Info) | **The leader decides whether their referrer earns the trade share**: `_moveTradeFee` gives the referrer nothing while the leader is locked (R7-1), so a 1 USDC leader deposit before each lock-up expiry keeps the leader referrer's trade share at 0 for the vault's life (the platform gets it all). No gain to the leader, no loss to depositors; a business point (the leader can "fire" their referrer from the trade share). | accepted, documented |

Mainnet: the deployed implementation (`deployments/999.json`) predates R7-2's `_roundSent`, so R9-1 does not exist
there (its Agent-mode growth is bounded per call, R7-2's state). Vaults are immutable; the fix applies to vaults
created from the next factory.

#### Owner decision (2026-12-30): the leader's referrer earns from the fees the leader pays

Until now `OpenVaultBase._referralOf` fell back to the vault's leader referrer for any payer without a referrer of
their own, so the leader's referrer got `referralEntryShareBps` of every depositor's platform entry fee and
`referralPerfShareBps` of every depositor's performance fee. The owner's rule from this pass:

- the leader's referrer gets a share only of the platform fees the leader pays: the creation fee (`VaultFactory`), the
  trading fee (`OpenVaultOps._moveTradeFee`, leader-only already) and the leader's own entry fee (the leader pays no
  performance fee on their own shares);
- a depositor with a referrer of their own (bound through the router by a code) keeps that referrer's share of their
  own entry and performance fees, unchanged;
- a depositor without one shares with nobody: the platform keeps the whole fee.

`_referralOf(payer)` returns the payer's own router referrer, or `_activeLeaderReferrer()` only when `payer == leader`;
a referral of oneself still earns nothing. Call sites (`OpenVaultHolders._deposit`, `distribute`,
`OpenVaultQueue._payPerformanceFee`) are unchanged; the referee discount (`discountUntil`) comes from the payer's own
binding as before. The default referral shares are 25% (`2500` bps) of the platform's part for all four fee kinds
(`deploy/*.env.example`, `docs/PARAMETERS.md`, `docs/DEPLOY.md`; the test base uses the same); the factory caps stay
(10000, the trading fee's 5000).

Tests changed, each saying so: `Referrals.test_deposit_leaderReferrerGetsTheEntryShareWhenTheDepositorHasNone` is
now `test_deposit_depositorWithoutAReferrer_platformKeepsAll_leaderReferrerGetsNothing`;
`test_withdraw_leaderReferrerWhenTheHolderHasNone` is `test_withdraw_holderWithoutAReferrer_platformKeepsItsWholePart`
(the platform's whole part as shares, `PerformanceFeeTaken` with no referral part);
`test_deposit_selfReferralEarnsNothing` (a depositor passing their own code: the platform keeps all, the leader referrer
gets nothing); `test_deposit_depositorCodeWinsOverTheLeaderReferrer` is
`test_deposit_depositorsOwnReferrerGetsTheShare_notTheLeaderReferrer` (asserts the 25%);
`ReferralTerms.test_leaderReferrer_followsTheLeadersBinding` (the leader's own deposits share with the leader referrer
until the binding's end, a depositor's never). New: `Referrals.test_deposit_leadersOwnEntryFee_leaderReferrerGetsTheShare`
(25% of the leader's own entry fee, from the router's binding and, once the router's terms ran that binding out while
`leaderReferrerUntil` stands, from the vault's leader referrer; a depositor's fee right after: nothing),
`test_distribute_holderWithoutAReferrer_platformKeepsItsWholePart` (after a stop, in USDC: nothing reaches the
router). `test_createVault_leaderCodeSplitsTheCreationFee` and `ReferralTerms.test_tradeFee_referrerShareAsShares_whileTheBindingLasts`
assert the 25% of the creation fee and of the trading fee's shares. `invariant/VaultInvariants._referrerFor` (the
campaign's model of whom a fee is shared with) applies the leader-only fallback; `attack/TradeFeeDrain` reads the
trading fee's share from the test base (25%, was a hard-coded 30%). All six changed or new assertions on the rule fail
on the code before it.

Interface changes: none (`npm run contracts:sync` run twice, identical; natspec regenerated). Storage: unchanged.
Sizes: OpenVault 24,206 B (370 B left, unchanged), OpenVaultQueue 24,193 B (was 24,134: R9-1's owner check and the
leader check in `_referrerFor`; 383 B left, was 442), OpenVaultHolders 21,506 B (was 21,479: the same check), the
others unchanged.

Checks: `forge fmt --check`; the default and `FOUNDRY_PROFILE=ci` suites (578 tests each); the ci
`StrictRandomInvariantTest` campaign on the seeds 0x1, 0xdead and 0x19fb1edc…dd83; web `tsc --noEmit`, `vitest run`,
`eslint`, `prettier --check` on the changed files and `design:check` clean.

### Model A (2026-12-30): one asset function, a fixed closing charge, no holds

History: the fixed closing charge was replaced by swing pricing and then by pay at fulfilment (below); the one asset
function stays.

Design: `SIMPLIFY_ACCOUNTING.md` (§3 the model and its invariants I1–I6, §4.1 Model A, §6 `VaultMath`). Commit `afa74f1`
is the contract rewrite; the test rewrite, the review-10 PoCs under Model A and the golden vectors follow it.

**What was removed, and why.** The accounting was three stacked models: live pricing, a hold of the worst closing
cost measured afterwards from block-start balances (no fill data, knowledge W5), and the freezes that made the
measurement trustworthy. The second and third existed only to refund a leaver the difference between a conservative
charge and the real cost, and were where the last seven passes and most of the outside review's findings lived (D1–D8
in the design). Gone from `src` (15 files, +1,373 / −1,597 lines since `115cfbf`): `CloseCost` and `_closeCost`,
`totalHeld`, `_settleCost` / `_settleOpen` / `_settleHolds`, `_holdCursor`, `_measuring`, `_landedThrough`,
`closeSends`, `lastOrderBlock`, `lastCloseBlock`, the measuring branches of `CoreOrders.closeRound`
(`positionsHash`, `expected`), `CoreValuation.recordBase` / `roundCost` / `cashParts`, retry rounds and their growth
(`_roundSent`, `closeFor`, `closeRetryDelay`, `closeSlippageCapBps`, the vault's `closeSlippageBps`), `_orderNav`,
`_closedInRound` / `_restClosedInRound`, `quotePrices`' third formula, the `CloseCostSettled` event. Storage slots no
longer written: `closeSlippageBps`, `lastOrderBlock`, `lastCloseBlock`, `closeSends`, `totalHeld`, `_measuring`,
`_landedThrough`, `_holdCursor` and the mappings `_closeCost`, `_closedInRound`, `_restClosedInRound`, `_roundSent`
(a new implementation and factory: the layout is not kept). Tests deleted with the layer (17 files):
`audit/H6_CloseCostStaleBaseline`, `audit/H7_CloseCostVoided`, `review/ReviewWorstCase`, `review2/R2_Fixes`,
`R2_H3Residual`, `R2_RetryRightAfterRound`, `R2_SocializedSlippage`, `review3/R3_StopInsideMeasuredRound`,
`review5/R5_SpotShortfallGrowth`, `review6/R6_RetryGrowthMultiplies`, `review7/R7_AgentSplitGrowth`,
`R7_GrowthRotation`, `review8/R8_CampaignRepro`, `R8_UnseenDepositSizing`, `review9/R9_AgentGrowthPreempted`,
`R9_AgentRoundSent`, `R9_OrderNavLateCredit`, `R9_RotationMirror`; the other 55 test files are rewritten to the model.

**The model** (every formula in `src/libraries/VaultMath.sol`, golden vectors in `vectors/vault-math.json` from
`test/vectors/VaultMathVectors.t.sol`, mirrored in `web/lib/vaults/math.ts` and checked against the vectors):

| | Formula | Where |
|---|---|---|
| A | `E − R − O + T + C` (EVM USDC − unclaimed payouts and distribution set-asides − unpaid withdrawals + USDC in transit to HyperCore + the HyperCore account at the mark) | `VaultMath.assets` 65–67; read once per call by `CoreValuation.read` → `OpenVaultBase._assetsOf` |
| P_out | `(A − G⁻ − U) / S`, 0 when nothing is left at that side (`VaultInsolvent`) | `exitValue` 71–74, `price` 82–84 |
| P_in | `(A + G⁺) / S` | `entryValue` 77–79 |
| deposit | platform fee `x·ppm`; entry fee `e·(x − platform)`; shares `(net − e) · S / (A + G⁺ + e)` | `mint` 104–114 |
| performance fee | `shares · (P_out − entry) · feeBps / (P_out · BPS)` on a gain, none for the leader and the platform; held by the vault until the resolution | `perfFeeShares` 129–136, split `referralSplit` 141–150 |
| closing charge | `N_b` = the leaver's share `b/S` of every position and token (whole size units; slices under 10 USD charged, not sent); `charge = min((band + takerFeeBps + closeFeeBps) · N_b, gross)`; `paid = b·P_out − charge` | `closeNotional` 160–183, `exit` 189–197 |
| resolution | `f = filled / sent` (read from the positions: `filledOf` 218–221, `CoreOrders.filled`); keeps `paid·f`, `burned·f`, `fee·f`; returns the rest uncharged; nothing sent → full | `resolve` 202–214, `OpenVaultBase._resolve` / `_finish` |
| transit | one account `pendingToCore`, one settle point `_settleAt`; `_deployIdle` once per window and nothing under 10 USDC | `OpenVaultBase._settleAt`, `_deployIdle` |
| trading fee | `fee = min(notional, cap) · rate · L / (BPS · S)`, shares at P_out rounded up | `tradeFee` 247–263 |
| distribution | round `idle / S`; payout `shares · (pps − last)`; fee `feeBps · shares · (pps − max(last, entry))`, at most the payout | `distributionRound` 296–303, `distributionPayout` 308–320 |
| drawdown | checkpoint at P_out, sighting at P_in; `belowDrawdown` 329–333 | `OpenVaultStop`, `OpenVaultBase._sync` |

Four one-line rules: `withdraw` waits (`NotReady`) while a strict round is partly out (`_walk.id != 0`); closes go
out in request order, one withdrawal's at a time (a request is accepted at once, its round waits for the one ahead
to resolve, MA-2); `_deployIdle` sends at most once per credit window and nothing under 10 USDC; the distribution's
fee is one formula on the payout, never above it. Also carried: the drawdown checkpoint at the exit side with sightings at the entry
side (#15), `quotePrices` before activation (#21), the minimum deposit = `minWithdrawal` (#23), R10-2, R10-12b,
R10-14. Interface: `withdraw(shares, minAssets, maxSlippageBps, markets)` (band 10–500 bps, `SlippageOutOfBounds`),
`processWithdrawal(id)`, `Withdrawn(id, user, shares, assets, closeNotional, closeFee = charge, price)`,
`PositionsReduced(id, caller, closedNotional, done)`, new `WithdrawalResolved(id, owner, filledBps, assets,
sharesReturned, reason)` and `DistributionFeePaid(holder, leaderAssets, platformAssets)`; gone: `CloseCostSettled`,
`closeFor`, `closeCost()`, `measuring()`, `closedInRound()`; `openRound()` shows the strict round partly out.
`FeeRouter.redeemVaultShares` takes the band; `VaultAccount` clears `pendingTarget` (R10-14): both FeeRouter and
VaultAccountFactory are redeployed with the factory (`docs/DEPLOY.md`).

**Invariants I1–I6 and where each is checked** (`test/invariant/`): I1 conservation: `VaultInvariants`
`_navIsConserved` (the NAV ghost: deposits, payouts, fills, resolutions), `_totalOwedMatchesUnpaid`,
`_supplyIsAccountedFor` (the vault holds only fee shares pending a resolution), `StrictRandomHandler` "conservation in
a call" / "across a block", `_checkLedger` (O = Σ unpaid records, cumPaid = payments + cancelled, `pendingWithdrawals`);
I2 leaver bound: `_noDilutionNoOverpayment` (`overpaid`: never more than the shares at the mark; `resolutionMismatch`:
a resolution keeps the filled part and returns the rest), StrictRandom "withdrawal: assets + charge != shares x
price", "closing charge != band + fees on the share", "resolution kept other than the filled part", "resolution off
the sim fills" (the contract's reading of the fills against the simulator's, when nothing else moved that market);
I3 stayer bound: `diluted` (the price for the stayers never falls, but by a resolution's give-back of the request's
own gift) and `priceMovedByEntryOrExit` (rises by no more than what leavers and entrants left), StrictRandom "price
fell for stayers", "a deposit got shares below the mark price"; I4 liveness: `afterInvariant` (`settleAll` pays every
withdrawal; `totalOwed == 0`), StrictRandom "liveness: a withdrawal is stuck", `_checkProcessed` (a round not out gets
its chunk from any processing, a due one is resolved); I5 stop pays all: `_emergencyIsFinal`, the distribution drive
(`distributionDone`, "liveness: holder unpaid / USDC undistributed"); I6 gaming bound: `_performanceFeeOnlyOnNewProfit`
(fee shares only on the holder's own gain, moved to the leader and the platform at the resolution, the referrer's
part), `attack/*`, `audit/H11_MarkPushSharePrice` (a pushed mark gains a leaver or an entrant nothing).

**The campaigns under Model A.** The checks that encoded the removed layer were rewritten, each after replaying the
sequence the campaign failed on (kept in `VaultInvariantRegressions.t.sol`): the fee's shares reach the FeeRouter at
the resolution, not the request (the handler's record of the router's balance moved there; a bp of the shares held
is the slack on a partly filled resolution's split; the hold check counts shares released by the same call's other
resolutions); a resolution may cancel part of the amount owed (`settledAssets` follows it) and gives the stayers the
request's gift back (the `diluted` check allows exactly that fall, `drop`); the closes' fills move the NAV like a
trade; payment waits for an unresolved withdrawal ahead; the random campaign weights a round's slices as the contract
sized them (the worse of mark and oracle) and treats an order that landed late on one of its markets, or a gift of a
token it sells, as unattributable (W5). New handler actions: a withdrawal whose closes find no bid (cancelled, shares
back) and one partly filled by the key's own sell in the same block. The 17 rules of `VaultInvariants` run as one
campaign (`invariant_vaultRules`, each rule's message kept); the liveness drives jump the credit windows instead of
stepping blocks; the shrinker is bounded (`shrink_run_limit` 256). Mutation check: with the fix of `f659975` undone
(`processWithdrawal` sending only the named id's round) `StrictRandomRegressions.test_fixed_processingAnyIdSendsTheHeadsWaitingRound`
fails at once and the random campaign fails in its first default run ("a round not out got no chunk from
processing", step 63); with a leaver priced at the mark instead of the worse side (`exitValue` without `G⁻`) the random
campaign fails in its first default run too (after 494 s of bounded shrinking; the message it stops on is the
processing check, "a round not out got no chunk from processing", step 148, not a price check: noted, the trace
not pulled); a deposit's shares priced without the entry fee in the vault (`mint` over
`entryAssets` alone) is not caught by either campaign: the entrant then pays no more than their shares are worth at the
mark (no dilution) and the stayers gain less than the fee, which no check bounds from below (noted, not a safety rule).

**Found by the campaigns under Model A.**

| # | Finding | Status |
|---|---|---|
| MA-1 | `processWithdrawal(id)` sent only `id`'s own round or the one partly out: a strict vault past 8 assets with two withdrawals waiting could leave the head's round unsent while nothing behind it is paid (I4) | fixed, `f659975`: any call sends the round partly out, else the head's waiting round, else the named one's |
| MA-2 | Fills are read from the positions (W5): with two or more withdrawals' rounds out on one market before the first resolves, each later round's fill makes the earlier one read as filled in full; the vault paid two leavers for one fill and the third was owed more than the account could free (I2, I4; ci seed 0x19fb…, `VaultInvariants`, three leavers on HYPE) | **fixed (owner decision: requests at once, closes in order)**: `withdraw` still accepts every request at once (shares burned, charge fixed), but a withdrawal's closing round goes out only when no earlier withdrawal is unresolved (`OpenVaultQueue._payOrClose`: `_payInOrder` first, then `_sendRound` if `_nextRound() == id`; `_nextRound` is the lowest unresolved id from `payHead`); a waiting round is sent by the next `processWithdrawal` or `withdraw` once the one ahead has resolved (`processWithdrawal`: `open = _walk.id != 0 ? _walk.id − 1 : _nextRound()`); an Agent-mode request's market list is kept for that call (`_queuedMarkets`). One withdrawal's closes out and unread at a time, so fills are never read across rounds. No timers, no retry rounds. `VaultInvariantRegressions.test_closesInOrder_threeLeaversOnOneMarket` (three requests accepted back to back, at most one round out, each paid once) |
| MA-4 | A resolved withdrawal the vault cannot pay: the leaver's closes freed the USDC on HyperCore after the withdraw call's own funds request, a deposit resolved the withdrawal without asking HyperCore for it, and the key then used that free margin for a new position (ci seed 0xbeef, 36,029 USDC owed at the end of the drive; also the coordinator's 0x1 run). Model A has no retry rounds, so nothing re-closes; the overdue stop (WITHDRAWAL_GRACE) is the backstop the design names (§4.1, ARCHITECTURE §3) | contract, two parts. (1) The single order gate of a strict vault (`OpenVaultOps.placeOrder` → `_requireQueueCovered` → `CoreValuation.requireQueueCovered`): an opening order is refused (`QueueOwed(missing)`) while the USDC unpaid withdrawals still need beyond HyperEVM (`totalOwed − cash`) plus the order's own margin (notional over the market's leverage; a token buy its whole notional) exceeds the free USDC on HyperCore (spot USDC not held + withdrawable margin). (As first written the gate waived the block of a funds request and counted only the block's own opening orders; review 11 R11-2 removed the waiver, review 12 R12-5 counts the credit window's opening orders until the positions show them). Closing orders are never refused for it; no open can consume owed USDC, whichever call resolved the withdrawal or none yet. Bound: orders of one block are checked against the same reading (each at most the order cap). (2) Every path that resolves a withdrawal asks HyperCore for the queue's USDC in the same call: `withdraw` and `processWithdrawal` (already), `_deposit` (new: `_requestFunds(totalOwed, false)` after paying, before `_deployIdle`: the main account's free USDC, without the HIP-3 dex sweep, so a deposit stays within a small block), `distribute` after a stop (already); so the freed USDC is on HyperEVM a block after the first call of any kind. An Agent-mode key trades on HyperCore directly and has no gate (API vault = trust): there (2) narrows the window to one block, and a key that trades inside it leaves the claim to the overdue stop, the backstop the design names. The campaign's liveness drive encoded the old retry rounds (every record paid by processing alone); it now ends with the model's backstop: with the grace over, anyone stops the vault for the oldest unpaid withdrawal (`VaultHandler._settleAll`; a withdrawal owed yet not overdue-stoppable is a failure, `stuckNotOverdue`) and the distribution pays the queue and every holder. `test_leaderUsesFreedMargin_depositPullsTheQueuesUsdcFirst`; `QueueOwed.t.sol`: opening orders at the cap, a block apart, stop with `QueueOwed` before the free margin falls under the queue's need (no exposure cap, so the gate alone holds), a reduce-only order passes; the resolution by a deposit and by another leaver's withdrawal each ask HyperCore for the queue's USDC |
| R11-1 (review 11, High) | An Agent-mode request whose round waits stored its market list unchecked: an unsorted list made every later `processWithdrawal` revert `MarketsNotSorted` in `_sendRound`, a 4,000-entry sorted list could not be sent in any block, and the overdue stop needs a resolved withdrawal (`review11/R11_AgentQueueDoS`) | **fixed**: `OpenVaultQueue._checkMarkets` at the request (Agent mode): at most `MAX_WITHDRAW_MARKETS` = 12 (`TooMany`; 12 markets 2.06M of the 2.5M budget, 16 would be 2.52M, `R10_AgentWithdrawGas`), strictly sorted (`MarketsNotSorted`), each a perp HyperCore knows and no spot pair (`MarketNotAllowed`); `_sendRound` no longer checks a kept list, and a perp without a position closes nothing. `processWithdrawal` cannot be stopped by any one request's calldata. The site sends at most the contract's cap. PoCs flipped: `test_fixed_R11_1_unsortedList_refusedAtTheRequest_queueMoves`, `test_fixed_R11_1_hugeList_refusedAtTheRequest` |
| #71 (GitHub, outside) | `VaultAccount.investPending` (anyone) swept the whole withdrawable to `pendingTarget`, with no amount and no expiry; R10-14 cleared the target on `collect`/`withdraw` only | **fixed**: the first deposit queues its amount (`pendingAmount`, HyperCore's account fee off; `setPending(target, usd)` from the factory), `investPending` puts in `min(pendingAmount, free)` and clears both, the owner's `cancelPending()` drops it (the USDC stays free for `collect`), the R10-14 clears stay. New VaultAccountFactory (its implementation is immutable): already in the deploy kit. `VaultAccount.t.sol`: later USDC not swept, cancel, a non-owner cannot cancel; `R10_Misc.test_fixed_finding14` |
| MA-3 | A cancelled part mints the leaver's shares back; a deposit sized against the lower supply in between, or the leader's own exit, then leaves the leader under `minLeaderShareBps` (bounded by the cancelled shares; the deposit check `L·BPS ≥ (S + minted)·m` cannot see them) | **fixed**: `pendingBurned` (one slot, `OpenVaultBase`; += in `_record`, −= in `_finish`) counts the burned shares of unresolved withdrawals on the supply's side of the deposit check (`OpenVaultHolders._deposit`: `L·BPS ≥ (S + minted + pendingBurned)·m`) and of the leader's exit (`OpenVaultBase._update`: `L·BPS ≥ (S + pendingBurned)·m`); the site's `depositCap` / `leaderWithdrawCap` mirror it. `test_pendingBurnedKeepsTheLeaderShare_leaderExitBehindACancelledPart` |

**Outside findings 1–23 under Model A** (the tenth pass's table has the PoCs; `test/review10/R10_ModelA.t.sol` holds the
Model A versions):

| # | Finding | Under Model A |
|---|---|---|
| 1 | Distribution locks after a stop (fee one unit over gross) | fixed: `distributionPayout` caps the fee at the payout (R10-1 carried as the formula; `R10_DistributeFeeUnderflow`) |
| 2 | Stopped vault with money in a Hyperliquid vault | fixed: `_exitVault` leaves max(0.1%, 6 USDC) (R10-2; `R10_CoreVaultExit`); residual: what stays is under the exchange minimum and remains in the vault |
| 3 | Retry rounds not charged to the leaver | gone by construction: no retry rounds; one attempt at the leaver's own band, cancelled if unfilled (`R10_ModelA.test_finding3`) |
| 4 | Next leaver pays the previous leaver's cost | gone: no hold; the charge is fixed at the request (`test_findings4to7`) |
| 5 | Depositor overpays while a withdrawal is unsettled | gone: nothing unsettled sits in the price |
| 6 | VaultAccountFactory holds 0 HYPE | operational: fund it at the deploy (`docs/DEPLOY.md`) |
| 7 | Unsettled withdrawal reads as a drawdown | gone: no hold in the price |
| 8 | Mark-oracle gap taken twice | once: in P_out; the charge is independent of the fill (`test_finding8`) |
| 9 | Leaver priced before an earlier round is out | gone: `withdraw` waits while a round is partly out (`test_finding9`); MA-2 is the remaining case (rounds out and unresolved) |
| 10 | Unmeasured keep at half | gone: nothing is measured |
| 11 | Slices under 10 USD skipped | **charged now**: every slice is in the charge, those under 10 USD are not sent and stay with the stayers, paid for as if closed (`test_finding11`); residual: at most 10 USD per market per exit stays open |
| 12 | A call that closes nothing delays the next round | gone: no retry; strangers' calls only resolve or pay (`test_finding12`) |
| 12b | Griefer lists every market first | gone with the round marks; Agent-mode lists are sorted (R10-12b) |
| 13 | Tiny deposits keep USDC in flight | fixed: `_deployIdle` sends nothing under 10 USDC and once per window (R10-13; `test_finding13`) |
| 14 | VaultAccount keeps the old target | fixed: `withdraw` and `collect` clear `pendingTarget` (R10-14; new VaultAccountFactory); residual: accounts of the old factory keep the old code |
| 15 | One-block mark spike at the daily checkpoint | fixed: the checkpoint is taken at P_out, sightings at P_in (`R10_Misc.test_fixed_finding15`) |
| 16 | Close fee grows with leverage | by design; the site shows the charge in USD before signing |
| 17 | API share price follows the mark | accepted (OD-5) |
| 18 | Fee splitting | rounding of one unit per part; the slices' part is finding 11 |
| 19 | Site lists every market in one Agent withdrawal | site: the ten largest positions, sorted (`AGENT_WITHDRAW_MARKETS`, 1.78M gas; `R10_AgentWithdrawGas`) |
| 20 | A leader first in every block holds back payouts | gone: no measurement window |
| 21 | `quotePrices` before activation | fixed: the quote is the activation price (`test_fixed_finding21`) |
| 22 | `PerformanceFeeTaken` carries USDC after a stop | fixed: `DistributionFeePaid` in USDC; `PerformanceFeeTaken` is shares only (`test_fixed_finding22`) |
| 23 | Dust holders lengthen every round | fixed: the minimum deposit is `minWithdrawal` (`test_fixed_finding23`) |

Sizes (`forge build --sizes`, runtime bytes, before → after): OpenVault 24,206 → 23,770; OpenVaultQueue 24,193 →
20,913; OpenVaultHolders 21,506 → 22,813; OpenVaultOps 23,103 → 23,714; OpenVaultStop 21,588 → 22,245; CoreOrders
15,319 → 14,084; CoreValuation 12,558 → 11,776; VaultMath (new) 4,365; VaultFactory 17,396 → 16,392; FeeRouter 1,851
→ 1,892; VaultAccount 8,003 → 8,035; the others unchanged. Everything under 24,576 (OpenVault has 806 B left).

Campaign timings (this machine): the default suite, 84 files and 535 tests, in 9–14 s of test time (about 35 s with
the build); the ci `StrictRandomInvariantTest` campaign (128 runs × 60 calls, the liveness drive at the end of each)
in 40–90 s per seed, `VaultInvariantTest` in 1–7 s per seed; before the merge and the jumped drive the StrictRandom
seed 0x19fb…dd83 was still shrinking a failure after 80 minutes and was cut. One check of the random campaign judged a
processing call by the head of the queue after it (a head the call paid left the next one's round for the next call):
judged by the head before the call now.

Checks, after MA-2 and MA-3: `forge fmt --check`; `forge build --sizes` (OpenVault 23,810 B, OpenVaultQueue 21,536,
OpenVaultHolders 22,880, OpenVaultOps 23,754, OpenVaultStop 22,273, the libraries as above; all under 24,576); the
default suite (538 tests); the ci campaigns on the six seeds 0x1, 0x3, 0x77, 0xdead, 0xbeef and 0x19fb…dd83:
`StrictRandomInvariantTest` passes on all six; `VaultInvariantTest` passes on all six in the final run. Before that
run, one run of seed 0xbeef on the same code failed its liveness drive with 54,072 USDC still owed after 60 runs; four
re-runs of the same seed then passed, each with 128 runs and 49 reverts. That failure is not explained and is left
open as a possible non-deterministic path; CI keeps the failure file if it recurs. Mutation check for MA-2: with the
ordering undone (`_payOrClose` sending every round at once) the regression
`test_closesInOrder_threeLeaversOnOneMarket` fails ("at most one withdrawal's closes out and unread: 3 > 1") and the
ci vault campaign fails on seed 0x1 ("a withdrawal is stuck", run 116). Web `tsc`, `eslint`, `prettier --check`,
`design:check`, `next build --webpack` clean; `vitest` 758 of 758 (the 18 cases of
`components/CreateVaultForm/useCreateVault.test.ts` picked the `createVault` overload by name and got the
two-argument one once solc listed it first; they pick the three-argument one the hook calls); `npm run
contracts:sync` twice, identical; the slop checker on the changed copy (hits: "leverage", a domain word, kept).

### Review 11 (2026-12-30): outside review of Model A at `f577285`

PoCs in `contracts/test/review11/` (cherry-picked as `adebc14`; each flipped into a regression that asserts the fix,
`test_fixed_R11_*`). Also GitHub issue #71 (an outside reporter).

| # | Finding | Fix (file) | Regression |
|---|---|---|---|
| R11-1 High | An Agent-mode request whose round waits stored its market list unchecked: an unsorted list made every later `processWithdrawal` revert in `_sendRound`, a 4,000-entry list could not be sent in any block, and the overdue stop needs a resolved withdrawal | `OpenVaultQueue._checkMarkets` at the request: at most `MAX_WITHDRAW_MARKETS` = 10 (`Constants.sol`; 10 markets 2.30M of the 2.5M budget with the slice's reference and the list's check, `R10_AgentWithdrawGas`), strictly sorted, each a perp HyperCore knows, no spot pair; `_sendRound` checks nothing of a kept list; the site caps at the contract's constant | `R11_AgentQueueDoS.test_fixed_R11_1_*` |
| R11-2 Medium | The `QueueOwed` gate read one block-start state per order (twenty orders at the cap in one block passed together) and skipped the check in the block of any funds request (`withdrawFromCore(1)`) | `OpenVaultOps._requireQueueCovered`: the block's opening orders add their margins (`openMarginInBlock`, `openMarginBlock`) against one reading (`CoreValuation.requireQueueCovered(…, marginBefore)`); no same-block skip at all: what a request takes off HyperCore is the queue's own, so it cancels out of `free ≥ missing + margins` (`lastFundsRequestAmount` recorded, not needed by the rule) | `R11_QueueOwedBypass.test_fixed_R11_2_*`, `QueueOwed.t.sol` |
| R11-3 Medium | A 10 USDC deposit every credit window in a falling market kept `pendingToCore` unseen, and `placeOrder` waited on it for every order: the leader could not cut a position nine blocks in ten | `OpenVaultOps.placeOrder`: an order that only closes (reduce-only perp, token sale) settles the transit account but never waits on it (`_settleAt`); opening orders keep `_settled` (`NotReady`); deposits and withdrawals wait as designed | `R11_InFlightGrief.test_fixed_R11_3_*` |
| R11-5 High | Fills are read from the positions (W5): a leader's reduce-only sale inside the window made an unfilled close read as filled (the leaver paid the pre-crash price, the stayers the crash), a buy-back made a filled close read as unfilled (shares back uncharged, the vault paid the round trip) | (1) all vaults: each slice keeps the reference its band was taken from (`Slice.ref`, `CLOSE_BUY_KEY`); at the resolution a perp whose reference now (the worse side for the close) is outside the leaver's band from it counts as unfilled whatever the position shows (`CoreOrders.filled(sent, bandBps)`, `_inBand`); (2) strict vaults: the leader's orders on a market whose close is out and unread are refused, `MarketBusy(asset)` (`OpenVaultOps._requireMarketFree` → `CoreOrders.isBusy`), for the credit window; other markets stay free; (3) Agent mode: (1) only, the key trades on HyperCore directly (API vault = trust): a key's sale inside the window on a market still within the band is read as the close's fill — residual, documented. **Superseded by review 12**: (1) cancelled honest fills (R12-3) and (2) blocked the leader's reducing orders and was griefable (R12-1); both replaced by recorded leader orders, below | `R11_FillReadFromPositions.test_fixed_R11_5a_*`, `test_fixed_R11_5b_*` (rewritten for review 12) |
| R11-4 / attacks that held | `R11_Held.t.sol`: the leaver as their own counterparty at the band's edge, the churn round trip, dust slices, processing an old id | no change; kept as passing tests |
| Info (i) | `VaultMath.tradeFee`'s free floor ignored the shares of unresolved withdrawals | `tradeFee(…, supply, pendingBurned, …)`: the floor is on `supply + pendingBurned`, as the deposit and exit checks; vectors and the TS mirror follow | `VaultMathVectors`, `math.vectors.test.ts` |
| Info (ii) | An Agent-mode request with an empty or useless list while perps are open resolved in full at once with `tried` false: paid from free USDC only and never able to reach the overdue stop | `_payOrClose`: such a request is refused (`NothingToClose`) — the simpler safe rule (marking it tried would let a request that closes nothing stop a healthy vault); the site always lists; `FeeRouter.redeemVaultShares` takes the markets. **Narrowed by review 12 (R12-2)**: refused only for a list that holds no position; a list whose every slice is under the 10 USD minimum resolves at once with `tried` set | `OutsiderAttacks.test_fixed_withdrawWithNoMarkets_*`, `R12_AgentNothingToCloseTrap` |
| Info (iii) | HLP's lock-up: equity a vault has in a HyperCore vault is not free USDC until the lock ends; the stop's exit and the queue's requests wait on it | documented: `gitbook/leaders/create-a-vault.md`, `gitbook/security/risks.md` (keep a buffer) | — |
| #71 (GitHub) | `VaultAccount.investPending` swept the whole withdrawable | `pendingAmount`, `investPending` = min(queued, free), `cancelPending` (owner), R10-14 clears kept; new VaultAccountFactory (deploy kit) | `VaultAccount.t.sol` |

Doc claims corrected with this pass (the reviewer's list of overstated claims was not in the cherry-picked commit; these
are the ones the findings bear on): "no open can consume owed USDC" held per order, not per block, and not in the block
of a funds request (R11-2; now per block, no skip); "`processWithdrawal` cannot be stopped by any one withdrawal's
calldata" was false for a kept Agent list (R11-1; now checked at the request); "fills are never read across rounds"
said nothing about the leader's own orders on the round's market (R11-5; strict: refused for the window; Agent:
residual); "every call that prices shares runs `_settled` first" now excludes closing orders (R11-3).
MA-4's "the overdue stop stays the backstop" is unchanged.

Sizes after review 11 (runtime B): OpenVault 23,927 (649 left), OpenVaultOps 24,361 (215 left: the busy-market
check lives in CoreOrders for it), OpenVaultQueue 22,432, OpenVaultHolders 22,989, OpenVaultStop 22,354; CoreOrders
15,051, CoreValuation 12,477, VaultMath 4,387, FeeRouter 1,954, VaultAccount 8,454. All under 24,576. Gas: a slice
stays one storage slot (the perp's reference replaces its notional, which is part × ref / unit; the size decimals ride
in the key), so a strict round's send and its resolution cost what they did; the campaign's 3M chain-gas check holds
on every seed.

### Review 12 (2026-12-30): second outside review, at `2078e6d`

PoCs in `contracts/test/review12/` (cherry-picked as `1ae7be3`; each flipped into a regression, `test_fixed_R12_*`).
The owner replaced the review-11 R11-5 patches (a band check on every slice, `MarketBusy`) with **recorded leader
orders**.

**How a withdrawal's close is now read** (`CoreOrders.filled`; `Slice.key` carries LEADER_TOUCHED_KEY, set by
`CoreOrders.noteLeaderOrder` from `OpenVaultOps.placeOrder` for any leader order, perp or spot, buy or sell, on a market
whose close is out and not read yet):

| Slice | Reading | Why |
|---|---|---|
| strict, leader left the market alone | the position's (balance's) fall since the send, up to the slice; no band check | only the close could have moved it (a liquidation apart); an honest fill followed by a move is paid (R12-3) |
| strict, leader ordered on the market in the window | the band alone: the reference at the read (the worse side for the close, as it was banded) within the leaver's band of the send's reference → the whole slice; outside → nothing | the leader's order and the leaver's IOC were both outstanding on HyperCore and the precompiles show one position, so which filled is **undecidable**: the fall could be the leader's sale (the leaver's IOC unfilled) or the leaver's fill hidden by the leader's buy. The band is the one reading the leader cannot move (the leader's orders are banded by the vault's `priceBandBps`, the oracle is HyperCore's). Cost of the rule: when the market held but the leaver's IOC did not fill (a thin book), the leaver is paid as if closed and the slice stays with the stayers, as a dust slice does; when the leader sold into the window, what the sale cost against the leaver's reference falls on the stayers, within the vault's price band on the slice — the leader's own act, with no profit to the leader (R12-4's PoC, kept as a regression with that bound) |
| Agent mode | the fall up to the slice, gated by the band at the read | the key trades on HyperCore directly and nothing is recorded; the reference at the first read after landing is the one the contract has; a key's sale inside the window with the price in band reads as the close's fill — the trust residual of API vaults |

Why not "subtract the leader's recorded size from the fall": the leader's order is an IOC that may not have filled
(or a resting order that fills later), so its contribution to the fall is unknown; subtracting its full size would
read a leaver's real fill as nothing whenever the leader also sold (b), adding it would read the leader's sale as the
leaver's whenever the leaver's IOC did not fill (a). The band rule is the only reading that is independent of both.

| # | Finding | Fix (file) | Regression |
|---|---|---|---|
| R12-1 High | `MarketBusy` refused the leader's reduce-only orders; a depositor's back-to-back 15-share withdrawals kept a market busy in every block, for 0.1 USDC a cycle (free in a falling market: cancelled, uncharged) | `MarketBusy` removed (`IOpenVault`, `OpenVaultOps`, `CoreOrders.requireMarketFree`); the leader is never refused; `CoreOrders.noteLeaderOrder` records instead | `R12_MarketBusyBlocksClosing.test_fixed_R12_1_*` (the leader reduces in every block of 5 cycles; steady market: the griefer's rounds read by the band and paid; falling: cancelled) |
| R12-2 High | `NothingToClose` for an Agent-mode request whose every listed slice is under 10 USD (a 15 USD position locked a 21,000 USDC vault; a 100 USD remnant refused withdrawals under 10% of the vault) | `CoreOrders.closePerp` returns whether the vault holds the position; `_sendRound` sets `tried` when a listed position was reached (strict: the active set), so a dust-only round resolves at once in full and the overdue stop applies; `NothingToClose` only for a list that holds no position (the queued path cannot revert: such a round resolves at once with `tried` false, the owner's own list) | `R12_AgentNothingToCloseTrap.test_fixed_R12_2_*` |
| R12-3 High | The band check cancelled an honest fill after a 20 bps move: shares back uncharged, the position cut, the leaver requeued for a fraction of the charge | strict slices the leader left alone have no band check (table above) | `R12_BandCancelsHonestFill.test_fixed_R12_3_*` (paid as quoted) |
| R12-4 Medium | Spot sales had neither the gate nor the band: the leader's spot sale read as the leaver's fill | token slices carry the oracle reference (`Slice.ref`, wei decimals in the key) and are read like perps; `noteLeaderOrder` maps a spot pair's order to its token's slice | `R12_SpotUnguarded.test_fixed_R12_4_*` (untouched: cancelled when the sale did not fill; touched: read by the band, the stayers' loss within the price band on the slice) |
| R12-5 Medium | The `QueueOwed` gate restarted each block while fills land late (W5): the leader took the headroom in each block before the first order showed | `openMarginInBlock`/`openMarginBlock`/`openMarginBase`: the credit window's opening margins add up and count until the free USDC has fallen by them (`CoreValuation.requireQueueCovered(…, sum, base)`), like `recentOpen` | `R12_QueueOwedAcrossBlocks.test_fixed_R12_5_*` (the next blocks' orders refused until the first landed; the leaver paid) |
| R12-6 | The queued-list path had the same `NothingToClose` shape | same `tried` rule on `processWithdrawal`'s send | covered by R12-2's tests and the campaigns |
| R12-7 Info | `_nextRound` scanned from `payHead` on every call | `resolveHead` caches the lowest unresolved id (`OpenVaultBase._nextRound`) | — |

Claims corrected: `gitbook/security/risks.md` (the "busy market" bullet and the API-vault bullet), `OpenVaultOps`
comments (no order is refused for a settling close), SECURITY_REVIEW R11-5 (superseded), info (ii) (narrowed), MA-4
(the gate counts the window, not the block), ARCHITECTURE §4. The site's "Market busy" copy is gone with the error.

Sizes after review 12 (runtime B): OpenVault 23,959, OpenVaultOps 24,486 (90 B left), OpenVaultQueue 22,686,
OpenVaultHolders 23,078, OpenVaultStop 22,374; CoreOrders 15,668, CoreValuation 12,561. All under 24,576.

**Campaign model (`StrictRandomHandler`)**: `_checkFill` follows the contract's rule: a round's market the leader
ordered on through the vault after the round's own order went out (a later block, or later in the block) is
expected at the whole slice when the reference at the read is within the withdrawal's band of the send's reference,
else nothing; any other market at the simulator's fill. Unattributable, counted and not failed: a leader order or
the previous round's order sent before this round's that lands at or after it (`chaos` can hold an order past the
credit window, W5), a foreign fill, a token gift, a liquidation. Mutation check: with the recording ignored in
`CoreOrders.filled` (`touched = false`), `R11_FillReadFromPositions.test_fixed_R11_5a/5b` and
`R12_MarketBusyBlocksClosing.test_fixed_R12_1_fallingMarket_*` fail (3 of 14 review-11/12 regressions); the
remaining ones pass, as they should (untouched slices).

The first eight-seed run of this branch failed twice and both were the model, not the contracts: (a) seed
`0x19fb…` id 8: the handler took the previous round's late-landing orders (chaos) for nothing and read the
position's fall as the leaver's; now unattributable. (b) seed `0x42`: a last leaver (99.99% of the shares) whose
round left seven perp remnants under the 10 USD exchange minimum (14.25 USD notional together, 3.56 USDC margin);
the leaver is quoted the remnants' value (charged as if closed, the slices stay with the holders who remain, as
documented) and the vault is 1.35 USDC short of the quote with no order able to close anything. The design's
answer is the overdue stop: `settleStop` now, when USDC is owed after the pay rounds, requires that nothing an
order can close is left (every perp under 10 USD, every tracked token's whole lots under 10 USD, no HyperCore
vault) and the shortfall at most what HyperCore still holds, warps past WITHDRAWAL_GRACE and stops the vault on the
unpaid withdrawal as anyone can (`remnantStops` counts it; `liveness: no overdue stop` if it does not fire); any
other unpaid USDC is still "a withdrawal is stuck". Residual, for the owner: the last leavers of a vault bear the
margin that sub-minimum remnants lock, up to the stop and the distribution.

**Checks at the end of review 12**: `forge fmt --check` clean; default suite 564 passed, 0 failed (95 suites);
sizes above; `npm run contracts:sync` twice (idempotent); web `tsc`, `eslint`, `prettier --check`, `vitest` 759
passed, `design:check` within budgets, `next build --webpack` (the Turbopack build cannot resolve `next` through the
worktree's symlinked `node_modules`); privacy scan of the diff (one `0x9999…9999` test placeholder). The eight ci
seeds, each with `FOUNDRY_PROFILE=ci forge test --match-path 'test/invariant/{StrictRandomInvariants,VaultInvariants}.t.sol'
--match-test invariant_ --fuzz-seed <s>` from a clean `cache/invariant/failures`:

| Seed | `invariant_vaultRules` | `invariant_strictRandom` |
|---|---|---|
| 0x1 | PASS (runs: 128, calls: 7680, reverts: 14) | PASS (runs: 128, calls: 7680, reverts: 0) |
| 0x3 | PASS (runs: 128, calls: 7680, reverts: 24) | PASS (runs: 128, calls: 7680, reverts: 0) |
| 0x77 | PASS (runs: 128, calls: 7680, reverts: 30) | PASS (runs: 128, calls: 7680, reverts: 0) |
| 0xdead | PASS (runs: 128, calls: 7680, reverts: 9) | PASS (runs: 128, calls: 7680, reverts: 0) |
| 0xbeef | PASS (runs: 128, calls: 7680, reverts: 26) | PASS (runs: 128, calls: 7680, reverts: 0) |
| 0x19fb1edc…22dd83 | PASS (runs: 128, calls: 7680, reverts: 18) | PASS (runs: 128, calls: 7680, reverts: 0) |
| 0x42 | PASS (runs: 128, calls: 7680, reverts: 108) | PASS (runs: 128, calls: 7680, reverts: 0) |
| 0x1234 | PASS (runs: 128, calls: 7680, reverts: 38) | PASS (runs: 128, calls: 7680, reverts: 0) |

### Swing pricing (2026-12-31): the owner's decision after review 13

History: swing pricing's fixed amount and closing charge were replaced by pay at fulfilment (below).

Three outside reviews (11, 12, 13) found holes in the same place: whose order reduced the position while a
withdrawal's closes were out. Review 11 read fills from the positions (R11-5) and patched the leader's orders out of
the window (`MarketBusy`); review 12 recorded the leader's orders on the slice and let the band decide the touched
ones (R12-1..R12-7); review 13 showed the leader can still choose, after the fact, whether a leaver's honest fill is
paid or cancelled (R13-1, a free reduce-only GTC flips a touched slice out of band), can pay an unfilled slice at the
old price after a recovery (R13-2), and that an order ahead of the request in the same block is never recorded
(R13-3). The class cannot be closed by attribution: the precompiles show one position and HyperCore does not say
which order moved it. The owner replaced the mechanism.

**What was removed** (and why): the fill reading (`CoreOrders.filled`, `VaultMath.filledOf`), the resolution
(`VaultMath.resolve`, `Resolution`, `WithdrawalResolved`, partial and cancelled outcomes, the mint-back of burned and
fee shares), `pendingBurned` and its place in the minimum-share checks, `Slice` and its keys (`SPOT_KEY`,
`CLOSE_BUY_KEY`, `LEADER_TOUCHED_KEY`), `noteLeaderOrder`, the band check at the read, the leaver's own band
(`withdraw`'s `maxSlippageBps`, `MIN_/MAX_WITHDRAW_SLIPPAGE_BPS`, `SlippageOutOfBounds`), the stored per-withdrawal
round (`closeNum/closeDen`, `sentBlock`, `tried`, `resolved`, `feeShares`, `_slices`, `pendingWithdrawals`,
`_resolveCursor`, `resolveHead`), the closes-in-order rule (MA-2: it existed only so two rounds would not be read as
each other's; rounds now free cash for the queue as a whole and nothing orders them but the credit window), the
fee shares held by the vault until the resolution (paid at the request now), `distribute`'s cancellation of
unresolved withdrawals, and the site's Auto slippage, band presets and cancelled / partly filled / queued states.
Every payout now depends on the request alone.

**What stands**:

```
withdraw(shares, minAssets, markets)
  fee = perfFeeShares(shares, entry, P_out)        paid to the leader, the platform, the holder's referrer at once
  b = shares − fee                                 burned
  slice_m = (b / S) × notional_m                   every market m the vault holds (strict: the active set at the price
                                                   its close is banded from; Agent: the listed perps at their mark, the
                                                   rest of the perp notional at the default band; the tracked tokens)
  charge = Σ_m slice_m × (closeBps_m + takerFeeBps + closeFeeBps) / BPS, at most b × P_out      VaultMath.exit
  amount = b × P_out − charge                      fixed; totalOwed += amount; paid in request order from cash
closing round (any withdraw or processWithdrawal while the queue is short)
  shortfall = totalOwed − (cash + pendingToCore + free Core USDC)
  locked = C − free Core USDC                      what closing everything would free
  fraction = min(shortfall / locked, 1)            VaultMath.roundFraction
  reduce-only IOCs for `fraction` of every position and balance, each within closeBps_m; a slice under 10 USD grown
  to the minimum; strict: 8 orders per call (`openRound`); one round per coreCreditBlocks (`lastRoundBlock`)
```

`closeBps_m` is the platform's per-market parameter (`VaultFactory.setCloseBps`, `closeBps(asset)`, default
`tunables.closeBps` = 50 bps, bounds 10 – 500), set with the allowlist through the Safe. The owner's brief wrote the
fraction as `shortfall / accountValue`; the denominator used is the account value less its free USDC, since closing
every position frees exactly that (with no free USDC the two are the same): with `accountValue` alone a round at 50%
margin use freed half the shortfall and the queue converged over many rounds (seen in `QueueOwed.t.sol`: 12,834 of
14,260 USDC freed by the first round).

**Residual (the design's, not a bug)**: closing cost beyond the charge is borne by the holders who stay; closing cost
under it is theirs too. The band per market is the control: a thin book gets a wider band in the allowlist batch
(`closeBpsAssets` / `closeBpsValues`). What the campaigns measured (stock simulator fills at the mark, fees only;
reported, not forced): the Agent campaign logs the charges collected against the NAV fall over the rounds' landing
blocks; the strict campaign logs the charges collected against the simulator's cost of the rounds' orders against
their reference (slippage plus fee). Under swing pricing a leaver gets exactly the quoted amount, never more (I2), a
round that does not fill changes nothing (the next one closes again), and the leader's alt free option is gone:
`R13_SwingPricing` sends the review-13 touches (hindsight GTC, touch to pay, same-block order ahead of the request)
and the payout is the fixed amount in every case; `R11_Held`, `R11_AgentQueueDoS`, `R11_QueueOwedBypass`,
`R11_InFlightGrief`, `R12_AgentNothingToCloseTrap` (a dust-only request is accepted and paid), `R12_QueueOwedAcrossBlocks`
(the gate's window sums) are kept as regressions; the fill-attribution PoCs of reviews 11, 12 and 13 are deleted
(moot). Other residuals: a leaver whose share of a market is under 10 USD pays the charge on it while the round, if
one is needed, closes the minimum (the stayers' leverage drops by at most 10 USD per market per round); an Agent
withdrawal's list is the only thing the rounds reduce (a key holding positions off it leaves the queue to the
overdue stop; the key is trusted); the stop and its distribution are unchanged.

**Invariants** (I1–I6 as the campaigns check them now): conservation in a call and across blocks (`_post`,
`_checkLedger`, `navIsConserved`); a leaver gets exactly the quoted amount, never more (`paid + still owed == owed when
made`, `withdrawalsPaidExactlyAsSettled`); entry and exit do not lower the stayers' price (`price fell for stayers`,
`entryAndExitKeepSharePrice`), with the closing cost against the charge reported as a distribution, not forced; the
queue is paid or the overdue stop fires (`settleAll`, `afterInvariant`: nothing owed, or the stop and the
distribution done); emergency final (`emergencyIsFinal`); the performance fee only on new profit
(`performanceFeeOnlyOnNewProfit`, the fee shares checked in the withdraw call's own events now). New liveness check
(I8): a `processWithdrawal` while the queue is short and a round is due must send one (`_checkProcessed`).

**Mock fidelity** (review 13's remark): the stock simulator's margin summary (`lib/hyper-evm-lib`,
`CoreExecution._updateMarginSummary`) is `balance − entryNtl / leverage + notional / leverage`: the unrealised PnL
divided by the leverage, so its account value and withdrawable understate every price move by the leverage and jump
when a position closes and the whole PnL is realised. The knowledge base states the direction, not the formula:
M2 (the mark is "used for margining ... and computing unrealized pnl", so the account value moves with the mark);
the repo's own corrected mock (`SimHyperCore.hlSummary`, "balance plus the whole unrealised PnL") served only the
strict campaign. The submodule is upstream (hyperliquid-dev/hyper-evm-lib), so the fix lives in the repo's mock:
`test/mocks/HlAccountSim.sol` (`HlAccountHyperCore`, `HlSummaryPrecompile`, `HlWithdrawablePrecompile`), etched by
`VaultTestBase.setUp` for every test and campaign. Tests that changed with it: `R11_InFlightGrief` (the 10 USDC
deposit under a 0.1%-a-block drift now shows landed once the leader's closes have cut the position, so the
depositor's withdrawal goes through instead of waiting: the test accepts either), `ReviewActiveSet` (its own etch of
the spot-hold mock replaced by the account mock, so the precompiles keep answering), and the new `R13_SwingPricing`
(written on it). Everything else passed unchanged; the Agent campaign's rounds now land with HyperCore's arithmetic.

**Checks at the end**: `forge fmt --check` clean; default suite 552 passed, 0 failed (92 suites, campaigns
included at 32 × 40); sizes (runtime B): OpenVault 23,501, OpenVaultOps 24,246 (330 B left), OpenVaultQueue 20,828,
OpenVaultHolders 21,161, OpenVaultStop 22,337, VaultFactory 17,026; CoreOrders 12,593, CoreValuation 15,112,
VaultMath 3,073; `src` 6,445 → 6,124 lines (OpenVaultBase 1,032 → 940, OpenVaultQueue 222 → 185, CoreOrders 569 →
420, VaultMath 345 → 292, VaultTypes 311 → 277; CoreValuation 359 → 433 for the per-market quote, VaultFactory 524 →
552 for the closing bands). `npm run contracts:sync`; web `tsc`, `eslint`, `prettier --check`, `vitest` 741 passed,
`design:check`, `next build --webpack`. The eight ci seeds with `FOUNDRY_PROFILE=ci forge test --match-path
'test/invariant/{StrictRandomInvariants,VaultInvariants}.t.sol' --match-test invariant_ --fuzz-seed <s>` from a clean
`cache/invariant/failures`:

| Seed | `invariant_vaultRules` | `invariant_strictRandom` |
|---|---|---|
| 0x1 | PASS (runs: 128, calls: 7680, reverts: 31) | PASS (runs: 128, calls: 7680, reverts: 0) |
| 0x3 | PASS (runs: 128, calls: 7680, reverts: 87) | PASS (runs: 128, calls: 7680, reverts: 0) |
| 0x77 | PASS (runs: 128, calls: 7680, reverts: 2) | PASS (runs: 128, calls: 7680, reverts: 0) |
| 0xdead | PASS (runs: 128, calls: 7680, reverts: 50) | PASS (runs: 128, calls: 7680, reverts: 0) |
| 0xbeef | PASS (runs: 128, calls: 7680, reverts: 10) | PASS (runs: 128, calls: 7680, reverts: 0) |
| 0x19fb1edc…22dd83 | PASS (runs: 128, calls: 7680, reverts: 39) | PASS (runs: 128, calls: 7680, reverts: 0) |
| 0x42 | PASS (runs: 128, calls: 7680, reverts: 46) | PASS (runs: 128, calls: 7680, reverts: 0) |
| 0x1234 | PASS (runs: 128, calls: 7680, reverts: 75) | PASS (runs: 128, calls: 7680, reverts: 0) |

### Review 14 (2026-12-31)

Review 14 ran on `303c107` (swing pricing). Its PoCs are `test/review14/R14_AgentHeadList.t.sol` and
`test/review14/R14_CostGap.t.sol`; the owner's decisions and the fixes:

| # | Finding | Fix | Test |
|---|---|---|---|
| R14-1 (High) | **Agent mode: the closing rounds reduced only the perps the FIRST unpaid withdrawal listed, and the leaver picked that list.** `_checkMarkets` asked only that one listed perp hold a position. A small leaver listing a small held market made every round cut that market alone (to a 25 USD remnant in the PoC), was never paid, blocked everyone behind them (FIFO), and after WITHDRAWAL_GRACE anyone fired the overdue stop on a vault whose HYPE position could have paid the queue many times over. | Each round reduces the list of the call that sends it. `processWithdrawal(id, markets)` takes the list from its caller (anyone; the site lists the vault's open positions, largest first, `useCloseList`), checked as a withdrawal's list is (R11-1: at most 10, sorted, perps HyperCore knows); a withdrawal's own list serves its own call's round only, so `_marketsOf` is gone. When a round is due, a call whose list holds no position while the vault holds perps is refused (`NothingToClose`, `CoreValuation.perpNotional`): it would only spend the round's window. No completeness proof, no new machinery: a leaver's partial list cannot block others, since anyone sends the next round with a full list, and the overdue stop cannot be reached on a vault with closable positions while someone keeps sending rounds. | `R14_AgentHeadList.test_R14_1_anyonesFullListPaysTheQueue` (Alice lists TEST alone; anyone's rounds with HYPE and TEST pay her and Bob; TEST keeps over half its size; the stop reverts `EmergencyConditionNotMet` a day later), `test_R14_1_listWithoutPositionIsRefusedWhenARoundIsDue` |
| R14-2 (Low) | **The perps an Agent-mode list leaves out are charged the platform's default band, not their market's.** With HYPE at 500 bps, a leaver who lists only TEST pays 200 bps on her HYPE slice: 294 USDC less to the stayers on a 9,812 USDC slice. | Accepted as the API-vault residual (the key is trusted; the gap is bounded by `MAX_CLOSE_BPS` less the default, and anyone's round still closes the unlisted market for her). Documented here and in PARAMETERS. | `test_R14_2_unlistedSliceChargedDefaultBand_residual` (asserts the residual as it is) |
| R14-3 (Info) | A round's close that fills at the band edge is covered by the charge (measurement). | Unchanged. | `R14_CostGap.test_R14_3_bandEdgeFillIsCoveredByCharge` |
| R14-4 (Medium) | **A fall of the market between the request and the payment was the stayers'.** The claim was fixed at the request's price; when the landing block's book was past the band (no fill) and the market stayed down, the next round closed at the new price and the fixed claim was senior: Bob lost 1,486 USDC where his share of the fall was 850. | Every vault: the leaver is paid the lesser of the fixed amount and `shares × P_live − the same charge` at payment (`VaultMath.payout`; `Withdrawal.charge` stored; `_payInOrder(id, limit, price)`). `P_live` is the share price at the mark of the paying call (`withdraw` and `deposit` take it from their own walk, `processWithdrawal` reads `_priceAt(core)` once HyperEVM holds the head's fixed amount; the walk that prices an exit does not fit a small block beside a round's chunk, M9). Paid in the request's own call, nothing changes (`P_live ≥ P_out`). What the leaver does not get stays with the holders; the claim counts as settled in full (`totalOwed`, `cumPaid`), the record's `assets` shows what was paid. After a stop the fixed amounts are paid (`FIXED_AMOUNT`). Gaming: the leaver cannot gain (a minimum); the payer cannot choose the moment to her harm beyond the market's own move, since payment happens in the first call that finds the cash and rounds are permissionless; a one-block mark push at that call lowers her payment by the push, the exposure a holder's share price already has (H11, the mark within HyperCore's own bounds). A deposit in the paying call does not raise the price (the deposit is priced before its USDC arrives). Because `P_live` deducts the fixed claim and spreads the fall over the shares left, a leaver bears a little more than her pre-request share of it (the PoC: 1,701 USDC on a share of 1,486; Bob loses 850, exactly his share); the difference stays with the stayers. | `test_R14_4_fallingMarketDuringRoundsIsBorneByTheLeaver` (paid 7,227 of 8,928 fixed; Bob's loss no more than had she stayed), `test_R14_4_risingMarketPaysTheFixedAmount`; `R13_SwingPricing.test_R13_1_hindsightTouchChangesNothing` rewritten (the touch changes nothing; the fall is hers); `H3_RogueClone` (the clone's leader is now paid what the clone is worth once the junk is gone, not the claim fixed on it) |
| R14-5 (Low) | **A 15 USD claim closed the 10 USD minimum of every market.** A strict vault on 16 perps with its margin in use: every slice under the minimum was grown, 160 USD closed for a 14 USD claim, repeatable by anyone with 15 USD of shares each credit window. | Slices grow to the minimum only until what the round's orders are estimated to free covers the shortfall: `CloseArgs.need` (the shortfall, `totalOwed − free`) is taken down by each order's estimate (a perp's notional over its position's leverage, a sale's notional; `CoreOrders._free`), a slice under the minimum is dropped once it is 0, slices at or over the minimum go as before. A strict round carries what is left in `RoundWalk.need` (uint64, the walk's one slot) across its calls; the stop passes the maximum and closes everything as before. | `test_R14_5_grownClosesStopAtTheNeed` (a 9.3 USD shortfall: 50 USD closed, 5 grown orders, not 160; paid) |

**Other changes with it**: the `Withdrawal` struct gains `charge` (ABI, site types synced); `processWithdrawal`'s
signature changed in `IOpenVaultCore`, every test, the handlers, the site (`useVaultActions`, `useWithdrawFlow`,
`WithdrawalsPanel`, `MoneyPanel`, `addGasAndFinish`), the e2e and parity scripts; `_settleQueue` takes a `Settle`
struct and reads HyperCore's free USDC and account value once per call (`_freeCash(coreFree)`, `_priceAt(core)`), so
the first `processWithdrawal` of a chunked strict round still fits a small block (M9: 2.46M of 2.5M with the price
read). Campaign handlers: the Agent handler checks each payment against `min(settled, burned × price before the call −
charge)` (`_readPayouts`) and books what the leaver did not get as the stayers' allowed gain; the strict handler the
same in `_onPaid` (`c.priceBefore`), and its ledger allows `received ≤ owed when made` for a paid record whose
`assets` shows what it got. `Rehearsal.test_noHypeOnCore_payoutWaitsForFundCoreGas`: the leaver's part of the new-
account fee stays on HyperEVM and is distributed by the first call after the stop.

**Residuals**: R14-2 above. The payment's price is the share price at the mark, not the exit side (`P_out`); the
difference (the mark/oracle gap on held perps, `gapDown`) can only pay the leaver more, never above the fixed amount.
The freed-margin estimate ignores unrealised PnL (a position in loss frees less than notional / leverage), so a round
on such positions may stop growing a little early and the next window sends another; a round still grows at least one
slice while the shortfall is not covered, so liveness is kept.

**Checks at the end**: `forge fmt --check` clean; default suite 559 passed, 0 failed (95 suites), campaigns at
32 × 40 both PASS; sizes (runtime B): OpenVault 23,617, OpenVaultOps 24,246 (330 B left), OpenVaultQueue 21,808,
OpenVaultHolders 21,345, OpenVaultStop 22,447, VaultFactory 17,026; CoreOrders 12,954, CoreValuation 15,112,
VaultMath 3,073; `src` 6,124 → 6,240 lines. `npm run contracts:sync` (twice); web `tsc`, `eslint`, `prettier
--check`, `vitest` 742 passed, `design:check`, `next build --webpack`; anti-slop on the copy (only the pre-existing
"leverage" tells); privacy scan of the branch diff (no addresses, keys or local paths beyond the public allowlist
template). The eight ci seeds with `FOUNDRY_PROFILE=ci forge test --match-path
'test/invariant/{StrictRandomInvariants,VaultInvariants}.t.sol' --match-test invariant_ --fuzz-seed <s>`, each from a
clean `cache/invariant/failures` (a first pass without the clean between seeds replayed one seed's finding, the record
of a withdrawal paid in parts after a stop, into the next; the handlers' check fixed, every seed rerun):

| Seed | `invariant_vaultRules` | `invariant_strictRandom` |
|---|---|---|
| 0x1 | PASS (runs: 128, calls: 7680, reverts: 10) | PASS (runs: 128, calls: 7680, reverts: 0) |
| 0x3 | PASS (runs: 128, calls: 7680, reverts: 39) | PASS (runs: 128, calls: 7680, reverts: 0) |
| 0x77 | PASS (runs: 128, calls: 7680, reverts: 53) | PASS (runs: 128, calls: 7680, reverts: 0) |
| 0xdead | PASS (runs: 128, calls: 7680, reverts: 57) | PASS (runs: 128, calls: 7680, reverts: 0) |
| 0xbeef | PASS (runs: 128, calls: 7680, reverts: 16) | PASS (runs: 128, calls: 7680, reverts: 0) |
| 0x19fb1edc…22dd83 | PASS (runs: 128, calls: 7680, reverts: 7) | PASS (runs: 128, calls: 7680, reverts: 0) |
| 0x42 | PASS (runs: 128, calls: 7680, reverts: 7) | PASS (runs: 128, calls: 7680, reverts: 0) |
| 0x1234 | PASS (runs: 128, calls: 7680, reverts: 52) | PASS (runs: 128, calls: 7680, reverts: 0) |

### Pay at fulfilment (2026-12-31)

**Scope.** The reviews and attack trees here cover public (strict) vaults. An API (Agent-mode) vault is trusted to its
key: the key trades on HyperCore directly and can do anything a trader can, so a withdrawal from it depends on the
leader freeing cash, with the overdue stop as the backstop. Its queue, payment and rounds are the shared code; its
known residuals are accepted once and for all: the caller's list decides which perps a round reduces (R14-1, R11-1
checks), a list can leave a market out (R14-2), and the key can trade within the credit window while a round is out.

The owner dropped the fixed-amount claim (swing pricing's fixed amount and review 14's lesser-of rule, review 15's
findings against it) for payment at fulfilment, ERC-7540-style, and after review 16 dropped the closing charge too.
A withdrawal locks its shares in a queue (`Withdrawal{owner, requestedAt, requestedBlock, shares, paidShares,
paidAssets}`, `locked[owner]`, `lockedShares`); the shares stay in the supply and in the owner's balance
(non-transferable, not withdrawable again), and are paid in request order by every call that prices the vault
(`deposit`, `withdraw`, anyone's `processWithdrawal`): the head gets as many shares as the USDC on HyperEVM covers at
the call's exit price (`VaultMath.payableShares`), the performance fee on the paid part (`perfFeeShares` at the exit
price, moved as shares), the rest burned and their worth sent less two fees (`WithdrawalPaid(id, owner, shares,
assets, fee, roundFee, done)`):

- the platform's close fee, `fee`: `closeFeeBps` of the paid shares' part of the positions and tracked balances at
  the payment (`VaultMath.closeFee`; the account's `ntlPos` summed over the dexes plus the tracked tokens' value,
  `_closeBase`), at most the payout, sent to the FeeRouter once per call; nothing with no positions;
- the round fee, `roundFee`, only once a closing round went out for the request: in its own call or later
  (`lastRoundBlock >= requestedBlock`; a round another call sent earlier in the same block counts too, the vault
  keeping block granularity and the two-queue-calls-in-one-small-block case being rare and the fee a few bps): the
  platform's `takerFeeBps` on the paid part's slice of the same notional, times the stayers' part of the supply
  (`1 − lockedShares / supply`), floored, at most the payout (`VaultMath.roundFee`). It stays with the holders: what
  they bear of the rounds' taker fees for the leaver's part of the closes. Shares paid with no round in the request's
  block or later (paid in the request's own call from free cash, a request within another round's window paid by a
  deposit's cash or after the leader closed himself) pay none.

Nothing is fixed at the request: a move of the vault while shares wait is theirs as any holder's, and the realised
cost of the closing rounds (fills within the band, taker fees) is every holder's pro rata, the queued shares'
included; the leaver's own part comes through the price, the round fee covers the stayers' part of the taker fees.
No cancellation (owner decision 1a). `minAssets` applies to a request paid whole in its own call; what waits is paid
at the price of the moment (2a). The closing rounds are sized on the queue's need at the call's price (`lockedShares`
at the exit price, `_need`; plus ROUND_BUFFER_BPS so the fills' fee and the sizes' rounding leave no sliver for a
round of its own), with the R14-5 cap on grown slices; a strict vault that closes in chunks does not price in a call
that sends one (`_chunkDue`; the two do not fit a small block together, M9) and sizes it on `queueNeed`, the need at
the last pricing. `closeBps` is the rounds' price band alone (the IOC limit off the mark), per market via
`VaultFactory.setCloseBps`, default 30 bps, bounds 10–500. The order gate (`QueueOwed`) uses the same need from the
order's own walk. The overdue stop fires when the head of the queue waited WITHDRAWAL_GRACE and cannot be paid now
(its remaining shares at the exit price beyond the free USDC, or a vault worth nothing at the exit side), never for a
fee. After a stop the distribution pays the locked shares as any holder's (they are in the owner's balance); the
records stay as they were at the stop (`lockedShares` too: nothing reads it after the stop), and the site shows a
queued withdrawal of a stopped vault as paid with the distribution. HyperEVM keeps at least MIN_FUNDS_REQUEST_USD
(1 USDC) while shares wait, so a sliver the rounding of a payment leaves is paid from it, not asked for as dust. A
deposit pays two records on the side (DEPOSIT_SIDE; the fee's transfer is one more in a small block), a withdrawal
and `processWithdrawal` three (ON_THE_SIDE) when a round goes out, `processWithdrawal` ten otherwise.

**Decision table** (the owner's):

| # | Decision | Chosen | Why |
|---|---|---|---|
| 1a | Cancellation of a queued request | none | a cancel is a free option on the price while the shares wait; the queue is a commitment |
| 2a | `minAssets` | the request's own call only | what waits is paid at the price of the moment it is paid; a floor on that would be a fixed claim again |
| 3 | What a payment is priced at | the exit price of the paying call | every share is paid what it is worth when the USDC is there: a fall or a rise meanwhile is everyone's pro rata, the leaver's included |
| 4 | The closing charge (review 16) | removed: only the platform's close fee at payment | the charge fixed at the request double-paid the leaver (R16-1: the realised cost of her rounds landed on every share, hers included, while her charge was taken in full; the stayers gained) and was taken with no round (R16-2); the band and taker parts had no cost behind them |
| 5 | The round fee | taker fee × the paid part's slice × the stayers' fraction, only once a round went out for the request (its own call's or later) | the stayers' part of the rounds' taker fees is the one cost the leaver's exit puts on them; the leaver's own part comes through the price; no round, no fee |
| 6 | `closeBps` | the rounds' price band only, default 30 bps | a narrow default limits what a counterparty at the band's edge can capture; a thin market gets its own band |
| 7 | Leader's minimum share | locked shares count as gone | the leader cannot queue below the minimum and keep trading on a stake that is leaving |
| 8 | After a stop | the distribution pays locked shares as any holder's | one rule for everyone once nothing is closed by the queue |
| 9 | Strict chunks | a chunk call pays nothing | the walk and a chunk of 8 closes do not fit a 2.5M small block together; the next call pays |
| 10 | Deposits | pay two records on the side | the fee's transfer to the FeeRouter is one more in a small block (M9: 2,524k with three) |

**Attack table** (T: tested):

| Attack | Outcome | Test |
|---|---|---|
| A1 a large leaver on a thin market (T) | the fills at the band's edge cost every holder pro rata of what they held when each round landed, the leaver's waiting shares included; the stayers bear their share and no more, the leaver hers plus the two fees | `review16/R16_ChargeRemoved.test_R16_1_*`, `review15/A1_LargeLeaverThinMarket` |
| R14-4 escape a fall (T) | none: paid at the price when paid, in both directions | `review14/R14_CostGap.test_R14_4_*` |
| R15 amplification, 0 paid, order dependence (T) | a fall is pro rata over the whole supply; nothing is paid 0 (a remainder worth less than a unit is closed for nothing, by design); one call pays every record the same price but for the fee on each one's part; the order of calls changes nothing | `review15/R15_PayoutAmplification` |
| a mark push at payment (H11 worse side) | the exit price is the side worse for a leaver (longs at the lower of mark and oracle); a push down at the paying block pays the head less, the same exposure a holder's share price has; the next call pays the rest at the price then | `audit/H11_MarkPushSharePrice.test_control_*` |
| the leader delays | rounds, payments and the stop are permissionless; a deposit pays the queue; after WITHDRAWAL_GRACE anyone stops the vault on the head | campaigns' liveness (`settleAll`, `afterInvariant`) |
| the leader opens on the queue's margin (gate) (T) | `QueueOwed`: an opening order must leave the queue's need free on HyperCore (R11-2, R12-5), the need from the order's own walk | `QueueOwed`, `review11/R11_QueueOwedBypass`, `review12/R12_QueueOwedAcrossBlocks` |
| a counterparty to the round's IOCs on a thin market (T) | can capture up to the band on the closed notional, shared by all holders pro rata (the leaver's own waiting shares included); controls: a narrow default band (30 bps) and the allowlist | `review11/R11_Held.test_held_attack1_*` |
| churn (T) | a request and a re-deposit cost the churner the entry fee, the close fee and the round costs it causes, which the stayers bear only pro rata; the stayers' price never falls otherwise | `review11/R11_Held.test_held_attack2_*` |
| small requests forcing rounds (T) | grown slices stop at the need (R14-5); a 9 USD shortfall closes 50 USD of 16 markets, not 160 | `review14/R14_CostGap.test_R14_5_*` |
| request-to-grief (no cancel) | a request is a commitment: the shares are paid as the cash comes, the requester cannot take them back | by construction (1a) |
| gas: long queue, many markets (T) | 30 markets: the deposit (two side payments and the fee's transfer), a withdrawal, a chunk and the paying call each within 2.5M; the distribution's first call too | `audit/M9_MarketsFitASmallBlock`, `review3/R3_DistributeGas` |

**Round fee** (T: tested, `review16/R16_RoundFee`):

| Case | Outcome | Test |
|---|---|---|
| a request split to be paid from free cash (T) | no round, no round fee (intended: the fee is for the rounds' cost) | `test_splitRequestPaidFromFreeCash_noRoundFee` |
| a request whose own call sends the round, paid by the next call (T) | the round fee, the formula's to the unit | `test_ownCallsRound_paidByTheNextCall_paysTheRoundFee` |
| a deposit makes the cash available (T) | a request whose own call sent a round pays the fee on what the deposit pays; one made within the window (no round in its block or later) pays none | `test_depositBringsTheCash_feeOnlyWhereARoundWentOut` |
| the leader closes the positions himself after a request made within a round's window (T) | no round in her block or later, no fee: nothing for him to capture | `test_leaderClosesHimself_noRoundFee` |
| no double charge, the A1 scenario (T) | the leaver's whole cost is her share of the path plus the platform fee plus the round fee, under the realised cost of her rounds plus her share (not 1.8x as with the charge); the round fee is the formula's to the unit, a twentieth of the realised cost | `test_A1_leaverPaysHerShareAndTheRoundFee_noDoubleCharge` |
| the fee against the payout (T) | never above the payout nor the taker fee on the paid part's whole slice; against the payout at most the taker fee times the leverage times the stayers' part: 25 bps at 5x with the 5 bps default and 90% staying, 9% at 50x with the 20 bps cap | `testFuzz_roundFeeBounded`, `test_roundFee_againstThePayoutAtTheLeverage` |
| a friend's request raises `lockedShares` | only another exit in the queue, paid at the price like any other: the fee the first request pays falls, but the friend's shares leave at the price and pay the fees themselves; no gain | by construction |
| Agent mode: the notional's source | the account's `ntlPos` summed over the vault's dexes plus the tracked tokens (`_closeBase`), the same for both modes; the caller's list plays no part | by construction (shared code) |

**Invariants** (the campaigns, rewritten): conservation in a call and across blocks (`_post`, `navIsConserved`: a
request moves nothing, a payment takes what it paid and the close fee); every payment is for something and at the
call's price (the payout and the close fee together never above the shares at the exit price before the call; one
call, one price; `_onPaid`, `_readPayouts`); the records agree with the events and the locked shares with the records
and the holders (`_checkLedger`, `_lockedMatchesUnpaid`, `_paymentsAtTheCallsPrice`); no holder loses more than their
pro-rata share of the NAV's moves (`price fell for stayers`, `entryAndExitKeepSharePrice`); the FeeRouter's USDC is
the deposits' platform fees plus the payments' close fees (`_feeRouterOnlyGains`); liveness (`settleAll`: every queued
share paid or the stop and the distribution done; I8: a due round is sent when the queue was short at the call's
pricing); emergency final; the performance fee only on new profit (`_checkPaymentFees`).

**Changes with it**: `Withdrawal` (new fields), `Withdrawn(id, user, shares, price)`, `WithdrawalPaid(id, user, shares,
assets, fee, roundFee, done)`, `lockedShares`, `locked`, `queueNeed`, `VaultState.lockedShares` (for `totalOwed`);
removed `totalOwed`, `cumOwed`, `cumPaid`, `Withdrawal.assets/price/cumAssets/payPrice/charge`, `queuedCharge`,
`VaultMath.exit`, `payout`, `closingCharge`, `unitPrice`, `CoreValuation.closingCharge`, `FIXED_AMOUNT`,
`Assets.owed`; added `VaultMath.closeFee`, `roundFee`, `payableShares`, `DEPOSIT_SIDE`, `ROUND_BUFFER_BPS`,
`MIN_FUNDS_REQUEST_USD` (mirrored in TS with vectors). `withdrawFromCore` and `moveUsdc` moved from OpenVaultOps to
OpenVaultQueue (Ops had gone 6 B over EIP-170). Tests: the review-10 to review-16 PoCs kept as regressions where the
attack still makes sense (R10 findings 3/8/11 and 4–7 restated for the realised cost borne pro rata; R13-1/2/3;
R14-1 to R14-5 with R14-2 restated as "the list changes nothing the leaver pays"; R15-1/2/3; A1; R16-1/2 flipped;
R16_RoundFee); `H11`, `M9`, the closing tests and the handlers restated. Site: the ticket shows the estimate at
today's exit price and the platform's close fee, with "If cash is not available at once, the rest is paid at the
price when it is" and "A small fee applies to the part paid after positions are closed for it"; the queue shows the
shares waiting, what was paid so far and the place in the queue (`useCloseList`, `needThrough`, `useWithdrawals`).

**Residuals**: a payment's price is the exit price of the paying call: a mark pushed down for that block pays the
head less (the next call pays the rest at the price then; same bound as a holder's share price, H11). A counterparty
to the round's IOCs on a thin market can capture up to the band on the closed notional, shared by all holders pro
rata; the controls are the narrow default band (30 bps) and the allowlist (a thin book gets its own band). The
freed-margin estimate of a round ignores unrealised PnL and fills at the band's edge lose up to the band on what
they close; at full margin use a round may free less than the need and the next window sends another
(`ROUND_BUFFER_BPS` covers the fee and the rounding; the A1 test converges in 6 rounds, the falling-price A1 in 12 to
13); a vault near liquidation may not free margin at all until the overdue stop (the falling-price A1 holds the price
after the fourth round for that reason). A chunked strict vault's call that sends a chunk pays nothing (9). A record
whose remaining shares are worth less than a unit of USDC is closed for nothing. A call decides its round at its
pricing, before its payments: a payment can leave the rest short by at most the paid part's fees after a call that
found the queue covered; no round went out, so the next call sends one without waiting for the window. The round fee
is a lower bound of the stayers' cost (the taker fee only; a fill inside the band costs them more, a fill at the mark
less than the band) and uses the position at the payment, not at the rounds: the owner chose the simple formula.

**Checks** (2026-12-31, after the round fee counting the request's own round): `forge test --no-match-test
invariant_`: 573 passed, 0 failed (99 suites); both default campaigns pass (32 runs each); eight ci seeds, each from a
clean `cache/invariant/failures` (`FOUNDRY_PROFILE=ci forge test --match-path
'test/invariant/{StrictRandomInvariants,VaultInvariants}.t.sol' --match-test invariant_ --fuzz-seed <seed>`): 0x1,
0x3, 0x77, 0xdead, 0xbeef, 0x19fb…dd83, 0x42, 0x1234, all `invariant_vaultRules` and `invariant_strictRandom` PASS at
128 runs, 7,680 calls each (reverts 1–7 for the Agent campaign, 0 for the strict one). Earlier seed rounds on the pay-at-fulfilment build found handler rules, not contract
faults (the strict end check read `lockedShares` after a stop; the dust close; the Agent overdue mirror; the strict
due-round check judged the queue after the payments); the charge removal moved the FeeRouter invariant to count the
close fees. Sizes (`forge build --sizes`, runtime bytes / margin to EIP-170): OpenVault 23,685 / 891; OpenVaultOps
23,644 / 932; OpenVaultQueue 22,730 / 1,846; OpenVaultHolders 22,977 / 1,599; OpenVaultStop 22,697 / 1,879;
VaultFactory 17,026 / 7,550; CoreOrders 12,954; CoreValuation 12,561; VaultMath 3,036; every module keeps at least
600 B. `src` lines 6,242 → 6,290. `forge fmt --check` clean; `contracts:sync`, tsc, vitest (741), eslint, prettier,
design:check, `next build --webpack` clean; the privacy scan of the branch diff against origin/bot/review12-fixes
finds no keys or local paths.

### Draft public vaults (2026-12-31, branch `bot/draft-vault`)

**Why.** A strict vault's markets were all written in the `createVault` transaction and fixed there. The creation
must fit a small HyperEVM block (3M gas), which holds about 30 perps (a spot pair costs about two); a longer list
needs HyperCore's big-block switch, which MetaMask and Rabby refuse to sign. So public vaults were capped at about 30
markets in practice. The owner wants longer lists without giving up the public vault's promise that its rules do not
change once it runs.

**Design (owner-approved), as built.**

- `createVault` of a strict vault creates a *draft* with the markets given (`OpenVault.initialize` →
  `_addMarkets`). An Agent-mode vault is unchanged: no draft, anyone's first call activates it.
- While a draft, the leader appends with `listMarkets(uint32[] markets)` (OpenVaultStop; the same asset ids as the
  creation's list). The listing code is the creation's: `CoreValuation.listMarkets` (moved out of `OpenVaultBase`
  into the library for size, called by both), the same checks against the factory's allowlist and oracle mapping of
  that moment (validator perps HyperCore knows, `perpAssetInfo` read; spot pairs with `spotOracle`, stored with their
  oracle; HIP-3 perps of allowed dexes), a market already listed skipped, all or nothing per call. Leader only
  (`NotLeader`, the trading key too), strict only (`WrongMode`), only before the start (`AlreadyStarted`), not after a
  stop (`notEmergency`; a draft cannot be stopped anyway). Events `MarketAdded` per market and `MarketsListed(added,
  total)`.
- A draft is `mode == Strict && !activated` (`draft()`); no new storage. `_whenStarted` (OpenVaultBase) reverts
  `NotStarted` for it, run by `_whenActivated` before anything else (OpenVaultBase and OpenVaultOps' override), by
  `activate` and by `checkpoint`. So the implicit activation of the first call never fires for a draft, and every
  deposit, withdrawal, order, cancel, USDC move, stop, `recover`, `approveBuilder`, `checkpoint` and anyone's
  `activate` reverts `NotStarted`.
- `start()` (OpenVaultOps, leader only, strict only) runs the activation `activate` runs (`_activateNow`: once,
  `CoreAccountMissing` without the account, then `_activate` with its H-9 checks: not in the creation block, not while
  the seed is short by more than 1 USDC), and emits `Started(markets)`. `activated` is what fixes the list: from then
  on `listMarkets` reverts and the vault behaves exactly as before.
- Abandoning a draft needs no code: `start`, then the leader's stop and `distribute` (or a withdrawal) pay the seed
  back as any vault pays, less HyperCore's 1 USDC account fee (`test_draft_abandon_startStopDistribute`: 998.999 of
  1,000 back).

**Decisions.**

| # | Question | Chosen | Why |
|---|---|---|---|
| D1 | What fixes the list | `activated` (the start activates) | one flag, no new storage; nothing prices or mints before activation, so "no other holder" and "list still open" coincide |
| D2 | The allowlist an append is checked against | the factory's at append time | the promise is "fixed at start": nobody but the leader holds a share before, so a change of the platform's allowlist between creation and an append hurts no depositor; a pair the platform removed meanwhile cannot be appended, one listed before its removal stays (as at creation) |
| D3 | Who activates a strict vault | its leader's `start` only | otherwise anyone could freeze a half-listed draft by depositing (or `activate`) |
| D4 | A deadline on drafts | none | no timers (owner rule); a draft holds only the leader's seed |
| D5 | `creationPaused` / `modeEnabled` at append time | not read | they gate new vaults; a draft exists already and holds only its leader's money |
| D6 | Abandoning a draft | start, stop, distribute | the existing paths are safe and tested; no refund code |
| D7 | A list cap | none, as at creation; the walk is capped instead (R18-1) | the walks read only the active set (MAX_ACTIVE 30, of it at most 8 tokens, and never past 32 by `reactivate`); a call's size is the leader's (each call must fit a block) |

**Why nobody but the leader holds shares before `start`.** Shares are minted only in `initialize` (the dead shares
and the leader's seed) and `OpenVaultHolders._deposit` (after `_whenActivated`: `NotStarted`). They move only through
`ERC20._update`: holder-to-holder transfers revert `SharesNotTransferable`; the fee moves are `_payRecord` /
`_payPerformanceFee` (a withdrawal record, created only by `withdraw`, gated), `OpenVaultOps._chargeTradeFee`
(`placeOrder`, gated), the activation's cut of the leader's own shares, and the distribution (needs a stop:
`_enterEmergency` is reached only from `triggerEmergency` and `recover`, both gated). Referral codes bind on the
router in a deposit (gated) or at creation (the leader's referrer, no shares). So before `start` the supply is the
dead shares and the leader's, and `holderCount()` is 1 (`test_draft_rejectsEveryPricingCall`).

**Attack table** (T: tested, `test/DraftVault.t.sol`):

| Attack | Outcome | Test |
|---|---|---|
| the leader appends a market after someone else bought in (T) | impossible: nobody else can hold a share before `start` (above), and `listMarkets` reverts `AlreadyStarted` once started | `test_draft_rejectsEveryPricingCall`, `test_start_waitsForTheSeed_once`, `test_draft_listInBatches_start_tradeAppended` |
| an outsider freezes a half-listed draft by depositing or activating (T) | every deposit form, `activate`, an order and a withdrawal revert `NotStarted` | `test_draft_rejectsEveryPricingCall` |
| an outsider (or the trading key) appends or starts (T) | `NotLeader` | `test_draft_rejectsEveryPricingCall` |
| an outsider blocks `start` (T) | nothing they can do lowers the NAV of a draft (no order, no key); gifts on HyperEVM, on HyperCore or in a listed token, and anyone's `reactivate` of it, only add to the leader's seed (no cut, no share to the sender) | `test_draft_giftsCannotBlockStart_noSharesToTheSender` |
| front-running `start` | nothing to gain: a deposit before it reverts, the first deposit after it sees the final list; the leader's own `listMarkets` before `start` is the leader's list, which depositors read after the start | by construction |
| `start` before the seed landed or in the creation block (H-9) (T) | `CoreAccountMissing` / `NotActivated`, as the activation always did | `test_start_waitsForTheSeed_once`, `audit/H9_PredictableVaultAddress` (both modes) |
| the allowlist changes between creation and an append (T) | the append takes the factory's list of the moment (D2); a removed pair or dex reverts `MarketNotAllowed`, a pair allowed later is taken, one listed earlier stays and trades | `test_draft_appendUsesTheAllowlistOfTheMoment` |
| an unknown perp id appended (H-10) (T) | reverts at the `perpAssetInfo` read, all or nothing per call | `test_draft_appendUsesTheAllowlistOfTheMoment` |
| a batch too large for a block | the leader's own transaction fails or needs a big block; nobody else is affected; the site sizes batches with the creation gas model's per-market figures | `test_gas_largestBatches` |
| Agent mode affected (T) | no: `draft()` false, `listMarkets` and `start` `WrongMode`, the first deposit activates | `test_agent_unaffected` |
| stop or recover on a draft (T) | `NotStarted` (`triggerEmergency`, `recover` activate first) | `test_draft_rejectsEveryPricingCall` |
| R18-1 (review 18, Low): a draft lists any number of spot pairs; an outsider's gifts (just over 1% of the NAV each) and `reactivate` track every one past MAX_ACTIVE, and every walk reads them (120 pairs: `start` 3.21M, a deposit 3.30M) (T) | fixed: at most `MAX_TRACKED_SPOTS` (8) tokens tracked in either mode and `reactivate` never past `MAX_WALKED` (32) assets walked; a cap on listed pairs could not do it (30 perps and any token past MAX_ACTIVE are walked together); perps and HIP-3 perps stay uncapped on the list; vaults of earlier factories keep the old rule. Measurements: "Review 18, R18-1 fix" below | `review18/R18_DraftWalk.test_R18_1_fixed_trackedTokensCapped`, `review18/R18_SpotCapGas` (4 scenarios), `review18/R18_DraftHeld` (held) |

**Gas** (simulator, the CreateGas method; `vm.cool` on the vault and the factory before each call so storage is
cold as in a transaction of its own; the site adds 30%): `listMarkets` of 1 perp 95,275; 20 perps 814,245; 50 perps
1,969,354 (38,246 a perp); 15 spot pairs 1,361,035; 24 spot pairs 2,133,315 (88,610 a pair); 40 HIP-3 perps on 5
dexes 1,342,532 (31,980 each, dexes included); `start` 665,251 (its three CoreWriter actions at the simulator's
~290k-a-queue price; the chain's ~25k each). Each × 1.3 is under 3M. The per-market cost is the creation's
(`gas/creation.json`: perp 37,870, hip3 28,744, dex 23,903; the creation's figures moved by under 1% with the
library call).

**Sizes** (`forge build --skip test --sizes`, runtime / margin): OpenVault 22,349 / 2,227 (the listing left it);
OpenVaultOps 23,896 / 680; OpenVaultStop 23,249 / 1,327; OpenVaultHolders 23,064 / 1,512; OpenVaultQueue 22,809 /
1,767; CoreValuation 13,729 / 10,847. Every module keeps at least 600 B.

**Tests.** `test/DraftVault.t.sol` (9): a draft of 10 perps taken to 30 perps and 15 spot pairs (60 perp-equivalents)
in two calls, started, Alice deposits and the leader trades an appended perp and an appended spot pair; every pricing
call of a draft rejected for an outsider, the leader and the trading key (the invariant campaigns' premise: the
campaigns start their vaults, `VaultTestBase._start`); gifts; the allowlist of the moment; `start` once and after the
seed; abandoning; Agent mode; the events; the largest batches' gas. Restated: `audit/H9_PredictableVaultAddress`
(the leader's `start` takes the place of the attacker's activation for strict vaults; the attacker's `activate`
reverts `NotStarted`), `UserFlow.test_firstOrderWaitsForStart` (was `test_firstOrderActivates`),
`review10/R10_Misc` finding 21 (Agent mode: the first deposit at the quote activates), the rehearsals start their
strict vaults.

**Site.** The create flow splits a public vault's list by gas (`lib/create/draftPlan.ts`, the creation gas model's
per-market figures, a `listMarkets` call's own 80,000 and `start`'s 690,000, each transaction × 1.3 within 3M): the
creation takes as many markets as fit, the rest go in `listMarkets` batches, each the most that fits, then `start`;
the review shows the plan, its gas and HYPE before anything is signed, and a list the creation holds is just create and
start, back to back. The market picker has no cap. After the creation the same screen sends the batches and the start
(`lib/hooks/useDraftSetup.ts`), each batch first simulated against the platform's allowlist of the moment (a delisted
market is named, with "Remove it and continue"); a wallet with EIP-5792 gets bundles (`lib/contracts/bundles.ts`:
atomic ones packed to fit a small block together, the start with the last; non-atomic ones carry the listings only,
the start follows on its own), any other wallet one transaction per step. Every tick is read back from the chain
(`draft()`, `lists()`), the chosen list is kept per leader in the browser (`lib/create/draftStore.ts`), so a closed tab
or a declined signature resumes from the vault's page or the create page's "Continue" line; "Start with what's listed
now" fixes the list as it is. Vault page of a draft: the leader's setup list ends with the start and the batches left;
anyone else sees "Draft: deposits open after the leader starts it" instead of the deposit form. Drafts are left out of
Discover, the landing and the ranked lists (a `draft()` multicall over the public vaults that may be one), and show in
their leader's own lists only. Agent vaults are unchanged.

**Checks** (2026-12-31): `forge test`: 586 passed, 0 failed (100 suites, the default campaigns included);
`forge fmt --check` clean; eight ci seeds, each from a clean `cache/invariant/failures` (`FOUNDRY_PROFILE=ci forge
test --match-path 'test/invariant/{StrictRandomInvariants,VaultInvariants}.t.sol' --match-test invariant_
--fuzz-seed <seed>`): 0x1, 0x3, 0x77, 0xdead, 0xbeef, 0x19fb…dd83, 0x42, 0x1234, all `invariant_vaultRules` and
`invariant_strictRandom` PASS at 128 runs, 7,680 calls each (reverts 1–6 for the Agent campaign, 0 for the strict
one). `contracts:sync`, tsc, vitest (744), eslint, prettier, `next build --webpack` clean.

**Review 18, R18-1 fix** (2026-12-31): `MAX_TRACKED_SPOTS` (8) now caps a strict vault's tracked tokens too
(`OpenVaultBase._trackSpot`: the leader's 9th token buy and anyone's 9th `reactivate` revert `TooMany`), and
`OpenVaultStop.reactivate` never takes a token past `MAX_WALKED` (32) assets walked (`TooManyOpen(32)`). Measured
(chain estimates, `review18/R18_SpotCapGas`, 10 queued withdrawals, 7 HIP-3 dexes): a token costs a walk ~57k, a perp
~34k; worst walk 24 perps + 8 tokens: deposit 2,470,407, withdrawal 2,318,702, `processWithdrawal` 2,312,252, order
1,715,578, stop 1,045,117; 30 perps + 2 tokens: deposit 2,333,955; 22 + 8: 2,403,640; 0 + 8: 1,661,565 (all within
the 2.5M budget). Before: 30 perps + 4 tokens 2,446,848, + 12 2,898,770, + 20 3,451,838 (`processWithdrawal`); 32
tokens alone 3,013,606. The PoC is now `test_R18_1_fixed_trackedTokensCapped` (120 listed pairs, 8 tracked, the 9th
gift refused; `start` 827k, a deposit 720k on the simulator). A campaign rule found on the way (seed 0x42): an
outsider's `processWithdrawal` that closes a record worth less than a unit for nothing burns its shares with a
payment of 0; the handler counts the burned shares (`c.burned`), the contract was right. Sizes: OpenVaultStop
23,253 / 1,323; OpenVaultOps 23,846 / 730; OpenVault 22,349 / 2,227; OpenVaultHolders 23,064 / 1,512;
OpenVaultQueue 22,809 / 1,767.
