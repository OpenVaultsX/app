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
| `OpenVault` | One vault. Shares, `claimHeld`, `checkpoint`, `triggerEmergency`, `emergencyClose`, views (`state`, `withdrawal(id)`, `lists()`). EIP-1167 clone. The deposit and withdrawal functions are one-line stubs forwarded by DELEGATECALL to `OpenVaultQueue`; the leader, trading and recovery functions (and `revokeAgent`, `emergencyCancel`) to `OpenVaultOps`. |
| `OpenVaultQueue` | Deposits and the withdrawal queue (`deposit`, `depositWithPermit`, `withdraw`, `processWithdrawal`, `closeFor`). A deposit mints its shares at once and also pays a few waiting withdrawals (`ON_THE_SIDE`, 5) with the USDC it brings. A withdrawal fixes its amount at once and is paid in the same call when HyperEVM holds the USDC. |
| `OpenVaultOps` | Leader, trading and recovery functions. Both modules are deployed once and shared by every vault, and run on the calling vault's storage. All three inherit `OpenVaultBase` (all storage and shared helpers) and declare no storage of their own. The split keeps each under the 24 KB limit. |
| `CoreRecovery` | External library: `recover(kind, args)` brings money back from places on the vault's own HyperCore account that the NAV does not count (untracked Hyperliquid vault, HIP-3 dex, staking, sub-account, lending, account mode, a sub-account's HIP-3 dex). |
| `CoreValuation` | External library: values the HyperCore account (spot USDC, perp account value per dex, tracked spot at the same coin's perp oracle, HLP/vault equity, minus USDC owed to HyperCore lending) and the notional a withdrawal's share of positions would close. |
| `CoreOrders` | External library: closes a fraction of a perp position (reduce-only IOC priced off the worse of oracle and mark) and of tracked spot and HyperCore vault balances, for `withdraw`, `processWithdrawal`, `closeFor` and `emergencyClose`, and sells untracked spot tokens after a stop (`sellUntrackedSpot`); oracle price-band check; HyperCore tick rounding. |
| `VaultFactory` | Validates params (caps include `MAX_CLOSE_SLIPPAGE_BPS` 3%, `MAX_PRICE_BAND_BPS` 2%, `MAX_LOCKUP` 7 days, `MAX_LIQUIDITY_BUFFER_BPS` 20%), takes the creation fee in HYPE, clones and initializes vaults. Owner (multisig) sets platform settings for new vaults, including the strict-mode spot allowlist (`setSpotMarket`). |
| `FeeRouter` | Platform treasury: holds HYPE creation fees, the optional USDC fee on deposits (`setPlatformEntryFee`, new vaults only, max 1%) and performance-fee shares. Only the owner withdraws (`withdrawHype`, `withdraw`, `redeemVaultShares`). |
| `VaultAccountFactory`, `VaultAccount` | One personal HyperCore account per user for depositing into Hyperliquid's own vaults. The first deposit creates the account and only arrives (HyperCore refuses actions from an account created in the same block); anyone calls `investPending()` from the next block to put it into the vault the owner chose. Later deposits go in at once. |

## Key flows

### 1. Creation
```
leader → factory.createVault{value: creationFee + HYPE for Core gas}(params, seed USDC)
  factory: creationFee HYPE → FeeRouter, seed → clone, clone.initialize()
  vault: mints seed shares (minus dead shares), bridges the whole seed to its Core perp account (the first credit
         creates the account, HyperCore keeps 1 USDC; the rest is margin at once), bridges gas HYPE
from the next block, the first call that needs it (deposit, withdrawal, order, stop, recover) activates the
vault first; activate() (anyone) does it on its own; it reverts (NotActivated) while the account is short of the seed
by more than MAX_ACTIVATION_CUT (5 USDC): the seed is still on its way
  leader's shares cut to what the seed is worth on Core: the share price starts at exactly 1 (HyperCore's account
  fee comes out of the seed; sharePrice() reports that price before activation too)
  CoreWriter setAbstraction(standard) · approveBuilderFee(platform builder) · addApiWallet(leader key) [Agent mode]
browser: the new API key signs setReferrer(platform code) on the Hyperliquid API   [Agent mode, best effort]
  (no CoreWriter action sets a referrer; the platform earns 10% of the vault's fees, the vault pays 4% less)
```

### 2. Deposit (one transaction)
```
deposit(assets, maxPrice) or depositWithPermit(assets, maxPrice, deadline, v, r, s)
  performance fee crystallized first · live share price; above maxPrice → revert (Slippage)
  platform fee → FeeRouter · shares minted at once for the rest after the entry fee (which stays in the vault)
  depositor's lockedUntil = now + lockupSeconds (if set)
  the USDC pays a few waiting withdrawals first (ON_THE_SIDE, 5), then goes to the vault's Core perp account,
  except liquidityBufferBps of the NAV kept on HyperEVM
```
`NAV = EVM USDC − payouts held for their owners − owed to withdrawers + USDC sent to Core this block + CoreValuation.coreValue(...)`.
`coreValue` subtracts USDC the vault owes HyperCore lending (`borrowLendUserState`, read with a fixed 30k gas
allowance; a failing read means no debt).
A failed precompile read reverts — never zero (except a tracked spot token's oracle, read with a fixed gas allowance:
while it fails the token counts as zero and deposits revert with `OracleUnavailable`). USDC sent to HyperCore counts as
`pendingToCore` until HyperCore's value rises by half of it, for at most `CORE_CREDIT_BLOCKS` (10): CoreDepositWallet
credits it as a CoreWriter action, "delayed onchain for up to a few seconds" (knowledge X2, W5).

### 3. Withdrawal (amount fixed at once, paid in order)
```
withdraw(shares, minAssets, markets)
  reverts while the shares are locked (SharesLocked) · performance fee crystallized first · live share price
  gross > free USDC (HyperEVM cash + free Core USDC − already owed), or with the holder's own withdrawals that
  closed nothing today > 10% of the holder's position (UNCLOSED_WITHDRAWAL_BPS, UNCLOSED_WINDOW 1 day, per holder)
    → its share of positions is to be closed; it pays closeFeeBps × its share of the notional (kept by the vault)
      strict: also holds back (closeSlippageBps + TAKER_FEE_BPS 5) × notional; settled to the measured cost below
      agent:  also pays TAKER_FEE_BPS × notional; no slippage (the key's trading cannot be told apart)
  below minAssets → revert (Slippage)
  shares burned (for the leader: minimum share checked on what is left), amount owed fixed (cumAssets), Withdrawn
  pay withdrawals strictly in order (payHead, cumPaid) while HyperEVM cash covers them
  not paid → start closing its share of `markets` if it must, then ask Core for the free USDC the queue needs
  (spot minus holds + withdrawable), once per block
processWithdrawal(id, markets)  — anyone, a block later
  pays in order while HyperEVM cash covers it · USDC still missing and free USDC cannot cover it → closes what
  is missing (below) · asks Core again for the free USDC the queue needs; a later call pays
closing (withdraw, processWithdrawal, or closeFor(id, markets) to drive it by hand)  — anyone
  closes the withdrawal's share market by market (as many per call as fit), each market once per round,
  plus tracked spot and unlocked HyperCore vault balances · reduce-only IOC off the worse of oracle and mark
  round done and USDC still missing → after CLOSE_RETRY_DELAY (30 s) a new round sized to what is missing (+10%),
  free · a withdrawal made without closing also gets closes if the free USDC it counted on is gone
```
In strict mode the vault closes its own markets, all in one call, whatever the caller lists. In Agent mode `markets`
is any list of perps with positions (from the Hyperliquid API); later calls can close the rest. A withdrawal whose
round closed nothing while perp positions were open (`tried` false) cannot trigger the overdue stop. Retry rounds
widen the band by `closeSlippageBps` each round, up to 300 bps.

Closing cost (strict mode). When the request sends its closes, the vault records the perp dexes' realised USD
(`rawUsd` summed over its dexes, plus `perpOut`, the USD the contract itself moved to spot), the realised USD the closes
would add at this block's mark (`expected`), and a hash of every listed position as the closes, filled in full, leave
it. `processWithdrawal` settles it from the next block: cost = expected − Δrealised, clamped to [0, held]. It counts
only if every position matches the hash, no strict order was sent from CORE_CREDIT_BLOCKS before the closes on, no
other closes were sent since (and none within CORE_CREDIT_BLOCKS before), no funding hour passed (knowledge M6), and at
most CORE_CREDIT_BLOCKS passed. Otherwise the cost is 0. The rest of what was held back is owed as a new withdrawal
record (`CloseCostSettled`).

### 4. Trading
Strict mode (site: "Public vault", rules on-chain) is the main mode and the create form's default; Agent mode is
shown as "API vault", only for depositors who trust the leader or the leader's own money.
- **Agent mode** (site: API vault): the leader's API key (generated in the browser, address registered by the contract via CoreWriter
  action 9) trades through the Hyperliquid API. A key address is never reused (replay protection after nonce pruning).
