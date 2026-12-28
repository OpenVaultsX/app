# Design: permissionless referral codes

Status: implemented on branch `feat/referral-codes`; ships with the next platform redeploy (new OpenVault
implementation and modules, new VaultFactory, first ReferralRouter). Existing vaults and the first factory stay as
they are; the first factory is paused. Owner decisions of 2026-12-28 are folded in (two separate shares, a global
one-time referrer, the platform entry fee in millionths).

## Model

Like Hyperliquid's referral codes: anyone creates a code, the shares are fixed rules, accrual is automatic, the
owner of a code claims.

- **Codes are permissionless.** `ReferralRouter.register(code)`: 3–32 characters of `a-z0-9-` (upper case folded),
  first come first served, one code per address, kept for good. No approval, no per-partner table, no Safe action.
- **Leader code.** `VaultFactory.createVault(params, seed, key)` resolves the code to its owner and writes it into
  the vault as `leaderReferrer`, for good. The leader's own code is ignored (no share, no revert); an unknown code
  reverts `UnknownReferralCode`.
- **Depositor code.** `deposit(assets, maxPrice, key)` / `depositWithPermit(…, key, …)`: the vault asks the router
  to record the code's owner as the depositor's referrer, **once and for every vault** (`referrerOf[user]`, the
  router's). A later code is ignored, no revert; one's own code is ignored; an unknown code reverts. A user may also
  call `setReferrer(key)` on the router directly (the Referrals page).
- **What is shared, with whom** (one referrer per fee event: the payer's own referrer, read live from the router,
  else the vault's `leaderReferrer`; nobody when that would be the payer):

  | Fee | Referrer's share (bps of the platform's part) | Paid as |
  |---|---|---|
  | Creation fee (HYPE) | `referralShares.creationBps`, default 5000 | HYPE credited in the router |
  | Platform entry fee on a deposit (USDC) | `referralShares.entryBps`, default 10000 | USDC credited in the router |
  | Platform's part of a performance fee at a withdrawal | `referralShares.perfBps`, default 6000 | vault shares moved to the referrer |
  | Platform's part of a performance fee paid by `distribute` after a stop | `referralShares.perfBps` | USDC credited in the router |

  Each share is capped at 10 000 (100% of the platform's part). The cap is 100% and not less because a share is a
  share of the platform's part only: the leader's part of the performance fee (`fee − platformShares`) and what a
  leader or depositor pays are the same with or without a code, whatever the setting. The defaults are placeholders
  the owner confirms in the deploy config (`REFERRAL_*_SHARE_BPS`).
- **Copied at creation, like the other fee settings.** `referralEntryShareBps` and `referralPerfShareBps` are
  snapshotted into each vault (`PlatformParams`); `creationBps` is used by the factory only. Only the *referrer
  address* of a holder is read live (from the router), because that is what the global one-time referrer needs:
  a referrer set after the vault was created still applies to it. The leader referrer is a per-vault snapshot.
- **The platform entry fee is in millionths** (`platformEntryFeePpm`, `PPM = 1_000_000`, cap `MAX_PLATFORM_ENTRY_FEE_PPM
  = 10_000` = 1%, default 100 = 0.01%), so the owner can set it below 0.01%. The leader's entry fee and
  `VaultAccountFactory`'s fee stay in basis points (the account factory is reused, not redeployed).

## Why shares to the referrer at a withdrawal (point 6)

Vault shares are non-transferable (`SharesNotTransferable`), so the referrer's part of the performance fee cannot be
"credited in the router and redeemed later" without the router becoming a share holder that owes shares and later
USDC to many referrers across many vaults: every router withdrawal would create a withdrawal record owned by the
router, paid in USDC later with no attribution, and the router would need a second ledger per vault. Moving the
referrer's part of the platform's shares straight to the referrer, in the same `_update` that moves the leader's and
the platform's, keeps every vault invariant as it is: supply is unchanged (shares only change hands), the holder
pays exactly `performanceFeeBps` of their gain, the leader gets exactly their part, and the referrer appears in
`_holders` like the FeeRouter does, so `distribute` pays them after a stop.

The referrer is **not exempt** from the performance fee on those shares. They are given `entryPrice` blended at the
withdrawal price (`_blendedEntry`), so they pay the fee only on gains above the price their shares were worth when
credited, like any depositor, and a referrer who is also a depositor cannot use a 1-wei referral credit to make their
own deposits fee-free. After a stop no shares move, so `distribute` pays the referrer's part in USDC through the
router instead.

## Storage

- `ReferralRouter` (owned, Ownable2Step; the owner only allowlists factories): `codeOwner[key]`, `codeOf[owner]`,
  `referrerOf[user]`, `isFactory[factory]`, `isVault[vault]`, `usdcBalance[owner]`, `hypeBalance[owner]`,
  `totalUsdc`, `totalHype`.
- `VaultFactory`: `referralRouter` (immutable), `referralShares` (`ReferralShares {creationBps, entryBps, perfBps}`,
  `setReferralShares`, each ≤ `MAX_REFERRAL_SHARE_BPS`), `platformEntryFeePpm`.
- `OpenVaultBase` (appended): `referralRouter`, `leaderReferrer`, `referralEntryShareBps`, `referralPerfShareBps`,
  `platformEntryFeePpm` (replaces `platformEntryFeeBps`).

Vault bytecode: deposits, `distribute`, `claimHeld` and `checkpoint` moved from `OpenVaultStop` / `OpenVaultQueue`
/ `OpenVault` into a fourth module, `OpenVaultHolders`; `_record`, `_settleOpen`, `_settleCost` moved to
`OpenVaultBase`. Sizes after the change: OpenVault 24,148 B, Queue 23,598, Ops 24,018, Stop 18,819, Holders 20,807,
ReferralRouter 5,144, VaultFactory 16,823 (limit 24,576).

## Events

- Router: `CodeRegistered(key, owner, code)`, `ReferrerSet(user, referrer, code, setter)`,
  `Credited(referrer, vault, payer, kind, token, amount)` (`token` = USDC, or `address(0)` for HYPE; `kind` =
  `FeeKind {Creation, Entry, Performance}`), `Claimed(owner, to, usdc, hype)`, `FactorySet`, `VaultRegistered`.
- Factory: `VaultReferred(vault, referrer, code)`.
- Vault: `ReferralSharesPaid(referrer, user, shares, price)`; `PerformanceFeeTaken.platformShares` is the
  platform's part after the referrer's.

## Payout without keepers

The router credits balances in the same transaction as the fee (`creditUsdc` checks the USDC arrived: the
contract's balance must cover `totalUsdc + amount`; `creditHype` takes `msg.value`). The owner of a code calls
`claim(to)` whenever they like. Shares paid at a withdrawal are withdrawn from the vault like any holder's.

## Invariants (tests)

- `test/Referrals.t.sol`: unit tests for every path (no code, leader code, depositor code, both, self-referral,
  unknown code, second code keeps the first, caps, zero shares) and fuzz: for any entry fee and share, referrer part +
  platform part = the fee and a depositor with a code gets the same shares as one without; for any performance share,
  leader shares and the holder's fee are unchanged and referrer + platform shares = the platform's part.
- `test/invariant/VaultInvariants.t.sol`: `referral` and `claimReferral` actions; `invariant_referralLedger`
  (every credit matches the split the vault's settings give, one referrer per fee, router owes = credited − claimed,
  router holds ≥ what it owes, sum of balances = total, a referrer never changes once set); the FeeRouter's USDC
  equals the platform's part after referrals; the supply accounting counts referrers.
- `test/invariant/StrictRandomInvariants.t.sol`: a `referral` action (set through the router or with a deposit,
  unknown codes included) in the random campaign with alice as the leader referrer.

## Out of scope

- Hyperliquid's builder fee and Hyperliquid's own referral programme: paid by HyperCore to their own addresses,
  untouched.
- Attribution in the indexer (separate private repository): it reads the events above.
- A second wallet can register a code and refer the first: that amounts to a discount on the platform's part and is
  accepted (the platform's take is the only thing shared).
- Owner-side: the deploy's owner-calls batch must allow the new factory on the router (`setFactory`) before anyone
  creates a vault; a later factory needs the same call.
