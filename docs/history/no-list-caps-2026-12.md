# Design: no caps on a strict vault's markets

Status: implemented; live on the mainnet platform deployed 2026-12-26 (every contract new). Branch `feat/no-market-caps`.
Later changes (history below is unchanged): `MAX_TRACKED_SPOTS` (8) caps a strict vault's tracked tokens again since
review 18 (R18-1), and a strict vault's list is written while it is a draft (`listMarkets`, then `start`); see
`docs/SECURITY_REVIEW.md`, "Draft public vaults". The closing-cost holds and `closeFor` named below are gone (pay at
fulfilment).
Replaced the per-vault list caps `MAX_MARKETS` (6), `MAX_TRACKED_SPOTS` (8), `MAX_PERP_DEXES` (8) for Strict (Public)
vaults (API vaults keep the last two). Needed a new OpenVault implementation and a new VaultFactory (the factory's
`implementation` is immutable). This document is the design and its history; the function and constant names in "Why
the caps exist" are those of the code before the change. The current state of the risks it touches is in
`docs/knowledge/open-risks.md`: R12 (gas), R21 (tunables), R22 and R23 (fills after a prune), R24 (balances counted
from activation).

## Why the caps exist

Every list is walked in full inside one transaction, and a HyperEVM small block holds 3M gas (knowledge W9):

| Walk                             | Per item (chain gas, estimate)            | Where                                                          |
| -------------------------------- | ----------------------------------------- | -------------------------------------------------------------- |
| Position read for the mark check | ~12k (precompile 2000 + 65/byte)          | every deposit and withdrawal (`requireMarksNearOracle`)        |
| Close of an open perp            | ~150–300k (reads + one CoreWriter action) | withdrawal round, stop step (`closeAll`, `_closeStep`)         |
| Spot balance + oracle            | ~25k when held, ~12k when empty           | every NAV read (`coreValue`, `closableValue`, `spotOraclesOk`) |
| Spot sale                        | ~100k (reads + CoreWriter)                | withdrawal round, stop (`closeRest`)                           |
| Dex margin summary               | ~12k                                      | every NAV read                                                 |

A withdrawal closing 6 perps measured about 2.15M (audit M-9). Removing a cap without changing the walks lets a vault
grow past a block and freeze withdrawals and the stop.

## Principle

Cost must follow what the vault **holds now**, not what it may trade. A strict vault sees every order it sends, so the
contract itself can keep the "held" sets. Anything that does not fit one call is finished by more calls that anyone
may send (the site sends them from the browser; no keeper).

## Changes

1. **Listed vs active.** `_markets` (listed at creation) has no cap; it is only a permission list (`isMarket`).
   New `_active` list of assets that may hold something: a perp market enters on its first non-reduce-only order; a
   spot pair on its first buy; a HIP-3 dex when USDC is moved to it (`moveDexUsdc`). `prune(asset)` (anyone) removes
   an asset whose position or balance is zero and which has no resting order the vault counts (below).
2. **Resting orders per asset.** Every resting (non-IOC) opening order already needs a client id (`restingOpenOf`).
   Extend to spot buys, and keep `restingCount[asset]`; `cancelOrder` releases. An asset with a counted resting order
   cannot be pruned, so a later fill is never missed.
3. **Walks over `_active` only:** mark check, positions hash, NAV spot and dex terms, `closableValue`, `onlyDust`.
4. **Closing in chunks.** A withdrawal round and a stop step send at most `CLOSES_PER_CALL` orders (perp closes and
   spot sales together, sized from the gas table; target ≤ 2.5M per call) and remember per asset what was sent this
   round (`_closedInRound`, as Agent mode does). The round is done when every active asset was sent. `closeFor` and
   `emergencyClose` continue it; the site calls them until done.
5. **Closing cost.** It is measured only when the whole first round went out in one call (as today); a round that
   needs more calls keeps the worst case already held back (`UNMEASURED`), which the withdrawer was quoted.
   (Replaced by the second review: a round is measured over all its calls; see "Second review fixes".)
6. **Creation.** A long market list costs gas at creation (~60k a market). Lists that do not fit a small block are
   created in a big block (30M, the creator enables big blocks once, `evmUserModify`); the site says so.
