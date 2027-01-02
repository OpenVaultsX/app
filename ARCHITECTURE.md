# ARCHITECTURE.md — OpenVaults

Everything runs on HyperEVM + HyperCore. Elysium is used only for the project token, created by hand; no contract
here talks to Elysium.

## Components

```
┌───────────────────────────────────────────────────────────────────────────┐
│ web (Next.js)                                                              │
│  vault list · create · vault page · trading terminal                       │
│  wagmi/viem → HyperEVM          @nktkas/hyperliquid → Hyperliquid API      │
└───────────────┬───────────────────────────────────────┬───────────────────┘
                │ transactions                          │ orders signed by the
                ▼                                       │ leader's API key
┌──────────────────────────────── HyperEVM ──────┐      │
│ VaultFactory ──clone──► OpenVault (ERC-20)    │      │
│      │ HYPE creation fee     │ perf-fee shares │      │
│      ▼                       ▼                 │      │
│ FeeRouter (treasury) ◄───────┘                 │      │
│ ReferralRouter: codes, referrers, referrers'   │      │
│   part of each platform fee (USDC/HYPE)        │      │
│ libraries: CoreValuation · CoreOrders · CoreRecovery │      │
└──────────────────────────────┬─────────────────┘      │
          CoreWriter (0x3333…)  │  ▲ precompiles (0x…0800+)
          CoreDepositWallet     ▼  │ NAV reads           ▼
┌──────────────────────────────── HyperCore ───────────────────────────────┐
│ account 0xVAULT (same address as the contract): perps, HIP-3, spot, HLP   │
└───────────────────────────────────────────────────────────────────────────┘
```

