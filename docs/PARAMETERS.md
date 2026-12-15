# Parameters: who sets what, and what can never change

One list of every setting in the platform, for review before mainnet. The live values are on the `/admin`
page of the site; this file explains them.

The rule behind all of it: **the platform configures what new vaults may look like; nobody, including the
platform, can change a vault after it exists.** That is what lets depositors trust a vault without trusting us.

## 1. Deployment (`contracts/script/Deploy.s.sol`, environment variables)

| Variable | Meaning | Example |
|---|---|---|
| `OWNER` | Owner of VaultFactory, VaultAccountFactory and FeeRouter. Use a multisig. | Safe address |
| `CREATION_FEE` | HYPE a leader pays to create a vault (18 decimals). A fixed HYPE amount: its dollar value moves with HYPE. | `1500000000000000` (0.0015 HYPE, about 0.10 USD) |
| `PLATFORM_ENTRY_FEE_BPS` | Platform fee on each deposit into vaults created afterwards, paid in USDC to the FeeRouter. Max 100. Optional. | `5` (0.05%) |
| `PLATFORM_FEE_SHARE_BPS` | Platform share of each leader's performance fee. Max 5000. | `2000` (20%) |
| `BUILDER`, `BUILDER_MAX_FEE_RATE` | Builder code approved by new vaults; max fee in tenths of a bp. Optional. | `0x…`, `50` |
| `ACCOUNT_ENTRY_FEE_BPS` | Platform fee on deposits into native Hyperliquid vaults through us. Max 100. Optional. | `20` (0.2%) |

The script deploys FeeRouter, OpenVaultOps and OpenVaultQueue, the OpenVault implementation (pointing at both), VaultFactory, the VaultAccount implementation and
VaultAccountFactory, and writes the addresses to `contracts/deployments/<chainId>.json`.

## 2. VaultFactory: owner settings (apply to vaults created afterwards)

| Setting | Function | Bounds |
|---|---|---|
| Pause vault creation | `setCreationPaused(bool)` | — |
| Allow / refuse a trading mode | `setModeEnabled(mode, bool)` (0 = API vault, 1 = public vault) | — |
| Creation fee (HYPE) | `setCreationFee(wei)` | any |
| Platform share of performance fees | `setPlatformFeeShare(bps)` | ≤ 5000 |
| Platform fee on deposits (USDC) | `setPlatformEntryFee(bps)` | ≤ 100 |
| Platform fee on public (strict) vaults' orders: bps of each order's notional (size × limit price), paid by the vault as shares minted to the FeeRouter, on every order sent, filled or not. Stands in for a builder fee, which CoreWriter orders cannot carry. Off (0) by default | `setPlatformTradeFee(bps)` | ≤ 10 |
| Builder code | `setBuilder(address, maxFeeRate)` | — |
| FeeRouter | `setFeeRouter(address)` | non-zero |
| Limits on leaders' choices | `setLimits(FactoryLimits)` | each ≤ its hard cap, below |
| Ownership | `transferOwnership` → `acceptOwnership` (two steps) | — |

### Limits and hard caps