7. **Agent (API) vaults** keep leader-declared lists (the contract cannot see an API key's trades). Their caps stay as
   a gas bound, since every NAV read walks them; a leader can untrack an item whose balance is zero.

## As implemented (2026-12-25)

`CLOSES_PER_CALL` = 8. Deviations, with reasons, in `docs/SECURITY_REVIEW.md` ("No caps on a strict vault's
markets"): a withdrawal whose round needs more than one call sends none of it itself (its own walks already take most
of a block) and keeps the worst case; an unfinished round goes on even once the withdrawal is paid; a chunk counts
every market it takes, closed or flat; prune leaves dust below 10 USD (anyone can send a token or USDC to the account);
the positions hash is a sum over open positions; tracked tokens keep their decimals. Agent-mode untracks:
`untrackSpot`, `removePerpDex`, `untrackCoreVault` (the last in both modes).

## Tests

- Replace `M9_MarketsFitASmallBlock` with a vault listing 60 markets, 25 of them open plus 10 spot balances: every
  deposit, withdrawal call, `closeFor`, stop step and `emergencyClose` under the simulator budget for 2.5M chain gas;
  the withdrawal is paid after the follow-up calls.
- Prune: refused with a position, a balance or a counted resting order; allowed after release; a fill after prune is
  impossible.
- Round bookkeeping: no asset closed twice in a round; a round spread over calls closes the same fraction everywhere.
- Full suite, invariants and fuzz campaigns as for the last release.

## Owner decisions, 2026-12-25 (second pass, after the caps change lands): implemented

1. **Exposure cap per vault.** `MAX_EXPOSURE_BPS` becomes a creation parameter `maxExposureBps` (fixed for the vault's
   life). The site shows it as the vault's risk level. A value of 50x or more means "no cap": the check is skipped.
2. **No mark-band pause.** Remove `MARK_BAND_BPS` and the deposit/withdrawal pause. Instead price each side at the
   worse price for the person entering or leaving: a deposit values held perps at the higher of mark and oracle for
   longs (lower for shorts) so shares cost at least fair value; a withdrawal at the other side. A pushed mark then
   gains nobody anything.
3. **No unclosed allowance.** Remove `UNCLOSED_WITHDRAWAL_BPS` / `UNCLOSED_WINDOW`. Every withdrawal is paid at once
   from free USDC (as far as it goes) and closes the leaver's share of positions (slices under the 10 USD exchange
   minimum are skipped), and the leaver pays that closing (close fee + held-back worst case, refunded after
   measurement). The leader's lock-up is the tool against fast in-and-out money.
4. **Platform-tunable parameters** (VaultFactory, owner = Safe), read by every vault, including vaults created before
   a change, each within hard bounds written in code: `minWithdrawal`, `takerFeeBps`, `closeSlippageCapBps`,
   `closeRetryDelay`, `maxTraderTtl`, `coreCreditBlocks`. Changes emit events; the site's terms show the live values and
   say the platform may tune them within the bounds.
5. Keep `WITHDRAWAL_GRACE`, `PRICE_CONFIRM_DELAY` and the emergency constants. The independent review must attack every
   block/time window (`CORE_CREDIT_BLOCKS` above all: what happens if HyperCore is slower than the window).
6. **At most 30 active assets in a strict vault** (perps and tokens together, `MAX_ACTIVE`); a 31st opening order or
   buy reverts. API vaults: no cap. Basis: knowledge V9 (median Hyperliquid vault holds 2 positions; the ones above 30
   are market-making strategies that would use API mode). The create form says so when choosing the mode.

### As implemented (2026-12-25, second pass)

All six items are in the contracts on this branch; details, gas table and risks (OD-1 to OD-9) in
`docs/SECURITY_REVIEW.md`, "Owner decisions of 2026-12-25"; parameter bounds in `docs/PARAMETERS.md` section 2a.
Deviations and choices, with reasons:

- Item 1: the factory takes 10_000 (1x) to 500_000 (50x) in strict mode; nothing above 50x is accepted, so "no cap"
  has one value (`NO_EXPOSURE_CAP_BPS`). Agent mode ignores the field, as it does `priceBandBps`.
- Item 2: only deposits and withdrawals use the worse side (`CoreValuation.markSkew`, which reads the same position,
  mark and oracle the band check read). The drawdown stop, `sharePrice`, order sizing and the in-flight accounting
  keep the mark: a worse-side NAV there would let a pushed mark start drawdown sightings either way and could make a
  landed deposit look in flight. A new view `quotePrices()` gives the site both prices for `maxPrice` / `minAssets`.
- Item 3: the close fee is charged on the share's whole notional, skipped slices included (as for closing
  withdrawals before); the held-back worst case comes back in full when nothing was sent. With every withdrawal
  closing, two withdrawals within `coreCreditBlocks` leave the later one unmeasured, so it keeps the worst case
  (OD-2).
- Item 4: one setter, `setTunables(PlatformTunables)`, with one event `TunablesSet` carrying all six values, rather
  than six setters; bounds as proposed (minWithdrawal 1–100 USDC, takerFeeBps 0–20, closeSlippageCapBps 100–500,
  closeRetryDelay 10 s–10 min, maxTraderTtl 1–180 days, coreCreditBlocks 5–60). A `maxTraderTtl` change applies to
  the next `setTrader`; a key already set keeps its expiry.