| Contract                              | Role                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OpenVault`                           | One vault. Shares, `initialize`, `sellUntrackedSpot`, views (`state`, `withdrawal(id)`, `lists()`). EIP-1167 clone. Every other function is a one-line stub forwarded by DELEGATECALL: the withdrawal queue to `OpenVaultQueue`; the leader and trading functions to `OpenVaultOps`; `triggerEmergency`, `emergencyClose`, `emergencyCancel`, `revokeAgent`, `recover`, `prune`, `reactivate`, `approveBuilder` and a draft's `listMarkets` to `OpenVaultStop`; `deposit`, `depositWithPermit`, `distribute`, `claimHeld` and `checkpoint` to `OpenVaultHolders`. The constructor takes the four module addresses `(ops, queue, stop, holders)`.                                                                                                                                                                                                                                                                                                                                   |
| `OpenVaultQueue`                      | The withdrawal queue (`withdraw`, `processWithdrawal`): a withdrawal locks its shares and is paid in request order by every pricing call at the exit price of the paying call, less the platform's close fee on its part of the positions and, once a round went out for it, the round fee the vault keeps; the performance fee's shares (leader, platform, the holder's referrer) move with each payment. Also `withdrawFromCore` and `moveUsdc`, which share its bridge code (moved here from `OpenVaultOps` for the size limit).                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `OpenVaultOps`                        | Leader and trading functions (`activate` and a draft's `start` too); a strict vault's `placeOrder` charges the platform's trading fee on a market order (the factory's `tunables().platformTradeFeeBps`), paid by the leader alone in their own shares at the withdrawal price, moved to the FeeRouter (and the leader referrer) in the same call: nothing leaves the vault, the other holders' price does not move.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `OpenVaultStop`                       | The leader's changes to what the NAV counts (`addPerpDex`, `trackSpot`, `trackCoreVault` and their reverse), the emergency stop (`triggerEmergency`, `emergencyClose`, `revokeAgent`), `recover`, `prune`, `reactivate`, `approveBuilder`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `OpenVaultHolders`                    | Deposits (`deposit`, `depositWithPermit`, with or without a referral code; a deposit mints its shares at once and also pays a few waiting withdrawals, `DEPOSIT_SIDE` 2, with the USDC it brings), the distribution after a stop (`distribute`), `claimHeld`, `checkpoint`. The four modules are deployed once and shared by every vault, and run on the calling vault's storage. All five contracts inherit `OpenVaultBase` (all storage and shared helpers) and declare no storage of their own. The split keeps each under the 24 KB limit.                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `CoreRecovery`                        | External library: `recover(kind, args)` brings money back from places on the vault's own HyperCore account that the NAV does not count (untracked Hyperliquid vault, HIP-3 dex, staking, sub-account, lending, account mode, a sub-account's HIP-3 dex).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `CoreValuation`                       | External library: lists a strict vault's markets (`listMarkets`, at creation and for a draft) and values the HyperCore account (spot USDC, perp account value per dex, tracked spot at the same coin's perp oracle, HLP/vault equity, minus USDC owed to HyperCore lending), the positions and tracked balances a payment's fees are charged on, and the tracked balances no order can sell.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `CoreOrders`                          | External library: closes a fraction of a perp position (reduce-only IOC priced off the worse of oracle and mark) and of tracked spot and HyperCore vault balances, for the closing rounds of `withdraw` and `processWithdrawal`, the stop and `emergencyClose`, and sells untracked spot tokens after a stop (`sellUntrackedSpot`); oracle price-band check; HyperCore tick rounding.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `VaultFactory`                        | Validates params (caps include `MAX_PRICE_BAND_BPS` 2%, `MAX_LOCKUP` 7 days, `MAX_LIQUIDITY_BUFFER_BPS` 20%; a strict vault's exposure cap from `MIN_EXPOSURE_BPS` 1x to `NO_EXPOSURE_CAP_BPS` 50x, which means no cap; no cap on the length of a strict market list; when the clone initializes, and at each `listMarkets` of a draft, each strict perp market is read with `perpAssetInfo`, so an unknown id reverts), takes the creation fee in HYPE, clones and initializes vaults. Owner (multisig) sets platform settings for new vaults, including the strict-mode spot allowlist (`setSpotMarket`), and the platform parameters every vault reads live (`setTunables`: smallest deposit or withdrawal, the round fee's taker rate, longest trading-key validity, HyperCore credit window, the trading fee on public vaults' market orders, the default closing band; `setCloseBps` per market), each within bounds fixed in the factory (`docs/PARAMETERS.md` section 2a). |
| `FeeRouter`                           | Platform treasury: holds HYPE creation fees, the optional USDC fee on deposits (`setPlatformEntryFee`, in millionths, new vaults only, max 1%) and performance-fee shares, each less the referrer's part. Only the owner withdraws (`withdrawHype`, `withdraw`, `redeemVaultShares`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `ReferralRouter`                      | Referral codes (anyone registers one, first come first served, one per address), each address's referrer for a term (set by the user, or by a vault from the code passed with a deposit; vaults are registered by allowed factories), and the USDC/HYPE owed to code owners, credited by vaults and the factory when a platform fee is paid and claimed at will. The owner allowlists factories and sets the binding term and the referee's fee-free period (`setReferralTerms`). Reference: `gitbook/reference/contracts/ReferralRouter.md`.                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `VaultAccountFactory`, `VaultAccount` | One personal HyperCore account per user for depositing into Hyperliquid's own vaults. The first deposit creates the account and only arrives (HyperCore refuses actions from an account created in the same block); anyone calls `investPending()` from the next block to put it into the vault the owner chose. Later deposits go in at once. The exit takes three calls: the owner's `withdraw` (out of the vault; HyperCore runs a vault transfer seconds after the block, behind every other action, knowledge W8), the owner's `collect` once the money shows on HyperCore (perp to spot to HyperEVM), and anyone's `claim` (to the owner's wallet).                                                                                                                                                                                                                                                                                                                          |
| `VaultProfileRegistry`                | Each vault's showcase text as key–value entries (`name`, `headline`, `pitch`, `avatar`, `link.*`, `card.*`; the site keeps the list in `web/lib/types/profile.ts`), set key by key and cleared only by the leader of a vault of an allowed factory (`isVault` on the factories the owner named, `leader()` read on each call). One store for every factory's vaults, old and new; a new field is a new key, no contract change. The contract checks sizes only (2048 bytes per value, 32 keys per vault); the site validates and renders everything as plain text. Owner (the Safe): `setFactory`, `setLegacy` only, never a value. `importLegacy` copies a profile out of an earlier `VaultProfiles` store, once per vault. No fee, no upgrade; vaults never read it. The site's `/vault/<address>/welcome` shows it beside figures read from the vault and HyperCore.                                                                                                            |

## Key flows

### 1. Creation

```
leader → factory.createVault{value: creationFee + HYPE for Core gas}(params, seed USDC)
  factory: creationFee HYPE → FeeRouter (less the leader referrer's share → ReferralRouter, when a code was passed),
           seed → clone, clone.initialize() (the leader's referrer on the router is the vault's leaderReferrer,
           until that binding runs out)
  vault: mints seed shares (minus dead shares), bridges the whole seed to its Core perp account (the first credit
         creates the account, HyperCore keeps 1 USDC; the rest is margin at once), bridges gas HYPE
a strict vault is created as a draft (`draft()`), with the markets that fit the creation's small block:
  leader → listMarkets(markets), as many calls as the list needs, each checked as the creation's list against the
           factory's allowlist of that moment (MarketsListed) · no deposit, order, withdrawal, stop or checkpoint, and
           nobody's activate: NotStarted (so nobody but the leader holds a share while the list may grow)
  leader → start(): the list is fixed for good (listMarkets reverts AlreadyStarted) and the vault activates (Started)
an Agent-mode vault has no draft: from the next block, the first call that needs it (deposit, withdrawal, order,
stop, recover) activates the vault first; activate() (anyone) does it on its own. Either activation reverts
(NotActivated) in the creation block (the vault's address is predictable, so its HyperCore account may exist
already) and while the account is short of the seed by more than MAX_ACTIVATION_CUT (1 USDC, the account fee): the
seed is still on its way
  leader's shares cut to what the seed is worth on Core: the share price starts at exactly 1 (HyperCore's account
  fee comes out of the seed; sharePrice() reports that price before activation too)
  CoreWriter setAbstraction(standard) · approveBuilderFee(platform builder) · addApiWallet(leader key) [Agent mode]
