# Hyperliquid facts

What HyperCore, HyperEVM, CoreWriter and API wallets do, each with its source. Decisions in this repo cite these
IDs (see [decision-tree.md](decision-tree.md)). Checked 2026-12-12.

Confidence: **C** confirmed by a primary source (official docs, official SDK code, official frontend code, Circle's
contract source, a live mainnet read); **I** inferred from primary sources, not stated outright; **U** unknown:
test on testnet (item in [TESTNET_CHECKLIST.md](../TESTNET_CHECKLIST.md)).

Sources (short names used below):
- I: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore (with the
  official L1Read.sol and CoreWriter.sol)
- T: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/hypercore-less-than-greater-than-hyperevm-transfers
- IT: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interaction-timings
- DB: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/dual-block-architecture
- AF: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/activation-gas-fee
- EX: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/exchange-endpoint
- NW: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/nonces-and-api-wallets
- AID: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/asset-ids
- TL: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/tick-and-lot-size
- ER: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/error-responses
- SA: https://hyperliquid.gitbook.io/hyperliquid-docs/trading/sub-accounts
- AAM: https://hyperliquid.gitbook.io/hyperliquid-docs/trading/account-abstraction-modes
- VD: https://hyperliquid.gitbook.io/hyperliquid-docs/hypercore/vaults/for-vault-depositors-legacy
- PY: official Python SDK https://github.com/hyperliquid-dex/hyperliquid-python-sdk (commit 8d8e554),
  `hyperliquid/exchange.py`, `hyperliquid/utils/signing.py`, `examples/`
- TS: @nktkas/hyperliquid 0.33.3 (web/node_modules), `esm/api/exchange/_methods/*.js`: `executeL1Action` vs
  `executeUserSignedAction`