- Item 5: every window now reads `coreCreditBlocks`; OD-1 lists what a value shorter than HyperCore's delay breaks
  (prune and in-flight deposits above all). No fixed floor was added at this pass, since the owner set 5–60; the
  independent review added floors for prune and in-flight deposits (risk R21).
- Item 6: `MAX_ACTIVE` = 30 measured at 22 perps + 8 tokens and 25 + 5 with marks off the oracle: deposit 1.75M,
  withdrawal 1.87M, a withdrawal whose 8-market round goes out in the call 2.07M, every follow-up call under 1.1M.

## Independent review fixes (2026-12-25)

Findings and fixes in `docs/SECURITY_REVIEW.md`, "Independent review of the branch". What changes in this design:

- **Prune and late fills (H-1).** `prune` waits at least `PRUNE_FLOOR_BLOCKS` (30) after a market's last opening
  order or cancel, whatever `coreCreditBlocks` says. A fill that still lands after a prune is brought back by
  `reactivate(asset)` (anyone; listed perps; also after a stop and past `MAX_ACTIVE`), and a strict `emergencyClose`
  takes any listed perp named that holds a position outside the active set. "A fill after prune is impossible" (Tests,
  above) no longer holds; it is recoverable instead. Spot tokens (H-2): fixed by the owner's choice, below.
- **Rounds count orders, not markets (H-3).** A round call sends at most `CLOSES_PER_CALL` orders; a market with
  nothing to send (flat, empty, a slice under 10 USD) costs its reads and no place. A round is measurable when its perp
  slices fit one call (tokens do not count: spot sales leave the measurement alone). The withdrawal call sends the
  round only while the vault holds at most `CLOSES_PER_CALL` active assets (gas); otherwise the next call sends it and
  is measured. Leader activity in the window makes an unmeasured round cost a non-leader nothing; the hold is capped
  at 5% of the withdrawal.
- **A cursor, not marks; calls stop at the 8th order (RA-6, 2026-12-26).** A call that walked on past its 8th order
  through every market left, writing `_closedInRound` for each, reached 3.07M with 27 perps and 3 tokens. A strict
  round now keeps one cursor (`_walk`: withdrawal id, perps and tokens walked) instead of a mark per market, stops at
  its 8th order or after 16 markets looked at (`CoreOrders.MARKETS_PER_CALL`), and only one round is partly sent at a
  time (`closeFor` / `processWithdrawal` go on with it); `prune` waits until it is out, so the lists only grow
  meanwhile and each market is walked once. A market with nothing to send still costs no order, but it costs a look:
  a flat 9th market now takes one more call (measured as one round, so only time). Agent mode keeps its marks.
- **One measurement at a time (M-1)** replaces "a round that needs more calls keeps the worst case" for overlapping
  withdrawals: another withdrawal's closes wait until the running measurement settles (a block or two).
- **Payments per call (L-1):** 5 in a withdrawal or deposit, 10 in `processWithdrawal` / `distribute`.
- **In-flight deposits (L-2):** at least 10 blocks, fixed per deposit when sent.
- **Pricing (Info):** deposits and withdrawals both revert while the vault is worth nothing at the leaver's side; the
  close fee and hold are charged only on slices the closes send.
- **Modules (size):** deposits run in `OpenVaultStop`, the distribution in `OpenVaultQueue`.

## Mainnet deploy of 2026-12-26: required settings (owner, 2026-12-25; done)

- **Builder fee on.** Deploy the factory with `BUILDER` = the platform's fee address (where fees collect) and a max
  fee rate (`BUILDER_MAX_FEE_RATE`, tenths of a bp), and set `NEXT_PUBLIC_BUILDER_FEE` on the server. The first
  mainnet factory (2026-12-24) had builder `0x0` (fees off); the platform deployed 2026-12-26 has it on. The builder
  fee is added on top of Hyperliquid's base fee, not carved out of it (knowledge V12). Before choosing the address check: the builder needs ≥ 100 USDC of perp
  account value on HyperCore (MAINNET_RUN role `B`), and builder fees accrue to that address's HyperCore account — a
  contract address (FeeRouter) can only use them through its own CoreWriter logic, so an EOA or the Safe is simpler.
- **Re-approval for existing vaults.** A vault sends `approveBuilderFee` at activation; `approveBuilder()` (done,
  2026-12-25) re-sends it with the factory's current builder and max rate, so a later `setBuilder` reaches vaults
  created before it. Anyone may call it when the factory's values differ from the vault's, the leader also to resend
  the same; a zero builder is a no-op.
