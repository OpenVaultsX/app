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

| Contract | Role |
|---|---|
| `OpenVault` | One vault. Shares, `initialize`, `sellUntrackedSpot`, views (`state`, `withdrawal(id)`, `lists()`). EIP-1167 clone. Every other function is a one-line stub forwarded by DELEGATECALL: the withdrawal queue to `OpenVaultQueue`; the leader and trading functions to `OpenVaultOps`; `triggerEmergency`, `emergencyClose`, `emergencyCancel`, `revokeAgent`, `recover`, `prune`, `reactivate` and `approveBuilder` to `OpenVaultStop`; `deposit`, `depositWithPermit`, `distribute`, `claimHeld` and `checkpoint` to `OpenVaultHolders`. The constructor takes the four module addresses `(ops, queue, stop, holders)`. |
| `OpenVaultQueue` | The withdrawal queue (`withdraw`, `processWithdrawal`, `closeFor`). A withdrawal fixes its amount at once and is paid in the same call when HyperEVM holds the USDC; the performance fee's shares (leader, platform, the holder's referrer) move in `withdraw`. |
| `OpenVaultOps` | Leader and trading functions; a strict vault's `placeOrder` charges the platform's trading fee on a market order (the factory's `tunables().platformTradeFeeBps`), paid by the leader alone in their own shares at the withdrawal price, moved to the FeeRouter (and the leader referrer) in the same call: nothing leaves the vault, the other holders' price does not move. |
| `OpenVaultStop` | The leader's changes to what the NAV counts (`addPerpDex`, `trackSpot`, `trackCoreVault` and their reverse), the emergency stop (`triggerEmergency`, `emergencyClose`, `revokeAgent`), `recover`, `prune`, `reactivate`, `approveBuilder`. |
| `OpenVaultHolders` | Deposits (`deposit`, `depositWithPermit`, with or without a referral code; a deposit mints its shares at once and also pays a few waiting withdrawals, `ON_THE_SIDE` 3, with the USDC it brings), the distribution after a stop (`distribute`), `claimHeld`, `checkpoint`. The four modules are deployed once and shared by every vault, and run on the calling vault's storage. All five contracts inherit `OpenVaultBase` (all storage and shared helpers) and declare no storage of their own. The split keeps each under the 24 KB limit. |
| `CoreRecovery` | External library: `recover(kind, args)` brings money back from places on the vault's own HyperCore account that the NAV does not count (untracked Hyperliquid vault, HIP-3 dex, staking, sub-account, lending, account mode, a sub-account's HIP-3 dex). |
| `CoreValuation` | External library: values the HyperCore account (spot USDC, perp account value per dex, tracked spot at the same coin's perp oracle, HLP/vault equity, minus USDC owed to HyperCore lending) and the notional a withdrawal's share of positions would close. |
| `CoreOrders` | External library: closes a fraction of a perp position (reduce-only IOC priced off the worse of oracle and mark) and of tracked spot and HyperCore vault balances, for `withdraw`, `processWithdrawal`, `closeFor` and `emergencyClose`, and sells untracked spot tokens after a stop (`sellUntrackedSpot`); oracle price-band check; HyperCore tick rounding. |
| `VaultFactory` | Validates params (caps include `MAX_CLOSE_SLIPPAGE_BPS` 3%, `MAX_PRICE_BAND_BPS` 2%, `MAX_LOCKUP` 7 days, `MAX_LIQUIDITY_BUFFER_BPS` 20%; a strict vault's exposure cap from `MIN_EXPOSURE_BPS` 1x to `NO_EXPOSURE_CAP_BPS` 50x, which means no cap; no cap on the length of a strict market list; when the clone initializes, each strict perp market is read with `perpAssetInfo`, so an unknown id reverts), takes the creation fee in HYPE, clones and initializes vaults. Owner (multisig) sets platform settings for new vaults, including the strict-mode spot allowlist (`setSpotMarket`), and the platform parameters every vault reads live (`setTunables`: smallest withdrawal, taker fee, widest closing band, wait between closing rounds, longest trading-key validity, HyperCore credit window), each within bounds fixed in the factory. |
| `FeeRouter` | Platform treasury: holds HYPE creation fees, the optional USDC fee on deposits (`setPlatformEntryFee`, in millionths, new vaults only, max 1%) and performance-fee shares, each less the referrer's part. Only the owner withdraws (`withdrawHype`, `withdraw`, `redeemVaultShares`). |
| `ReferralRouter` | Referral codes (anyone registers one, first come first served, one per address), each address's referrer for a term (set by the user, or by a vault from the code passed with a deposit; vaults are registered by allowed factories), and the USDC/HYPE owed to code owners, credited by vaults and the factory when a platform fee is paid and claimed at will. The owner allowlists factories and sets the binding term and the referee's fee-free period (`setReferralTerms`). Reference: `gitbook/reference/contracts/ReferralRouter.md`. |
| `VaultAccountFactory`, `VaultAccount` | One personal HyperCore account per user for depositing into Hyperliquid's own vaults. The first deposit creates the account and only arrives (HyperCore refuses actions from an account created in the same block); anyone calls `investPending()` from the next block to put it into the vault the owner chose. Later deposits go in at once. The exit takes three calls: the owner's `withdraw` (out of the vault; HyperCore runs a vault transfer seconds after the block, behind every other action, knowledge W8), the owner's `collect` once the money shows on HyperCore (perp to spot to HyperEVM), and anyone's `claim` (to the owner's wallet). |
| `VaultProfileRegistry` | Each vault's showcase text as key–value entries (`name`, `headline`, `pitch`, `avatar`, `link.*`, `card.*`; the site keeps the list in `web/lib/types/profile.ts`), set key by key and cleared only by the leader of a vault of an allowed factory (`isVault` on the factories the owner named, `leader()` read on each call). One store for every factory's vaults, old and new; a new field is a new key, no contract change. The contract checks sizes only (2048 bytes per value, 32 keys per vault); the site validates and renders everything as plain text. Owner (the Safe): `setFactory`, `setLegacy` only, never a value. `importLegacy` copies a profile out of an earlier `VaultProfiles` store, once per vault. No fee, no upgrade; vaults never read it. The site's `/vault/<address>/welcome` shows it beside figures read from the vault and HyperCore. |

## Key flows

### 1. Creation
```
leader → factory.createVault{value: creationFee + HYPE for Core gas}(params, seed USDC)
  factory: creationFee HYPE → FeeRouter (less the leader referrer's share → ReferralRouter, when a code was passed),
           seed → clone, clone.initialize() (the leader's referrer on the router is the vault's leaderReferrer,
           until that binding runs out)
  vault: mints seed shares (minus dead shares), bridges the whole seed to its Core perp account (the first credit
         creates the account, HyperCore keeps 1 USDC; the rest is margin at once), bridges gas HYPE
from the next block, the first call that needs it (deposit, withdrawal, order, stop, recover) activates the
vault first; activate() (anyone) does it on its own; it reverts (NotActivated) in the creation block (the vault's
address is predictable, so its HyperCore account may exist already) and while the account is short of the seed by
more than MAX_ACTIVATION_CUT (1 USDC, the account fee): the seed is still on its way
  leader's shares cut to what the seed is worth on Core: the share price starts at exactly 1 (HyperCore's account
  fee comes out of the seed; sharePrice() reports that price before activation too)
  CoreWriter setAbstraction(standard) · approveBuilderFee(platform builder) · addApiWallet(leader key) [Agent mode]
browser: the new API key signs setReferrer(platform code) on the Hyperliquid API   [Agent mode, best effort]
  (no CoreWriter action sets a referrer; the platform earns 10% of the vault's fees, the vault pays 4% less)
```

### 2. Deposit (one transaction)
```
deposit(assets, maxPrice) or depositWithPermit(assets, maxPrice, deadline, v, r, s)
  performance fee crystallized first · share price = (NAV + totalHeld) / supply, totalHeld being the closing costs
  held back from withdrawals, with held perps at the side of mark and oracle worse for the depositor (strict); above maxPrice → revert (Slippage); below MIN_DEPOSIT_PRICE (1e-6 USDC) → revert
  platform fee (platformEntryFeePpm, millionths) → FeeRouter, less referralEntryShareBps of it → ReferralRouter for
  the depositor's referrer (else the vault's leader referrer; nobody when that is the payer) · a code passed with
  the deposit sets the depositor's referrer in the router if they have none · shares minted at once for the rest
  after the entry fee, priced as if the fee were already in the vault (it goes only to holders already in)
  depositor's lockedUntil = now + lockupSeconds (if set) · depositBlock = this block
  the USDC pays a few waiting withdrawals first (ON_THE_SIDE, 3), then goes to the vault's Core perp account,
  except liquidityBufferBps of the NAV kept on HyperEVM (it stays on HyperEVM while a closing-cost measurement runs)
```
`NAV = EVM USDC − payouts held for their owners − USDC set aside for holders after a stop (distributionOwed) − owed to withdrawers + USDC in flight to Core + CoreValuation.coreValue(...)`.
`coreValue` subtracts USDC the vault owes HyperCore lending (`borrowLendUserState`, read with a fixed 30k gas
allowance; a failing read means no debt).
A failed precompile read reverts — never zero (except a tracked spot token's oracle, read with a fixed gas allowance:
while it fails the token counts as zero and deposits revert with `OracleUnavailable`). USDC sent to HyperCore counts as
`pendingToCore` until both HyperCore's value and the main perp dex's account value (where the credit lands) have risen
by all of it (`_inFlight`), for at most the platform's `coreCreditBlocks` (default 10, at least `IN_FLIGHT_FLOOR_BLOCKS`,
fixed per deposit when sent): CoreDepositWallet credits it as a CoreWriter action, "delayed onchain for up to a few
seconds" (knowledge X2, W5). `_settleInFlight` sets it to 0 once the arrival is seen or the window ends, so it is never
counted again; deposits, withdrawals, `reactivate`, `recover` and the leader's list changes wait (`NotReady`) while a
deposit is unseen. Residuals: risk R5. For the test to read only
the deposit, HyperCore's value must move by nothing but trading meanwhile: no USDC goes HyperCore→HyperEVM while a
deposit is unseen in flight (funds requests wait, `withdrawFromCore` reverts `NotReady`), and `_deployIdle` sends
nothing within `coreCreditBlocks` of USDC leaving HyperCore (`lastFundsRequestBlock`): it stays on HyperEVM, where
the NAV counts it. Sends in one block add up against one baseline.

### 3. Withdrawal (amount fixed at once, paid in order)
```
withdraw(shares, minAssets, markets)
  reverts while the shares are locked (SharesLocked), within `coreCreditBlocks` of the holder's latest deposit
  (NotReady), and below the platform's `minWithdrawal` unless it takes every share left (BelowMinimum)
  performance fee crystallized first · live share price
  every withdrawal closes its share of every position (slices below HyperCore's 10 USD minimum are skipped and
  cost nothing), so the holders who stay keep the vault's leverage; a tracked token balance no sale can take
  (whole lots under that minimum, the sub-lot rest) is left out of the leaver's price and stays with them
    → its share of positions is to be closed; it pays closeFeeBps × its share of the notional (kept by the vault)
      strict: also holds back the whole worst case, (closeSlippageBps + takerFeeBps) × notional, no cap;
              settled to the measured cost below
      agent:  also pays the platform's takerFeeBps × notional; no slippage (the key's trading cannot be told apart)
  below minAssets → revert (Slippage)
  shares burned (for the leader: minimum share checked on what is left), amount owed fixed (cumAssets), Withdrawn
  pay withdrawals strictly in order (payHead, cumPaid) while HyperEVM cash covers them, at most ON_THE_SIDE (3)
  queued ones before its own (1 when it sends its whole closing round in this call)
  not paid → start closing its share of `markets`, then ask Core for the free USDC the queue needs
  (spot minus holds + withdrawable), once per block
processWithdrawal(id, markets)  — anyone, a block later
  pays in order while HyperEVM cash covers it · USDC still missing and free USDC cannot cover it → closes what
  is missing (below) · asks Core again for the free USDC the queue needs; a later call pays
closing (withdraw, processWithdrawal, or closeFor(id, markets) to drive it by hand)  — anyone
  closes the withdrawal's share market by market (as many per call as fit), each market once per round,
  plus tracked spot and unlocked HyperCore vault balances · reduce-only IOC off the worse of oracle and mark
  round done and USDC still missing → after the platform's `closeRetryDelay` (default 30 s) a new round sized to what is missing (+10%),
  free
```
In strict mode the vault closes its own markets, CLOSES_PER_CALL per call, whatever the caller lists; a strict
`processWithdrawal` starts a retry round with an empty list. Anyone may continue a round, also once it is paid. In Agent mode `markets`
is any list of perps with positions (from the Hyperliquid API); later calls can close the rest. A withdrawal whose
round closed nothing while perp positions were open (`tried` false) cannot trigger the overdue stop. Retry rounds
widen the band by `closeSlippageBps` each round, up to the platform's `closeSlippageCapBps` (default 300 bps); in Agent mode a round counts as done only for a call
that lists markets, so empty calls cannot widen it.

Closing cost (strict mode). A withdrawal's first round is measured over all its calls, one withdrawal at a time
(`measuring()` gives id + 1 of the one holding the measurement). Its first try takes the measurement and waits for a
quiet account (no close, funds request, leader activity or deposit in flight within `coreCreditBlocks`, not in an
hour's last 2 × `coreCreditBlocks` seconds; at most 4 × `coreCreditBlocks` blocks, then unmeasured); then the baseline
is the account's USD that only trading changes (`CoreValuation.cashParts`: realised USD of every perp dex, spot USDC
and HyperCore vault equity, as of the block's start, so token sales are measured and perp↔spot moves need no
bookkeeping). Each call adds what its orders should add at its block's mark and oracle (`expected`) and the hash of
every position and token balance as its orders, filled in full, leave them. While the measurement runs no other
withdrawal's closes go out (a call for one sends the holder's next chunk instead), no funds request, no deposit to
HyperCore, no token prune and no `reactivate`. After the last call `processWithdrawal` settles it: cost = expected −
Δ measured USD, clamped to [0, held], charged in full. A window that cannot be measured (the leader's activity, another
close or a stop step after the baseline, a funding hour, a partial fill, a token sent to the account) keeps one fixed
estimate from everyone alike, `CloseCost.keep` = min(held / 2, 5% of the withdrawal). The rest of what was held back
is owed as a new withdrawal record (`CloseCostSettled`); `closeCost(id)` shows `held`, `keep` and the state
(`sentBlock`). A retry round waits for its own measurement and `coreCreditBlocks` after the vault's last close. Holds
not yet settled (`totalHeld`) count in the price deposits pay. What the measurement can still get wrong: risk R18 in
`docs/knowledge/open-risks.md`.

### 4. Trading
Strict mode (site: "Public vault", rules on-chain) is the main mode and the create form's default; Agent mode is
shown as "API vault", only for depositors who trust the leader or the leader's own money.
- **Agent mode** (site: API vault): the leader's API key (generated in the browser, address registered by the contract via CoreWriter
  action 9) trades through the Hyperliquid API. A key address is never reused (replay protection after nonce pruning).