- FE: the app.hyperliquid.xyz frontend bundles (downloaded 2026-12-12): which actions it signs with the agent key
- CDW: https://github.com/circlefin/hyperevm-circle-contracts/blob/master/src/CoreDepositWallet.sol
- TX5: mainnet tx `0xbeb4ff741eab84f4c0f2d2a5ca7cf2047c1bafb33b9be7e5abd2f02314994afa` (block 52770452, 1 Dec 2026)
  and `userNonFundingLedgerUpdates` for its sender `0xf8f7…125d`, read 2026-12-22 (GitHub issue #5)
- LIB: https://github.com/hyperliquid-dev/hyper-evm-lib (vendored at contracts/lib/hyper-evm-lib, commit e3cc676 = HEAD)
- TG/n: https://t.me/hyperliquid_announcements/n
- RPI: https://hyperliquid.gitbook.io/hyperliquid-docs/trading/robust-price-indices
- OR: https://hyperliquid.gitbook.io/hyperliquid-docs/hypercore/oracle
- MG: https://hyperliquid.gitbook.io/hyperliquid-docs/trading/margining
- VL: https://hyperliquid.gitbook.io/hyperliquid-docs/hypercore/vaults/for-vault-leaders-legacy
- PM: https://hyperliquid.gitbook.io/hyperliquid-docs/trading/portfolio-margin
- FU: https://hyperliquid.gitbook.io/hyperliquid-docs/trading/funding

## API wallets (agent keys)

"API" here means a key approved to sign actions for an account (`approveAgent`, or CoreWriter action 9 for a contract
account). It is not the read-only info API.

| ID | Fact | Source | Conf. |
|---|---|---|---|
| A1 | Actions are signed in one of two schemes: L1 actions (phantom agent, `sign_l1_action`), which an API wallet can sign for the account, and user-signed EIP-712 actions (`sign_user_signed_action`), which only the account's own key can sign. | PY signing.py; TS `executeL1Action` / `executeUserSignedAction` | C |
| A2 | An API wallet cannot: withdraw (`withdraw3`), send to another address (`usdSend`, `spotSend`, `sendAsset`), move perp↔spot with `usdClassTransfer`, delegate or undelegate (`tokenDelegate`), unstake (`cWithdraw`), approve agents or builder fees, convert to multi-sig. | PY examples: "Agents do not have permission to perform withdrawals / internal transfers"; python-sdk issue #159 ("Correct."); builder codes doc: "must be signed by the user's main wallet, not an agent/API wallet" | C |
| A3 | An API wallet can trade: order, cancel, modify, updateLeverage, updateIsolatedMargin, TWAP, scheduleCancel. | PY `examples/basic_agent.py`; FE | C |
| A4 | `agentSendAsset`: moves collateral between the account's own dexes and spot, optionally from a sub-account; the docs say "Destination must match the source address". **Live test 2026-12-12 (mainnet, unified account): an API wallet moved $1 of the master's spot USDC to the master's sub-account (destination = sub-account, accepted) and back (`fromSubAccount`, accepted).** So "same address" includes the account's own sub-accounts: an API key can move the account's money into a sub-account, and out again. | EX "Agent Send Asset"; live mainnet test (scratchpad subaccount-probe.mjs) | C (live) |
| A5 | `cDeposit2`: "Similar to deposit into staking, but can be signed by an agent." It cannot delegate (A2), so HYPE ends in the undelegated staking balance. | EX | C |
| A6 | `agentSetAbstraction`: an API wallet can switch the account (or a sub-account) to unified or portfolio margin. | EX; PY `examples/user_abstraction.py` | C |
| A7 | `vaultTransfer` (deposit into / withdraw from any Hyperliquid vault, including one another person leads) is an L1 action the official frontend signs with the agent key. | PY `vault_usd_transfer` uses `sign_l1_action`; FE `config-*.js` | I (strong; server side not seen) |
| A8 | `borrowLend` (supply, withdraw, **borrow**, repay) is an L1 action the frontend signs with the agent key. | TS `borrowLend.js` L1; FE `BorrowLendPage-*.js` | I (strong) |
| A9 | `createSubAccount`, `subAccountModify`, `vaultTransfer`, `createVault`, `vaultModify`, `vaultDistribute` are signed with the session agent key by the official frontend (`X3(…, agentWallet, null)`), so the server accepts them from an API wallet. Deploys (`spotDeploy`, `perpDeploy`) are paid from the account's balance. | FE bundle (SubAccounts, config, TradeAsVaultModal chunks, read 2026-12-12); PY | C (frontend uses the agent) |
| A10 | `subAccountTransfer` / `subAccountSpotTransfer` are L1 actions in both SDKs (`sign_l1_action`; TS `executeL1Action`), the scheme an API wallet signs. But the L1 scheme is not permission: the official frontend keeps L1 actions that are "not agent-compatible and must be signed by the account itself" (e.g. `activateOutcomeDeployer`). The frontend never sends `subAccountTransfer`: its master/sub-account transfer uses `sendAsset` with `fromSubAccount`, user-signed by the master. The Python SDK's `basic_agent.py` says "The agent does not have permission to transfer or withdraw funds." Live test 2026-12-12 (mainnet): an agent-signed `subAccountTransfer` and `subAccountSpotTransfer` were refused with "Action disabled when unified account is active" on a unified account; standard mode not tested. Moot for the threat: `agentSendAsset` does the same move (A4). | PY exchange.py, examples/basic_agent.py; TS `_methods/*.js`; FE Admin and config chunks (2026-12-12) | C (scheme); C-live (refused in unified mode); U (standard mode) |
| A11 | An API wallet can act for the account's sub-accounts and vaults it leads (`vaultAddress`): orders, cancels, leverage, TWAP, borrowLend, agentSetAbstraction. | NW: "A master account can approve API wallets to sign on behalf of the master account or any of the sub-accounts" | C |
| A12 | An API wallet added by a contract through CoreWriter action 9 has the same powers as one added with `approveAgent`. | I: "If the API wallet name is empty then this becomes the main API wallet / agent"; dojivaults audit A13 saw such agents trade on mainnet | I |
| A13 | Action 9 may have no effect if the agent address already exists on HyperCore ("Agent wallet must not be activated on hyperCore"); a transaction with no effect still succeeds on HyperEVM. | LIB issue #33 (third-party comment) | U |
| A14 | API wallet addresses should not be reused: signed actions can be replayed after nonce pruning. Agents are pruned when "the account that registered the agent no longer has funds". | NW | C |

## CoreWriter (HyperEVM → HyperCore actions)

| ID | Fact | Source | Conf. |
|---|---|---|---|
| W1 | Payload: version byte 1, 3-byte big-endian action id, then the ABI-encoded fields. Our library builds exactly that. | I; LIB CoreWriterLib.sol | C |
| W2 | Actions and ids: 1 limit order (price and size ×1e8; tif 1 Alo, 2 Gtc, 3 Ioc; cloid 0 = none), 2 vault transfer, 3 token delegate, 4 staking deposit, 5 staking withdraw, 6 spot send, 7 USD class transfer, 8 finalize EVM contract, 9 add API wallet, 10 cancel by oid, 11 cancel by cloid, 12 approve builder fee (decibps), 13 send asset (destination, subAccount, source dex, destination dex, token, wei; uint32 max = spot), 15 borrow lend (0 supply, 1 withdraw; wei 0 = all), 16 set abstraction (1 disabled, 2 unified, 3 portfolio margin; the user can be a sub-account), 17 outcome operation. Ids and encodings in LIB match. | I | C |
| W3 | Actions 1, 10, 11 have no sub-account field: a contract cannot place or cancel orders for its sub-account. It can move a sub-account's funds (13) and set its mode (16). | I (field lists) | I |
| W4 | A contract's own account cannot create a sub-account through CoreWriter: there is no such action. | I | C |
| W5 | Actions run after the EVM block ("EVM -> Core transfers are processed, then CoreWriter actions are processed") and "are delayed onchain for up to a few seconds". | IT; I | C (the two pages differ on the delay) |
| W6 | A failed action is silent to the EVM: the only event is `RawAction`, emitted before HyperCore runs it. Contracts must "assume that any CoreWriter action might be fallible". | I; official CoreWriter.sol | C |
| W7 | "The account performing the CoreWriter action must exist on HyperCore before the EVM block is built." An EVM→Core transfer in the same block does not help. | IT; AF | C |
| W8 | The order in which several actions from one transaction run is not documented. Observed: a vault transfer runs last. In TX5 the contract sent action 2 (out of a vault) and then action 7 (perp to spot); the ledger shows the class transfer at 22:00:33.404 and the vault withdrawal at 22:00:37.097, 3.7 s later. So an action that needs money a vault transfer of the same transaction brings (or takes away) finds the balance as it was. | TX5 | C (one transaction; vault deposits assumed the same) |
| W9 | Cost: CoreWriter burns ~25k gas, ~47k a basic call; small blocks hold 3M gas (1 s), big blocks 30M (1 min, opt-in per user with `evmUserModify`). | I; DB | C |
| W10 | "A transfer from HyperCore to HyperEVM costs 200k gas at the base gas price of the next HyperEVM block." Live read 2026-12-22: base fee 0.0875–0.1 gwei over the last 1024 blocks, so about 0.00002 HYPE per transfer. Without HYPE the account pays it in USDC: `0x8f38…d9f6` sent USDC to HyperEVM on 2026-12-22 with `fee` 1.001835 USDC (new-account fee included) and then 0.001308 USDC, `nativeTokenFee` 0, `feeToken` USDC. A transfer of the whole USDC balance then has nothing left for the fee (not checked on mainnet). | T; mainnet `eth_feeHistory`; `userNonFundingLedgerUpdates` of `0x8f38cc34603eda2bc4a856230586bc823654d9f6` | C |

## Read precompiles

| ID | Fact | Source | Conf. |
|---|---|---|---|
| P1 | Addresses and structs 0x800–0x814 (position, spotBalance, userVaultEquity, withdrawable, delegations, delegatorSummary, markPx, oraclePx, spotPx, l1BlockNumber, perpAssetInfo, spotInfo, tokenInfo, tokenSupply, bbo, accountMarginSummary, coreUserExists, borrowLendUserState, borrowLendReserveState, position2, outcomeStatus) match LIB. | I (L1Read.sol) | C |
| P2 | Reads return "the latest HyperCore state at the time the EVM block is constructed": actions sent in a block are not visible in that block. | I | C |
| P3 | A precompile call on invalid input reverts and uses all gas passed to it. | I; TG/382 | C |
| P4 | Units: perp price ÷10^(6−szDecimals), spot price ÷10^(8−base szDecimals); account value, margin, withdrawable, vault equity in 6 decimals; position size in 10^szDecimals; vault lock in milliseconds; USDC token weiDecimals 8. Our conversions match. | I (prices); live mainnet reads (the rest) | C (prices) / C-live (rest) |
| P5 | HIP-3 asset id = 100000 + dex×10000 + index; spot asset id = 10000 + spot index. | AID; live reads | C |
| P6 | `borrowLendUserState` (0x811) fails for an account that never used lending. | live mainnet read (earlier work) | C-live |

## Transfers, accounts, vaults

| ID | Fact | Source | Conf. |
|---|---|---|---|
| X1 | EVM→Core transfers are credited in the same L1 block, right after the EVM block. Core→EVM transfers are "queued on the L1 until the next HyperEVM block". | IT; T | C |
| X2 | USDC sent through Circle's CoreDepositWallet (`depositFor(..., dex 0)`) is credited by the wallet's own CoreWriter `sendAsset`, i.e. as an action (W5), not as a plain transfer. Measured 0.35–0.43 s after the EVM block on mainnet. | CDW source; live mainnet | C |
| X3 | A new account pays 1 quote token on its first incoming transfer. | AF | C |
| X3a | The new-account fee is taken from the first credit, in that token: a 64 HYPE transfer from `0x2222…2222` opened `0xb072…4809` on 2026-11-13 with `accountActivationGas` 0.0137686 HYPE (about 1 USD). A vault whose gas HYPE lands before its seed pays the fee in HYPE. | `userNonFundingLedgerUpdates` of `0xb0720157ce133519bcba208d12edd0a90d904809` (PR #8 review) | C |
| X4 | HYPE sent from HyperEVM to an account that does not exist yet can be held in escrow until the account is activated. | TG/337 | C (that it can); U (whether it makes `coreUserExists` true) |
| X5 | Sub-accounts: up to 10 after $100k volume, +1 per $100M, at most 80. Same fee tier as the master; referral discounts do not apply. | SA | C |
| X13 | A sub-account's address is returned by the server on creation (`created.new.sub.account` with `response.data`); no doc or SDK derives it, and the Python example looks it up with `query_sub_accounts`. No precompile (0x800–0x814) lists sub-accounts; only the info API (`subAccounts`, `userRole`) does. So a contract cannot find its sub-accounts or count them in its NAV on its own. | FE SubAccounts chunk; PY examples/basic_sub_account.py; L1Read.sol | C (no precompile); I (not derivable) |
| X14 | API wallets have no scoped permissions: `approveAgent` carries only `agentAddress`, `agentName` (and `valid_until`, at most 180 days); CoreWriter action 9 only address and name. No setting disables sub-accounts or restricts an agent to some actions. | TS approveAgent.js; docs nonces-and-api-wallets; announcements search | C (fields); I (no such feature found) |
| X15 | Spot token names are first come, first served: a spot "TRUMP", "PUMP" (@20), "BERA" or "MON" (@129) is not the coin of the perp with that name (on 2026-12-13 they traded 63-99% away from it, with no volume), while the Unit wrappers UBTC, UETH, USOL, UPUMP, UMON… track their perps within 1%. Mapping a spot pair to a perp oracle by name alone would value an unrelated token at the real coin's price. `scripts/allowlist.py` also requires the spot price within 2% of the perp oracle and $10k daily volume. | live spotMetaAndAssetCtxs vs metaAndAssetCtxs | C-live |
| X6 | Hyperliquid vault lock-ups: HLP 4 days, user vaults 1 day. Withdrawing pays the vault leader a 10% profit share; "there may be some slippage". | VD | C |
| X7 | Whether `userVaultEquity.equity` is before or after the leader's profit share. | — | U |
| X8 | In unified and portfolio margin modes "all balances and holds" show in the spot clearinghouse; "individual perp dex user states are not meaningful". New app accounts default to unified (since 2026-02). | AAM; TG/516 | C |
| X9 | Orders must be worth at least $10 (spot: 10 of the quote token). A reduce-only order closing a whole position below $10 is not documented as an exception. | ER | C (minimum); U (exception) |
| X10 | Prices: up to 5 significant figures and no more than 6 (perp) / 8 (spot) − szDecimals decimals; integer prices always allowed. | TL | C |
| X11 | A HyperCore→HyperEVM transfer (sendAsset to the token's system address) is credited "by a system transaction that calls `transfer(recipient, amount)` ... where recipient is the sender of the sendAsset action": a contract can bridge only to its own EVM address, so paying a user's wallet from HyperCore takes a second EVM call. | T | C |
| X12 | `sendToEvmWithData` (to another recipient, with calldata) is a user-signed exchange action, not a CoreWriter action: a contract cannot use it. | EX "Send to EVM with data"; I (action list) | C |

## Prices

| ID | Fact | Source | Conf. |
|---|---|---|---|
| M1 | Mark price is the median of: (1) oracle + 150 s EMA of (Hyperliquid mid − oracle); (2) median of best bid, best ask, last trade on Hyperliquid; (3) weighted median of Binance, OKX, Bybit, Gate, MEXC perp mids. With only two inputs, a 30 s EMA of (2) is added. Moving the Hyperliquid book for a few seconds moves one input of three. | RPI | C (formula); I (resistance: not stated) |
| M2 | Mark is "used for margining, liquidations, triggering TP/SL, and computing unrealized pnl", so account value moves with mark. Mark and oracle update about every 3 seconds. | RPI; MG | C |
| M3 | Oracle: each validator publishes a weighted median of Binance, OKX, Bybit, Kraken, Kucoin, Gate, MEXC, Bitfinex and Hyperliquid spot mids every 3 s; the clearinghouse uses the stake-weighted median of validators. Assets with primary spot liquidity on Hyperliquid (e.g. HYPE) use no external sources until liquidity suffices; assets with primary liquidity elsewhere (e.g. BTC) exclude Hyperliquid spot. RPI instead says the oracle "does not depend on hyperliquid's market data at all": the two pages disagree. | OR; RPI | C (with the noted conflict) |
| M5 | **Rejected claim:** "Hyperliquid's price catches up with external exchanges about 3 s later", i.e. that a share price built on Hyperliquid's mark systematically lags other exchanges and can be traded against. No source says so. The docs give only the publishing cadence of mark and oracle (about every 3 s, M2); the mark itself includes the live Hyperliquid book and external perp mids (M1), and Hyperliquid is a primary venue where prices form. Do not design against this lag (the 10 s settlement delay was built on it and removed). | user correction 2026-12-12; RPI | rejected |
| M6 | "The funding rate on Hyperliquid is paid every hour." A closing-cost measurement window that crosses an hour boundary may include the whole vault's funding, so it is not used. | FU (read 2026-12-14) | C |
| M4 | How a spot balance is priced in account value outside portfolio margin is not documented. Under portfolio margin: median(HL spot price, perp mark, perp oracle). | PM | U (standard mode) |

## Hyperliquid's own vaults

| ID | Fact | Source | Conf. |
|---|---|---|---|
| V1 | Deposits and withdrawals have no settlement delay; the deposit price is not documented (presumably vault equity at the time). Lock-up: 4 days for HLP from the latest deposit, 1 day for user vaults. Withdrawals pay the leader 10% of profit. | VD; VL | C (lock, fee); U (deposit price) |
| V2 | A withdrawal that the free margin cannot cover first cancels orders using margin (smallest first), then closes 20% of positions, repeated until the withdrawal fits. Leaders can set proportional closing instead. "There may be some slippage." | VL; VD | C |
| V3 | The leader must keep at least 5% of the vault and cannot withdraw below it. Legacy vaults trade only validator-operated perps (no spot, no HIP-3). | VL | C |
| V4 | No documented protection for depositors against entry at a manipulated price; the protection is the robust mark price (M1). | VL; VD; RPI | C (not stated) |
| V5 | A deposit into a Hyperliquid vault must be at least $5 ("Vault deposits must be at least $5."). | live mainnet reply 2026-12-12 | C (live) |

## HIP-3 (builder-deployed perps)

Sources: D1 hyperliquid-docs/for-developers/api/hip-3-deployer-actions; D2 hyperliquid-improvement-proposals-hips/hip-3-builder-deployed-perpetuals; D5 exchange-endpoint (Send Asset); live info API and HyperEVM RPC reads (2026-12-13).

| ID | Fact | Source | Confidence |
|---|---|---|---|
| H1 | The deployer (or an `oracleUpdater` / sub-deployers it names) posts oracle prices with `perpDeploy.setOracle`, at least 2.5 s apart, expected every 3 s. No per-update limit on the oracle price; all prices are clamped to 10x the start-of-day value. | D1 | C |
| H2 | Mark = median of the deployer's 0–2 `markPxs` inputs and the book's local mark (median of best bid, best ask, last trade). The deployer's mark inputs move at most 1% per update; stale ones fall back to the local mark after 10 s. With two agreeing inputs the deployer outvotes the book. | D1 | C (rules); I (outvoting) |
| H3 | Deployer powers: `haltTrading` cancels orders and "settles positions to the current mark price"; margin tables (1–50x), margin modes, OI caps, deployer fees (one change per 30 days on mainnet), funding multipliers, interest rates and clamps. Walking the mark ~1% per update and then halting settles at a chosen-ish price. | D1, D2 | C (powers); I (walk-then-halt) |
| H4 | Any quote asset can be a dex's collateral; live: USDC (xyz, para, io, mkts, abcd), USDH (flx, vntl, km), USDE (hyna), USDT0 (cash). Only the collateral token moves to or from a perp dex. | D2, D5, live meta | C |
| H5 | Precompiles take HIP-3 perps as `dex*10000 + index` (xyz:XYZ100 = 10000): oraclePx 0x807, markPx 0x806, perpAssetInfo 0x80A, position 0x800 and accountMarginSummary(dex) 0x80F return the same values as the API; the 100000 offset is refused. bbo 0x80E takes the full asset id. | live mainnet eth_call | C-live |
| H6 | CoreWriter limit orders (action 1) work on HIP-3 asset ids (100000 + dex*10000 + index). Live mainnet evidence (2026-12-13): contract 0xeef6…cd995 sent two `RawAction` limit orders on asset 110000 (xyz:XYZ100) in blocks 53781902 and 53781933; its Hyperliquid fills show xyz:XYZ100 buy and sell 0.0011, 29 s apart. Contracts 0x4de9…7017, 0x17d0…b65d, 0x5953…2a16 also fill xyz markets from CoreWriter orders. | live mainnet logs (CoreWriter RawAction) + info userFills | C-live |
| H7 | Deployers stake 500k HYPE for at least 183 days; validators may slash by stake-weighted vote for invalid state transitions or downtime; slashed stake is burned, "not distributed to affected users", and the protocol stays out of "subjective matters". | D2 | C |
| H8 | Live dexes with listed markets (2026-12-13): xyz (trade.xyz, USDC, 132 live), para (Paragon, USDC, 35), io (EntropyIO, USDC, 23), mkts (USDC, 1); flx, vntl, hyna, km, cash, abcd have none live. Oracle sources are the deployers' own claims (e.g. trade.xyz: a relayer over many venues, at most ±50 bps per update). | live perpDexs/meta; deployer docs | C (list); claims only |