- Builder fees apply only to orders sent through the HyperCore API (API vaults, the site terminal's key); a strict
  vault's CoreWriter orders (action 1) carry no builder field.

## Follow-up fixes (2026-12-25): H-2, exposure release, builder re-approval

Details and tests in `docs/SECURITY_REVIEW.md`, "Follow-up fixes". What changes in this design:

- **Prune of a token (H-2, owner's choice).** Besides the conditions above, a strict vault prunes a spot token only
  while no USDC is on hold on its spot account (`spotBalance(vault, USDC).hold == 0`: no resting spot buy of any token)
  and none of the token is on hold (no resting sell of it). A buy whose cancel silently failed keeps every token in the
  walks until it fills (the token then holds a balance and stays) or is really gone. Resting (GTC/ALO) orders stay
  allowed on every market. The `hold` meaning is knowledge P8 (live mainnet check); confirm on a vault account, testnet item 52; it was not yet in the knowledge file (testnet item).
- **Release on cancel.** `cancelOrder` releases a counted resting order (exposure notional and market count) only once
  it is `PRUNE_FLOOR_BLOCKS` blocks and 30 s old; an earlier cancel is sent and the order stays counted until a later
  call. Client ids are recorded with their placement block and time (`cloidPlaced`) and never reused.
- **Builder.** `approveBuilder()`, as in "Next mainnet deploy" above.
- **Modules (size):** `prune` and `approveBuilder` run in `OpenVaultStop`.

## Second review fixes (2026-12-25)

Findings and fixes in `docs/SECURITY_REVIEW.md`, "Second independent review". What changes in this design:

- **Closing cost (change 5 and H-3, replaced).** A strict withdrawal's first round is measured over all its calls,
  however many: baseline before the first call, expected USD and the positions hash (perp positions and token
  balances) summed over the calls, settled after the last. The withdrawal holds the measurement from its first try
  until settled; meanwhile no other withdrawal's closes, funds request or deposit to HyperCore go out, and any
  `processWithdrawal` / `closeFor` sends its next chunk. The baseline waits for a quiet account (at most
  4 × `coreCreditBlocks` blocks) and skips an hour's last 2 × `coreCreditBlocks` seconds. The measured quantity is the
  account's USD that only trading changes: realised USD of every perp dex, spot USDC and HyperCore vault equity, so
  token sales are measured and perp↔spot moves need no bookkeeping (`perpOut` removed).
- **Hold and estimate.** The hold is the whole worst case; a measured cost is charged in full. A window that cannot be
  measured keeps one fixed estimate from every withdrawer alike: half the hold, at most 5% of the withdrawal. The
  leader exception is gone.
- **Retry rounds.** `roundAt` is when a strict round's last call went out; no new round while the withdrawal's own
  measurement runs or within `coreCreditBlocks` of the last close. A strict `processWithdrawal` starts a retry with no
  market list.
- **Payments per call (L-1, again).** A deposit or withdrawal pays at most 3 queued withdrawals on the side (a
  withdrawal that sends its whole round itself: 1); `processWithdrawal` with a round 3. Measured with 8 perp dexes and
  a queue of 10: every call under 2.5M (deposit 2.29M, the largest).
- **reactivate** also takes a listed token holding at least 10 USD off the tracked list (anyone, past `MAX_ACTIVE`,
  after a stop); it and token prunes wait while a measurement runs.
- **Builder.** The factory caps the fee rate at 100 tenths of a bp; existing vaults take a raise only from their leader.
- **Views for the site.** `closeCost(id)` (held, keep, state) and `measuring()`.

## After the new factory is live: mainnet test cases (owner, 2026-12-25)

- Run the mainnet scenarios again on the new factory (docs/MAINNET_RUN.md, updated for this version): public and API
  vaults, deposits, multi-step withdrawals with more than 8 positions, spot with a resting buy (the USDC `hold`
  guard, testnet item 52), HIP-3, the stop and distribution, prune/reactivate, builder fee, tunables.
- The vaults created for this are marked as **mainnet test cases** and kept out of the normal Discover list: a
  separate tab (e.g. "Test cases") lists them, each with a short note on what was done in it and links to the
  transactions, so anyone can see the features working on mainnet.
- Marking: a static list in the site (address, scenario, note, transaction links) unless the profile contract gets a
  tag; the vaults stay ordinary vaults on-chain.
- **Builder must be an EOA** (knowledge V10): builder fees are claimed with the user-signed `claimRewards`, which
  CoreWriter cannot send, so a contract (FeeRouter, the Safe) could never collect them. Use a dedicated wallet the
  owner controls: ≥ 100 USDC perp account value, standard account mode; claim periodically and forward to the
  FeeRouter or the Safe. (A FeeRouter-as-builder variant was built and rolled back on 2026-12-25 for this reason.)