- **Strict mode**: no Hyperliquid key exists. The leader, or a trading key the leader sets with `setTrader(key, expiry)`
  (at most MAX_TRADER_TTL, 180 days; HYPE sent along goes to it for gas; only `placeOrder`, `cancelOrder`,
  `moveUsdc`), calls `vault.placeOrder`, which checks the listed market, price within `priceBandBps` of the
  oracle and size within `maxOrderNotionalBps` of NAV, then sends it via CoreWriter (delayed a few seconds).
- Only Strict mode keeps a market list (the whitelist), chosen at creation and never changed afterwards: validator-operated perps, and spot pairs the factory allows (`VaultFactory.setSpotMarket`). Each spot pair is mapped to the perp of the same coin; its orders are banded by that perp's oracle and its token is valued at that oracle only (no spot-book price). HIP-3 perps only of dexes the platform allows (`VaultFactory.setHip3Dex`, USDC collateral): their dex then counts in the NAV; orders are banded by the mark and the mark by the deployer's oracle (`CoreOrders.requireInHip3Band`); `moveDexUsdc` (leader or trading key) moves margin between the main dex and the HIP-3 dex, keeping at most `HIP3_MAX_SHARE_BPS` (25%) of the NAV there; payouts sweep a dex's free USDC back (`_sweepDexes`). The deployer can still halt a market and settle at its mark (knowledge H3): trust in the deployer remains. Agent mode trades anything.