browser: the new API key signs setReferrer(platform code) on the Hyperliquid API   [Agent mode, best effort]
  (no CoreWriter action sets a referrer; the platform earns 10% of the vault's fees, the vault pays 4% less)
```

### 2. Deposit (one transaction)

```
deposit(assets, maxPrice) or depositWithPermit(assets, maxPrice, deadline, v, r, s)
  one walk reads the account (CoreValuation.read); entry price = (A + G⁺) / S, the one asset function at the entrant's
  side (held perps at the side of mark and oracle worth more, strict); above maxPrice → revert (Slippage); below
  MIN_DEPOSIT_PRICE (1e-6 USDC) → revert (VaultInsolvent); below the platform's minWithdrawal → revert (BelowMinimum)
  platform fee (platformEntryFeePpm, millionths) → FeeRouter, less referralEntryShareBps of it → ReferralRouter for
  the depositor's referrer (else the vault's leader referrer; nobody when that is the payer) · a code passed with
  the deposit sets the depositor's referrer in the router if they have none · shares minted at once for the rest
  after the entry fee, priced as if the fee were already in the vault (it goes only to holders already in)
  depositor's lockedUntil = now + lockupSeconds (if set) · depositBlock = this block
  the USDC pays a few waiting withdrawals first (DEPOSIT_SIDE, 2), HyperCore is asked for what the queue still needs
  (the USDC the closing rounds freed), then the rest goes to the vault's Core perp account,
  except liquidityBufferBps of the NAV kept on HyperEVM; one send at a time (none before `pendingToCoreUntil` of the
  last, none under 10 USDC, none within `coreCreditBlocks` of USDC leaving HyperCore): the rest stays on HyperEVM
```

**One model.** Every price in the vault comes from one asset function, read from one walk per call
(`CoreValuation.read` → `VaultMath`, where every formula lives; `vectors/vault-math.json` are its golden vectors):

```
A      = E − R + T + C            E: USDC on HyperEVM; R: unclaimed payouts + distributionOwed; T: USDC sent to
                                  HyperCore it does not show yet; C: the HyperCore account at the mark (queued
                                  shares stay in S and own their part of A until paid)