- **Strict mode**: no Hyperliquid key exists. The leader, or a trading key the leader sets with `setTrader(key, expiry)`
  (at most the platform's `maxTraderTtl`, default 180 days; HYPE sent along goes to it for gas; only `placeOrder`, `cancelOrder`,
  `moveUsdc`), calls `vault.placeOrder`, which checks the listed market, price within `priceBandBps` of the
  oracle and size within `maxOrderNotionalBps` of NAV, and for an opening perp order the vault's total perp notional
  with it (positions, opening IOCs not landed yet, counted resting orders) within the vault's `maxExposureBps`, set
  at creation (1x to 50x NAV; 50x skips the check). An order that would add an asset past `MAX_ACTIVE` (30 perps and
  spot tokens held at once) reverts `TooManyOpen`; `prune` frees a slot. Then it sends the order via CoreWriter
  (delayed a few seconds). A HIP-3 order also needs the mark within `priceBandBps` of the oracle (MarkOffOracle).
- Only Strict mode keeps a market list (the whitelist), chosen at creation and never changed afterwards: validator-operated perps, and spot pairs the factory allows (`VaultFactory.setSpotMarket`). Each spot pair is mapped to the perp of the same coin; its orders are banded by that perp's oracle and its token is valued at that oracle only (no spot-book price). HIP-3 perps only of dexes the platform allows (`VaultFactory.setHip3Dex`, USDC collateral): their dex then counts in the NAV; orders are banded by the mark and the mark by the deployer's oracle (`CoreOrders.requireInHip3Band`); `moveDexUsdc` (leader or trading key) moves margin between the main dex and the HIP-3 dex, any amount (the platform's dex allowlist is the guard); payouts sweep a dex's free USDC back (`_sweepDexes`). The deployer can still halt a market and settle at its mark (knowledge H3): trust in the deployer remains. Agent mode trades anything.

### 5. Emergency stop
Triggers: leader closes the vault · a withdrawal unpaid for 1 day that tried to close (or found no perp position) and
that neither HyperEVM cash nor free Core USDC can pay with every one before it · price below the daily checkpoint ×
(1 − maxDrawdownBps), or below the highest daily checkpoint by 2 × maxDrawdownBps (capped at 90%), seen for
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
`sellUntrackedSpot(token, spotIndex)` (25% per step under the highest spot price seen for it; from a day after the stop
tracked tokens too). `addPerpDex`, `trackSpot` and `trackCoreVault` are refused. Withdrawals requested before the stop
are paid at their fixed amounts, in order; the head of the queue takes a partial payment when that is all HyperEVM
holds. `distribute(maxHolders)` pays in rounds: a round starts when the last one has gone through the holder list
(the first only once dust, < 10 USD per dex, spot token and HyperCore vault, is all that is left), asks HyperCore for
its free USDC (`_requestFunds`; a HIP-3 dex sweep is not counted as asked for) and shares the USDC on HyperEVM that
nobody is owed over all shares: `paidPerShare` grows by idle / supply and `distributionOwed` keeps that USDC out of
`_cash`. Each call pays the holder list (`_holders`, kept on mint since shares cannot be transferred) from
`distributeCursor`: holder × (`paidPerShare` − `holderPaidPerShare`), less the performance fee on the gain above their
entry price, paid to the leader and the platform as a withdrawal would. Shares are not burned, so USDC that reaches
HyperEVM later is paid in a later round (at least 10 USDC). A refused payout is held for `claimHeld`. Every share, the
leader's too, is paid the same per round, so there is no leader exit delay.

### 6. Performance fee
Per depositor, at withdrawal, as on Hyperliquid's vaults: performanceFeeBps of the gain above the holder's average
entry price (`entryPrice`, set by deposits), moved as shares to the leader and the FeeRouter before the rest is burned.
`referralPerfShareBps` of the FeeRouter's part goes instead to the holder's referrer (else the leader's) as shares the
referrer holds like a depositor who bought at that price; after a stop `distribute` pays that part in USDC through the
ReferralRouter. The leader and the FeeRouter pay none. Shares cannot be transferred (`SharesNotTransferable`), so the fee cannot be
netted between holders or skipped through the leader. See `docs/knowledge/performance-fee.md`.

## Trust model

| Actor | Can | Cannot |
|---|---|---|
| Leader | trade (key or strict orders), move USDC between Core and HyperEVM, rotate key, track HLP, close the vault | withdraw depositors' funds, drop below min share (checked on the shares left after the leader's withdrawal or transfer, and on the supply after each deposit), leave a stopped vault at another price than everyone else, reuse a key address |
| API key | trade any market at any price, move funds between the account's dexes and spot, deposit the account into any Hyperliquid vault, stake HYPE, supply to lending, change the account mode | withdraw, transfer to another address, add keys |
| Platform owner | change settings for **new** vaults, change the live platform parameters (`setTunables`) within the factory's fixed bounds, withdraw FeeRouter funds | change an existing vault's terms (no upgrade path, no admin on vaults) |
| Anyone | `activate`, process withdrawals, `closeFor` (incl. retry rounds), checkpoint, trigger the stop when conditions hold, `emergencyClose`, `distribute`, `revokeAgent`, `sellUntrackedSpot`, `reactivate` a listed perp with a position or a listed token with ≥ 10 USD off the tracked list, `approveBuilder` at a rate no higher than the vault's (a raise is the leader's), `recover` money the key moved within the account, `VaultAccount.investPending` | anything else |

Agent mode is trust-based. The key can move money out of the account by trading against the leader: buying a
token the leader created, or trading a thin market against the leader's other account. The contract cannot limit
what an API key signs. Money the key only moves *within* the account comes back through `recover`; where only the key
could have put it (an untracked Hyperliquid vault, staking, lending), `recover` also stops the vault, which revokes the
key, so it cannot park the money again each time a lock ends. Strict mode has no key. An API vault is on the leader's
conscience (owner decision 2026-12-27): the site shows it no outside-funds or account-mode notices; those panels and the
`reactivate` hint are for public vaults. Every known risk, with its status and the test that covers it, is one row of
`docs/knowledge/open-risks.md` (API vaults: R3, R8a, R9, R15).

## External dependencies

| Dependency | Used for |
|---|---|
| `hyper-evm-lib` (Obsidian Audits, MIT) | CoreWriter actions, precompile reads, HyperCore simulator for tests |
| OpenZeppelin 5.4 | ERC20, Clones, Ownable2Step, SafeERC20, ReentrancyGuard |
| `@nktkas/hyperliquid` | Hyperliquid info/WebSocket/exchange API in the terminal |
| `lightweight-charts` | Price chart |