| Limit (`FactoryLimits`) | Default | Hard cap in code |
|---|---|---|
| `maxPerformanceFeeBps` | 5000 | 5000 (50%) |
| `maxEntryFeeBps` (leader's, stays in the vault) | 100 | 100 (1%) |
| `maxCloseFeeBps` | 100 | 100 (1%) |
| `maxCloseSlippageBps` | 300 | 300 (3%); at least 50 (`MIN_CLOSE_SLIPPAGE_BPS`) |
| `maxPriceBandBps` (strict mode) | 200 | 200 (2%) |
| `minLeaderShareBps` (floor leaders must commit to) | 0 | 5000 (50%); a leader may choose up to 9000 (90%, `MAX_MIN_LEADER_SHARE_BPS`) |
| `minSeed` | 100 USDC | floor 100 USDC |
| Lock-up (`lockupSeconds`, not in `FactoryLimits`) | — | 7 days (`MAX_LOCKUP`) |
| Liquidity buffer (`liquidityBufferBps`, not in `FactoryLimits`) | — | 2000 (20%, `MAX_LIQUIDITY_BUFFER_BPS`) |

Raising a hard cap needs a new VaultFactory.

## 3. Chosen by the leader when creating a vault (fixed for the vault's life)

| Parameter | Meaning |
|---|---|
| Name, symbol | Shown everywhere; ≤ 48 and ≤ 12 characters. |
| Mode | Public vault (orders checked by the contract) or API vault (trades through the Hyperliquid API; for trusted depositors only). |
| `performanceFeeBps` | Fee on each depositor's own gain above the average price they paid (`entryPrice`), taken at withdrawal as shares moved to the leader; the platform gets its share. |
| `entryFeeBps` | Leader's fee on deposits; stays in the vault for existing holders. |
| `closeFeeBps` | Paid by a withdrawer when positions are closed for them; stays in the vault. |
| `minLeaderShareBps` | Share of the vault the leader must keep. A deposit by someone else is refused unless L·10000 ≥ (S + shares minted)·m; a withdrawal by the leader unless (L − s)·10000 ≥ (S − s)·m, on the shares left after the burn (L leader's shares, S supply, s shares burned, m the minimum); a transfer by the leader is checked the same way, with S unchanged. |
| `maxDrawdownBps` | Fall below the daily checkpoint, or twice that below the highest daily checkpoint (at most 90%), seen continuously for 10 minutes (sightings by anyone at most 2.5 minutes apart), at which anyone can stop the vault. At least 3%; 10_000 (100%) turns it off. The site creates vaults with it off. |
| `closeSlippageBps` | Worst price from the oracle and mark for orders that close a withdrawer's share; 50 to 300 bps. Retry rounds widen it by itself each round, up to 300. In strict mode the withdrawer pays the measured cost, not this bound. |
| `lockupSeconds` | How long a depositor's shares are locked after their latest deposit: they cannot be withdrawn (`SharesLocked`). 0 to 7 days; the site form takes whole hours. Each deposit restarts the depositor's lock. |
| `liquidityBufferBps` | Share of the NAV that deposits leave as USDC on HyperEVM instead of sending it to the perp account, so withdrawals are paid in the same transaction. 0 to 20%; the site form takes a percentage. |
| `priceBandBps`, `maxOrderNotionalBps`, markets | Strict mode only: price band around the oracle, max order size as % of NAV (from the value that lets one order reach HyperCore's 10 USD minimum at `minSeed`, i.e. 1000 bps at 100 USDC, up to 10000), allowed markets (validator-operated perps, HIP-3 perps of allowed dexes and the spot pairs the factory allows, fixed at creation). |
| Initial API key | Address only; the private key never leaves the leader's browser. |
| Seed | Leader's first deposit, ≥ `minSeed`. |

After creation the leader can only: trade, bring USDC back from HyperCore and send it again (deposits go to HyperCore by themselves), rotate the API key (never
reusing an address), add HIP-3 dexes / spot tokens / HyperCore vaults to the NAV
(append-only; a strict vault only its own listed dexes and spot markets, an Agent-mode vault only spot pairs the
factory set before the vault was created), and close the vault (emergency stop).

## 4. Fixed in the OpenVault contract

| Constant | Value |
|---|---|
| Seed and deposits | bridged to the vault's Core perp account (1 USDC of the seed is HyperCore's account fee); deposits keep `liquidityBufferBps` of the NAV on HyperEVM and first pay waiting withdrawals |
| Minimum withdrawal | 10 USDC (unless withdrawing everything) |
| Unpaid withdrawal before anyone can stop the vault | 1 day |
| Drawdown checkpoint window | 1 day |
| Deposit and withdrawal pricing | at once, at the live share price (after any performance fee due); deposit reverts above `maxPrice`, withdrawal below `minAssets` |
| Waiting withdrawals a deposit pays with its USDC | up to 5 (`ON_THE_SIDE`) |
| Withdrawals paid per call | up to 30 (`MAX_PER_CALL`) |
| USDC asked from HyperCore for the queue | at most once per block |
| Activation waits for the seed | while the account is short of it by more than 5 USDC (`MAX_ACTIVATION_CUT`) |
| Withdrawals that close nothing, per day | up to 10% of each holder's own position (`UNCLOSED_WITHDRAWAL_BPS`, `UNCLOSED_WINDOW`, per holder) |
| Closing cost of a withdrawal | `closeFeeBps` kept; strict mode holds back `closeSlippageBps` + 5 bps and keeps only the measured cost (refund as a new withdrawal record); Agent mode charges `closeFeeBps` + 5 bps |
| USDC sent to HyperCore counted in flight | until HyperCore's value rises by half of it, at most 10 blocks (`CORE_CREDIT_BLOCKS`) |
| Closing retry round | 30 s after the last (`CLOSE_RETRY_DELAY`) |
| Drawdown confirmation | 10 min (`PRICE_CONFIRM_DELAY`) of sightings at most 2.5 min apart |
| Strict-mode trading key validity (`setTrader`) | at most 180 days (`MAX_TRADER_TTL`) |
| Most of the NAV on one HIP-3 dex (strict mode) | 25% (`HIP3_MAX_SHARE_BPS`) |
| Emergency stop | the stopping transaction cancels the given orders and closes 100% of every position (band 0.5%); `emergencyClose` closes what is left, at most once a minute per market, band widening 0.5% an hour up to 5% |
| Distribution after a stop | `distribute(maxHolders)` once only dust (< 10 USD per dex, spot token, HyperCore vault) is left and HyperCore's USDC has landed (10 blocks): one final price for every share; withdrawal requests are closed; the site pays 25 holders per call |
| Untracked spot after a stop (`sellUntrackedSpot`) | 25% of the token per step on its own book, at least 1 min apart per token, same band under the highest spot price seen for it |
| Max markets / HIP-3 dexes / spot tokens / HyperCore vaults | 32 / 8 / 8 / 4 |

Changing any of these means deploying a new implementation and pointing a new factory at it; existing vaults
keep the old code.

## 5. Native Hyperliquid vaults through us (VaultAccountFactory, owner only)

Each depositor gets one personal VaultAccount contract (created on their first deposit through us) with its own
HyperCore account, used for every Hyperliquid vault they enter. Later deposits go into the vault in the same
transaction; the first one creates the account and is put in from the next block by `investPending` (anyone can call it); Hyperliquid's lock counts per vault from the depositor's own last deposit; only the depositor can
withdraw, and only to their wallet. HyperCore keeps 1 USDC once, on the very first deposit, to open the account.

| Setting | Function | Bounds |
|---|---|---|
| Platform fee on deposits | `setPlatformEntryFee(bps)` | ≤ 100 |
| Stop all new deposits | `setDepositsPaused(bool)` | withdrawals are never stopped |
| Stop deposits into one Hyperliquid vault | `setTargetPaused(vault, bool)` | — |
| HYPE for each new account's Core gas | `setGasPerAccount(wei)` | paid from the factory's balance (top up by sending HYPE; `withdrawGas` takes it back) |
| FeeRouter | `setFeeRouter(address)` | non-zero |

## 6. FeeRouter (treasury, owner only)

`withdrawHype(to, amount)`, `withdraw(token, to, amount)` for USDC, and `redeemVaultShares(vault, shares,
minAssets)` for performance-fee and trade-fee shares (it withdraws at once; paid in the same call when HyperEVM holds the USDC,
otherwise anyone pays it with `processWithdrawal`).

## 7. Web app (`web/.env`)

| Variable | Meaning |
|---|---|
| `NEXT_PUBLIC_NETWORK` | `mainnet`, `testnet` or `local` |
| `NEXT_PUBLIC_BUILDER_FEE` | Builder fee the terminal attaches to orders, tenths of a bp (≤ the vault's approved max). |
| `NEXT_PUBLIC_REFERRAL_CODE` | Platform referral code the vault's API key applies after creation. |

## 8. Review checklist

- [ ] Owner is a multisig on all three contracts.
- [ ] Creation fee, platform shares, the trade fee on public vaults' orders (0 unless agreed) and limits agreed.
- [ ] Builder address and fee agreed; referral code created ($10k volume on the platform wallet).
- [ ] Platform fee on deposits into Hyperliquid vaults; HYPE budget for new accounts' gas.
- [ ] Testnet checklist (`docs/TESTNET_CHECKLIST.md`) passed.