P      = A / S                    sharePrice, order sizing, the liquidity buffer
P_in   = (A + G⁺) / S             a deposit (held perps at the side worth more)
P_out  = (A − G⁻ − U) / S         a withdrawal (the side worth less, without the token value no order can sell)
checkpoint at P_out, drawdown sighting at P_in; VaultInsolvent when A − G⁻ − U ≤ 0 (neither side trades)
```

`coreValue` subtracts USDC the vault owes HyperCore lending (`borrowLendUserState`, read with a fixed 30k gas
allowance; a failing read means no debt).
A failed precompile read reverts — never zero (except a tracked spot token's oracle, read with a fixed gas allowance:
while it fails the token counts as zero and deposits revert with `OracleUnavailable`). USDC sent to HyperCore counts as
`pendingToCore` until both HyperCore's value and the main perp dex's account value (where the credit lands) have risen
by all of it (`_inFlight`), for at most the platform's `coreCreditBlocks` (default 10, at least `IN_FLIGHT_FLOOR_BLOCKS`,
fixed per deposit when sent): CoreDepositWallet credits it as a CoreWriter action, "delayed onchain for up to a few
seconds" (knowledge X2, W5). T has one settle point, `_settleAt`: it sets `pendingToCore` to 0 once the arrival is
seen or the window ends, so it is never counted again; every call that prices shares (deposits, withdrawals, strict
orders) runs it first and waits (`NotReady`) while a deposit of an earlier block is unseen, and so do `reactivate`,
`recover` and the leader's list changes. Residuals: risk R5. For the test to read only the deposit, HyperCore's value
must move by nothing but trading meanwhile: no USDC goes HyperCore→HyperEVM while a deposit is unseen in flight (funds
requests wait, `withdrawFromCore` reverts `NotReady`), and `_deployIdle` sends nothing within `coreCreditBlocks` of
USDC leaving HyperCore (`lastFundsRequestBlock`) nor before `pendingToCoreUntil` of its last send: one transit window
at a time, so deposits every block cannot keep the queue's funds requests waiting.

### 3. Withdrawal (paid at fulfilment: the shares wait in a queue and are paid at the price of the moment)

```
withdraw(shares, minAssets, markets)
  reverts while the shares are locked up (SharesLocked), for more shares than the caller holds free of the queue
  (ERC20InsufficientBalance), within `coreCreditBlocks` of the holder's latest deposit (NotReady), below the
  platform's `minWithdrawal` unless it takes every free share (BelowMinimum); Agent mode: the list checked (at most
  MAX_WITHDRAW_MARKETS, sorted, perps HyperCore knows; one holding a position while perps are open, else
  NothingToClose); the leader below the minimum share once the queue is paid (LeaderShareTooLow)
  one walk · exit price P_out · the positions and tracked balances the fees are charged on (_closeBase: ntlPos over
  the dexes + the tokens' value)
  the shares are locked, not burned: locked[owner] += shares, lockedShares += shares, the record
  {owner, requestedAt, requestedBlock, shares, paidShares, paidAssets} last in the queue; Withdrawn(id, owner, shares,
  P_out)
  pay the queue (below) up to this record, at most ON_THE_SIDE (3) records before it (1 when a round goes out in this
  call); `minAssets` applies when the request is paid whole in this call (Slippage), what waits is paid at the price
  of the moment it is paid (owner decision 2a); no cancellation (1a)
  a closing round when one is due (below; a strict vault's in this call only when its active set fits one call) ·
  ask Core for the free USDC the queue needs (spot minus holds + withdrawable), once per block (while the queue needs
  it the trading key may only reduce, `_requireQueuePaid`, R20-1/R21: a move or buy ahead of the request in its block
  would fail its send)
paying the queue (_payInOrder, _payRecord)  — every call that prices the vault: deposit, withdraw, processWithdrawal
  the head record: k = min(unpaid, cash / P_out) shares (all of them when their worth fits the cash,
  VaultMath.payableShares) · the performance fee on k at P_out above the owner's entry (perfFeeShares, moved to the
  leader, the platform and the owner's referrer as shares) · the rest burned (past the lock-up and the leader's
  minimum, which counts locked shares as gone) · (k − fee) × P_out less the platform's close fee (closeFeeBps of k's
  part of the positions, at most the payout, to the FeeRouter once per call; VaultMath.closeFee) and, once a round
  went out for the request, in its own call or later (lastRoundBlock >= requestedBlock), the round fee (takerFeeBps on that part, times the
  stayers' part of the supply, kept by the vault; VaultMath.roundFee) sent · WithdrawalPaid(id, owner, k, assets,
  fee, roundFee, done) · the next record once the head is done; nothing paid 0 but a record whose shares left are
  worth less than a unit (closed for it); after a stop nothing: the distribution pays the locked shares as any
  holder's
  the need N = lockedShares × P_out, kept in `queueNeed` for the calls that do not price; while shares wait HyperEVM
  keeps MIN_FUNDS_REQUEST_USD (1 USDC) for the slivers