### 5. Emergency stop
Triggers: leader closes the vault · a withdrawal unpaid for 1 day that tried to close (or found no perp position) and
that neither HyperEVM cash nor free Core USDC can pay with every one before it · price below the daily checkpoint ×
(1 − maxDrawdownBps), or below the highest daily checkpoint by 2 × maxDrawdownBps (capped at 90%), seen for
PRICE_CONFIRM_DELAY (10 min) by sightings (`triggerEmergency` calls, anyone's) at most PRICE_CONFIRM_DELAY / 4 apart
(maxDrawdownBps = 10_000 turns this trigger off; the site's default) · `recover` finding money only the API key could
have moved (Agent mode). The stopping transaction: API key replaced by a fresh address derived from the vault and a
counter (`revocations`; anyone can resend with `revokeAgent`), deposits and withdrawal requests closed, the resting
orders passed in cancelled, and reduce-only IOC closes for 100% of every position (a strict vault's own markets, an
Agent-mode vault's listed ones, tracked spot, HyperCore vault balances) at a 0.5% band from oracle and mark.
Afterwards anyone may `emergencyClose(markets)` what did not fill (once a minute per market, band widening 0.5% an
hour up to 5%), `emergencyCancel`, `withdrawFromCore` and `sellUntrackedSpot(token, spotIndex)` (25% per step under
the highest spot price seen for it). Withdrawals requested before the stop are paid at their fixed amounts. Once only
dust (< 10 USD per dex, spot token and HyperCore vault) is left, `distribute(maxHolders)` brings HyperCore's USDC to
HyperEVM, waits CORE_CREDIT_BLOCKS for it, fixes `finalPrice` = (cash − owed) / all shares, and pays the holder list
(`_holders`, kept on mint since shares cannot be transferred) in batches from `distributeCursor`, burning each
holder's shares and paying their performance fee to the leader and the platform as a withdrawal would. A refused
payout is held for `claimHeld`. Everyone, the leader too, gets the same price, so there is no leader exit delay.

### 6. Performance fee
Per depositor, at withdrawal, as on Hyperliquid's vaults: performanceFeeBps of the gain above the holder's average
entry price (`entryPrice`, set by deposits), moved as shares to the leader and the FeeRouter before the rest is burned.
The leader and the FeeRouter pay none. Shares cannot be transferred (`SharesNotTransferable`), so the fee cannot be
netted between holders or skipped through the leader. See `docs/knowledge/performance-fee.md`.

## Trust model

| Actor | Can | Cannot |
|---|---|---|
| Leader | trade (key or strict orders), move USDC between Core and HyperEVM, rotate key, track HLP, close the vault | withdraw depositors' funds, drop below min share (checked on the shares left after the leader's withdrawal or transfer, and on the supply after each deposit), leave a stopped vault at another price than everyone else, reuse a key address |
| API key | trade any market at any price, move funds between the account's dexes and spot, deposit the account into any Hyperliquid vault, stake HYPE, supply to lending, change the account mode | withdraw, transfer to another address, add keys |
| Platform owner | change settings for **new** vaults, withdraw FeeRouter funds | touch existing vaults (no upgrade path, no admin on vaults) |
| Anyone | `activate`, process withdrawals, `closeFor` (incl. retry rounds), checkpoint, trigger the stop when conditions hold, `emergencyClose`, `distribute`, `revokeAgent`, `sellUntrackedSpot`, `recover` money the key moved within the account, `VaultAccount.investPending` | anything else |

Agent mode is trust-based. The key can move money out of the account by trading against the leader: buying a
token the leader created, or trading a thin market against the leader's other account. The contract cannot limit
what an API key signs. Money the key only moves *within* the account comes back through `recover`; where only the key
could have put it (an untracked Hyperliquid vault, staking, lending), `recover` also stops the vault, which revokes the
key, so it cannot park the money again each time a lock ends. Strict mode has no key.

## External dependencies

| Dependency | Used for |
|---|---|
| `hyper-evm-lib` (Obsidian Audits, MIT) | CoreWriter actions, precompile reads, HyperCore simulator for tests |
| OpenZeppelin 5.4 | ERC20, Clones, Ownable2Step, SafeERC20, ReentrancyGuard |
| `@nktkas/hyperliquid` | Hyperliquid info/WebSocket/exchange API in the terminal |
| `lightweight-charts` | Price chart |