processWithdrawal(id, markets)  — anyone
  prices the vault (one walk) and pays records in order up to id (MAX_PER_CALL, 10; ON_THE_SIDE when a round goes out;
  a strict vault that closes in chunks: ON_THE_SIDE, and nothing in a call that sends a chunk, sized on queueNeed:
  the walk and a chunk do not fit a small block together) · a closing round when one is due: Agent mode reduces
  `markets`, the caller's list, checked as a withdrawal's (NothingToClose when none holds a position while perps are
  open) · asks Core for the free USDC the queue needs; a later call pays
closing round (_sendRound, VaultMath.roundFraction, CoreOrders.closeRound / closePerp / closeRest)  — the queue's,
  not a withdrawal's: due when the queue is short (N > cash + pendingToCore + free Core USDC) and no round went out
  within `coreCreditBlocks` (its orders are landing: the need they leave is not known yet), or a strict round is partly
  out
  shortfall = (N − free) × (1 + ROUND_BUFFER_BPS) (the fills' fee and the sizes' rounding leave no sliver for a round
  of its own) · fraction = shortfall / locked, at most 1 (locked = C − free Core USDC, what closing everything would
  free) · reduce-only IOCs for that fraction of every position and balance, each within its market's closing band
  (VaultFactory.closeBps: the platform's per-market parameter, default `tunables.closeBps`, 30 bps), a slice under
  the 10 USD minimum grown to it only while what the round's orders are estimated to free has not covered the
  shortfall (CloseArgs.need) · strict: the active set, 8 orders per call, the walk kept in `_walk` (fraction, perps,
  spots, need) until the last chunk; Agent: the perps the caller listed, the tracked tokens, the HyperCore vaults ·
  ClosingRound(caller, fraction, notional, done) · `lastRoundBlock` once out in full
  nothing is read back: no payout depends on a fill; what a fill cost or earned is the account's, everyone's pro rata
  (the queued shares' included until paid); the round fee gives the stayers back the taker fee on the leaver's part
overdue stop (OpenVaultStop._overdue)  — the head of the queue waited WITHDRAWAL_GRACE with shares unpaid and cannot
  be paid now: its remaining shares at P_out beyond cash + free Core USDC, or P_out = 0 (never for a fee); anyone
  stops the vault; the distribution pays everyone, the locked shares as their holders'
```

### 4. Trading

While the withdrawal queue is owed (`queueNeed` beyond the USDC on HyperEVM, `OpenVaultBase._requireQueuePaid`) the
leader and the trading key may only reduce: an opening order (perp, or a spot buy), `moveUsdc` and `moveDexUsdc`
revert `QueueOwed`, whatever margin is free; reduce-only perp orders, spot sells and cancels go through (review 21).
The queue's funds request sizes its perp-to-spot and spot-to-HyperEVM actions on the block-start balances, so any
action earlier in its block that lowers spot or perp USDC would fail it while the block's one request is spent, and
the key could undo the action after it (R20-1, R21-1, R21-2). Any `processWithdrawal` asks HyperCore for the queue's
USDC; it lands a block later. An API vault's key trades on HyperCore directly (trusted); there the rule covers the
contract's own `moveUsdc`. The leader's orders
are never recorded against a withdrawal: no payout reads a fill (pay at fulfilment, section 3).

Strict mode (site: "Public vault", rules on-chain) is the main mode and the create form's default; Agent mode is
shown as "API vault", only for depositors who trust the leader or the leader's own money.

- **Agent mode** (site: API vault): the leader's API key (generated in the browser, address registered by the contract via CoreWriter
  action 9) trades through the Hyperliquid API. A key address is never reused (replay protection after nonce pruning).
- **Strict mode**: no Hyperliquid key exists. The leader, or a trading key the leader sets with `setTrader(key, expiry)`
  (at most the platform's `maxTraderTtl`, default 180 days; HYPE sent along goes to it for gas; only `placeOrder`, `cancelOrder`,
  `moveUsdc`, `moveDexUsdc`), calls `vault.placeOrder`, which checks the listed market, price within `priceBandBps` of the
  oracle and size within `maxOrderNotionalBps` of NAV, and for an opening perp order the vault's total perp notional
  with it (positions, opening IOCs not landed yet, counted resting orders) within the vault's `maxExposureBps`, set
  at creation (1x to 50x NAV; 50x skips the check). An order that would add an asset past `MAX_ACTIVE` (30 perps and
  spot tokens held at once) reverts `TooManyOpen`, a buy that would track a 9th token `TooMany` (`MAX_TRACKED_SPOTS`, both
  modes: a token costs a walk ~57k against a perp's ~34k); `prune` frees a slot. Anyone's `reactivate` of a token never
  takes the walks past 32 assets (`MAX_WALKED`, review 18). Then it sends the order via CoreWriter
  (delayed a few seconds). A HIP-3 order also needs the mark within `priceBandBps` of the oracle (MarkOffOracle).
- Only Strict mode keeps a market list (the whitelist), chosen at creation and, while the vault is a draft, added to by
  the leader's `listMarkets` (several transactions, each within a small block, so no wallet needs HyperCore's
  big-block switch, which MetaMask and Rabby refuse to sign); fixed for good at the leader's `start`, before which nobody
  else can hold a share: validator-operated perps, and spot pairs the factory allows (`VaultFactory.setSpotMarket`). Each spot pair is mapped to the perp of the same coin; its orders are banded by that perp's oracle and its token is valued at that oracle only (no spot-book price). HIP-3 perps only of dexes the platform allows (`VaultFactory.setHip3Dex`, USDC collateral): their dex then counts in the NAV; orders are banded by the mark and the mark by the deployer's oracle (`CoreOrders.requireInHip3Band`); `moveDexUsdc` (leader or trading key) moves margin between the main dex and the HIP-3 dex, any amount (the platform's dex allowlist is the guard); payouts sweep a dex's free USDC back (`_sweepDexes`). The deployer can still halt a market and settle at its mark (knowledge H3): trust in the deployer remains. Agent mode trades anything.

### 5. Emergency stop

Triggers: leader closes the vault · a withdrawal unpaid for 1 day that neither HyperEVM cash nor free Core USDC can
pay with every one before it (the closing rounds anyone could send did not free it) · the entry-side price
below the daily checkpoint (taken at the exit side) × (1 − maxDrawdownBps), or below the highest daily checkpoint by
2 × maxDrawdownBps (capped at 90%), seen for
PRICE_CONFIRM_DELAY (10 min) by sightings (`triggerEmergency` calls, anyone's) at most PRICE_CONFIRM_DELAY / 4 apart;
only two calls that see the price above the limit `coreCreditBlocks` apart forget a sighting (`drawdownClearBlock`),
and the daily checkpoint does not roll while one is being confirmed (maxDrawdownBps = 10_000 turns this trigger off;
the site's default) · `recover` finding money only the API key could
have moved (Agent mode). The stopping transaction: API key replaced by a fresh address derived from the vault, a
counter (`revocations`) and the last block hash, skipping used addresses (anyone can resend with `revokeAgent`), deposits and withdrawal requests closed, the resting
orders passed in cancelled, and reduce-only IOC closes for 100% of every position (a strict vault's own markets, an
Agent-mode vault's listed ones, tracked spot, HyperCore vault balances) at a 0.5% band from oracle and mark.
Afterwards anyone may `emergencyClose(markets)` what did not fill (once a minute per market, band widening 0.5% an
hour up to 5%; from a day after the stop priced off the mark alone), `emergencyCancel`, `withdrawFromCore` and
`sellUntrackedSpot(token, spotIndex)` (25% per step under the highest spot price seen for it, lowered 1% at each sale
priced under it; from a day after the stop
tracked tokens too). `addPerpDex`, `trackSpot` and `trackCoreVault` are refused. Nothing is paid through the queue
after a stop: shares still in it are paid by the distribution as any holder's. `distribute(maxHolders)` pays in rounds: a round starts when the last one has gone through the holder list (the
first only once dust, < 10 USD per dex, spot token and HyperCore vault, is all that is left, tracked tokens waited for
at most 7 days after the stop); every call asks
HyperCore for
its free USDC (`_requestFunds`; a HIP-3 dex sweep is not counted as asked for) and shares the USDC on HyperEVM that
nobody is owed over all shares: `paidPerShare` grows by idle / supply and `distributionOwed` keeps that USDC out of
`_cash`. Each call pays the holder list (`_holders`, kept on mint since shares cannot be transferred) from
`distributeCursor`: holder × (`paidPerShare` − `holderPaidPerShare`), less the performance fee on the gain above their
entry price in these rounds, one formula on the payout and never above it (`VaultMath.distributionPayout`), paid in
USDC to the leader and the platform (`DistributionFeePaid`). Shares are not burned, so USDC that reaches
HyperEVM later is paid in a later round (at least 10 USDC). A refused payout is held for `claimHeld`. Every share, the
leader's too, is paid the same per round, so there is no leader exit delay.

### 6. Performance fee

Per depositor, at withdrawal, as on Hyperliquid's vaults: performanceFeeBps of the gain above the holder's average
entry price (`entryPrice`, set by deposits), moved as shares to the leader and the FeeRouter before the rest is burned.
`referralPerfShareBps` of the FeeRouter's part goes instead to the holder's referrer (else the leader's) as shares the
referrer holds like a depositor who bought at that price; after a stop `distribute` pays that part in USDC through the
ReferralRouter. The leader and the FeeRouter pay none. Shares cannot be transferred (`SharesNotTransferable`), so the fee cannot be
netted between holders or skipped through the leader. See `docs/history/performance-fee.md`.

## Trust model

| Actor          | Can                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Cannot                                                                                                                                                                                                                                        |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Leader         | trade (key or strict orders), move USDC between Core and HyperEVM, rotate key, track HLP, close the vault                                                                                                                                                                                                                                                                                                                                                                                                                        | withdraw depositors' funds, drop below min share (checked on the shares left after the leader's withdrawal or transfer, and on the supply after each deposit), leave a stopped vault at another price than everyone else, reuse a key address |
| API key        | trade any market at any price, move funds between the account's dexes and spot, deposit the account into any Hyperliquid vault, stake HYPE, supply to lending, change the account mode                                                                                                                                                                                                                                                                                                                                           | withdraw, transfer to another address, add keys                                                                                                                                                                                               |
| Platform owner | change settings for **new** vaults, change the live platform parameters (`setTunables`) within the factory's fixed bounds, withdraw FeeRouter funds                                                                                                                                                                                                                                                                                                                                                                              | change an existing vault's terms (no upgrade path, no admin on vaults)                                                                                                                                                                        |
| Anyone         | `activate` (an API vault; a public vault only by its leader's `start`), process withdrawals (closing rounds and their chunks, payments), checkpoint, trigger the stop when conditions hold, `emergencyClose`, `distribute`, `revokeAgent`, `sellUntrackedSpot`, `reactivate` a listed perp with a position or a listed token with ≥ 10 USD off the tracked list, `approveBuilder` at a rate no higher than the vault's (a raise is the leader's), `recover` money the key moved within the account, `VaultAccount.investPending` | anything else                                                                                                                                                                                                                                 |

Agent mode is trust-based. The key can move money out of the account by trading against the leader: buying a
token the leader created, or trading a thin market against the leader's other account. The contract cannot limit
what an API key signs. Money the key only moves _within_ the account comes back through `recover`; where only the key
could have put it (an untracked Hyperliquid vault, staking, lending), `recover` also stops the vault, which revokes the
key, so it cannot park the money again each time a lock ends. Strict mode has no key. An API vault is on the leader's
conscience (owner decision 2026-12-27): the site shows it no outside-funds or account-mode notices; those panels and the
`reactivate` hint are for public vaults. Every known risk, with its status and the test that covers it, is one row of
`docs/knowledge/open-risks.md` (API vaults: R3, R8a, R9, R15).

## External dependencies

| Dependency                             | Used for                                                            |
| -------------------------------------- | ------------------------------------------------------------------- |
| `hyper-evm-lib` (Obsidian Audits, MIT) | CoreWriter actions, precompile reads, HyperCore simulator for tests |
| OpenZeppelin 5.4                       | ERC20, Clones, Ownable2Step, SafeERC20, ReentrancyGuard             |
| `@nktkas/hyperliquid`                  | Hyperliquid info/WebSocket/exchange API in the terminal             |
| `lightweight-charts`                   | Price chart                                                         |
