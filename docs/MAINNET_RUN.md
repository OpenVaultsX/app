# Mainnet rehearsal

A run of every flow and edge case on HyperEVM mainnet (chain 999) with small real amounts, before the production
deploy. It settles the items of [TESTNET_CHECKLIST.md](TESTNET_CHECKLIST.md) on the real HyperCore, where testnet
lacks liquidity, HIP-3 dexes and HLP's real behaviour.

The run starts from one funded wallet. That wallet funds every other role, and everything comes back to it at the
end, so the run has a single ledger: money in, money out, fees and trading losses, reconciled to the cent.

## 0. Ground rules

- **A rehearsal deployment, not production.** Deploy a separate factory owned by a rehearsal key. Production is
  deployed later, owned by the multisig. Nothing from the rehearsal is listed on the site.
- **Small amounts.** About 900 USDC and 6.5 HYPE in total (section 2). Every vault uses the factory's minimum seed.
- **Keys.** Each role is a Foundry keystore (`cast wallet new` then `cast wallet import`), never a key in a file or a
  shell history. API keys and trader keys are fresh addresses that are never reused (knowledge A14).
- **Chain time.** Lock-ups and deadlines are checked against block timestamps, not the wall clock.
- **A record per step.** Each step writes a row to `rehearsal/ledger.csv` (git-ignored): time, block, role, action,
  tx hash, amounts, `netAssets()`, share price, and the vault's `clearinghouseState` from the info API. The tx hash and
  the result also go into the "Result" column of the testnet checklist item the step covers (`#n` below).
- **Stop the run** if any step loses money that the docs say it should not, if a precompile reads differently from
  the info API by more than rounding, or if a transaction reverts with an error no step expects. Write down the state,
  stop the vaults with `triggerEmergency`, distribute, and look into it before going on.

## 1. Roles

| Role                 | Holds                                        | Used for                                                               |
| -------------------- | -------------------------------------------- | ---------------------------------------------------------------------- |
| `F` funder           | all HYPE at the start, everything at the end | funds the others, owns nothing on-chain                                |
| `D` deployer         | HYPE for gas, 2 USDC on HyperCore            | deploys with big blocks (#10)                                          |
| `O` owner            | HYPE for gas                                 | factory, FeeRouter and VaultAccountFactory owner in the rehearsal      |
| `B` builder          | 100 USDC on HyperCore                        | builder code: needs 100 USDC of perp account value                     |
| `L1` leader          | HYPE, USDC                                   | public vault A (stays open)                                            |
| `L2` leader          | HYPE, USDC                                   | API vault B                                                            |
| `L3` leader          | HYPE, USDC                                   | public vault C (stopped and distributed)                               |
| `T1` trader key      | nothing                                      | `setTrader` key for vault A                                            |
| `K1`, `K2` API keys  | nothing                                      | vault B's key and its replacement                                      |
| `U1`…`U4` depositors | HYPE, USDC                                   | deposits and withdrawals                                               |
| `X` outsider         | HYPE, a little USDC                          | calls that only the right role may make, and anyone-callable functions |

## 2. Funding: from one wallet

Start: `F` holds HYPE on HyperEVM.

1. **HYPE to HyperCore.** `F` sends the HYPE to sell to `0x2222…2222` on HyperEVM; it is credited to `F`'s HyperCore
   spot balance (knowledge X1).
2. **HYPE to USDC.** `F` sells that HYPE for USDC on the HYPE/USDC spot book (app.hyperliquid.xyz, `F`'s own wallet).
3. **USDC on HyperCore.** `F` sends USDC on HyperCore to `D` (2) and to `B` (100, then moves it to perp). Each new
   account pays HyperCore's 1 USDC fee on its first incoming transfer (X3), so send 1 more.
4. **USDC to HyperEVM.** `F` moves the rest of the USDC to HyperEVM (the app's EVM transfer, a `spotSend` to the
   USDC system address, T).
5. **Distribute on HyperEVM.** `F` sends HYPE and USDC to every role. The script reads the plan below, sends, and
   checks each balance before the next phase.

| Role               | HYPE     | USDC on HyperEVM |
| ------------------ | -------- | ---------------- |
| `D`                | 2.0      | —                |
| `O`                | 0.3      | —                |
| `L1`, `L2`, `L3`   | 0.5 each | 120 each         |
| `U1`               | 0.3      | 150              |
| `U2`               | 0.3      | 100              |
| `U3`, `U4`         | 0.3 each | 60 each          |
| `X`                | 0.3      | 30               |
| Buffer kept by `F` | 1.0      | 50               |

The HYPE amounts are a budget, not a measured cost: measure the real gas of each phase and correct the table for
production.

## 3. Deploy and configure

| Step | Action                                                                                                       | Expected                                              | Covers |
| ---- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- | ------ |
| 3.1  | Read-only checks before spending: `position` (0x800) and `perpAssetInfo` (0x80A) with perp id 9999           | both revert                                           | #47    |
| 3.2  | `normalizedMarkPx` (0x806) against the API mark for BTC, HYPE                                                | same value, 6 decimals                                | #31    |
| 3.3  | Start a sampler: mark and oracle of BTC, ETH, HYPE and one thin perp every block for the whole run           | log of gaps over 1% and how long they last            | #50    |
| 3.4  | `D` turns on big blocks (`evmUserModify`), deploys with `OWNER=O`, turns big blocks off                      | all contracts deployed; `owner()` is `O` on all three | #10    |
| 3.5  | `O` runs the allowlist: BTC, ETH, HYPE perps; HYPE/USDC spot banded by the HYPE perp oracle; HIP-3 dex `xyz` | `spotMarkets()`, `hip3Dexes()` list them              | —      |
| 3.6  | `O` sets the builder to `B` with max fee 5 bp                                                                | `builder()` returns it                                | #4     |
| 3.7  | `X` calls every owner setter                                                                                 | each reverts `OwnableUnauthorizedAccount`             | —      |
| 3.8  | `O` pauses creation, `L1` tries to create a vault, `O` unpauses                                              | reverts `CreationPaused` while paused                 | —      |

## 4. Public vault A: create, deposit, trade, withdraw

Settings: markets BTC, ETH, HYPE perps, HYPE/USDC spot, one `xyz` market; price band 2%; lock-up 1 hour; liquidity
buffer 10%; performance fee 20%; entry fee 0.1%; close fee 0.1%; minimum leader share 30%.

**Create and activate**

| Step | Action                                                                                  | Expected                                                                                | Covers   |
| ---- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | -------- |
| 4.1  | `L1` creates A with a seed of 100 USDC and the creation fee                             | vault in `vaults()`; FeeRouter got the HYPE                                             | #5       |
| 4.2  | Read `coreUserExists`, `accountMarginSummary` and `coreValue` every block from creation | when the account exists and when the seed lands                                         | #38, #49 |
| 4.3  | `X` calls `activate()` in the creation block                                            | reverts                                                                                 | H-9      |
| 4.4  | Anyone calls `activate()` once the seed shows                                           | share price 1.00, leader shares = seed − 1 USDC                                         | #5       |
| 4.5  | `fundCoreGas` with 0.05 HYPE                                                            | HYPE on the vault's HyperCore account                                                   | 5.2      |
| 4.5a | `L1` calls `withdrawFromCore` for 10 USDC, then `deployToCore`                          | USDC lands on the vault's HyperEVM address the next block and goes back; HYPE gas spent | #6, #34  |

**Deposits**

| Step | Action                                                              | Expected                                                                       | Covers  |
| ---- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------- |
| 4.6  | `U1` deposits 100 with `depositWithPermit`                          | one transaction; shares at the live price; entry fees to holders and FeeRouter | #33     |
| 4.7  | `netAssets()` every block after 4.6                                 | the deposit counts in flight, then on HyperCore within 10 blocks               | #9, #45 |
| 4.8  | `U2` deposits 80 in the block after 4.6                             | `NotReady` until the credit shows, then accepted                               | —       |
| 4.9  | `U2` deposits with `maxPrice` below the price                       | reverts                                                                        | —       |
| 4.10 | `U3` deposits 60, which would put the leader under 30% of the vault | reverts `LeaderShareTooLow`                                                    | —       |

**Trading (`T1` signs through `setTrader`)**

| Step | Action                                                                          | Expected                                                            | Covers   |
| ---- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------- | -------- |
| 4.11 | `L1` sets `T1` as trader for 1 day                                              | `T1` can call `placeOrder`                                          | —        |
| 4.12 | IOC buy of BTC, 15 USD                                                          | filled; position in the precompile and the API agree                | #7       |
| 4.13 | GTC limit on ETH with a client order id, away from the mark, then `cancelOrder` | rests, cancelled, `restingOpen` released                            | —        |
| 4.14 | GTC opening order without a client order id                                     | reverts `CloidRequired`                                             | —        |
| 4.15 | Limit price 3% from the oracle                                                  | reverts (outside the 2% band)                                       | —        |
| 4.16 | Orders adding up to more than 3x the NAV                                        | the one crossing 3x reverts                                         | H-12     |
| 4.17 | Order on a perp not in the vault's markets                                      | reverts                                                             | —        |
| 4.18 | Order with a size the lot does not allow                                        | the EVM transaction succeeds, HyperCore refuses it, nothing changes | #7       |
| 4.19 | `moveUsdc` 20 to spot, buy HYPE spot, sell half                                 | fills; spot balance in the NAV at the HYPE perp oracle              | #26      |
| 4.20 | `moveDexUsdc` 15 to `xyz`, trade one contract, move the rest back               | fills; NAV counts the dex                                           | #17, #43 |
| 4.21 | 30 small orders in a minute                                                     | whether HyperCore's per-address limits refuse any                   | #22      |

**Withdrawals**

| Step | Action                                                                          | Expected                                                                      | Covers             |
| ---- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------ |
| 4.22 | `U1` withdraws within 10 blocks of the deposit                                  | reverts                                                                       | —                  |
| 4.23 | `U1` withdraws within the 1-hour lock-up                                        | reverts `SharesLocked`                                                        | —                  |
| 4.24 | After the lock-up, `U1` withdraws 15 USDC worth (inside the buffer)             | paid in the same transaction, nothing closed                                  | —                  |
| 4.25 | `U1` withdraws 5 USDC worth                                                     | reverts `BelowMinimum` (10 USDC minimum)                                      | —                  |
| 4.26 | `U2` withdraws half, with positions open and margin used                        | closes half of every position; paid a block later through `processWithdrawal` | #11, #12, #15, #34 |
| 4.27 | Compare the closing cost kept with the fills in `userFills`                     | `CloseCostSettled.cost` equals the fills' cost                                | #44                |
| 4.28 | A withdrawal whose closing IOC cannot fill (thin moment, or band 0.5%)          | the move above `withdrawable` is refused whole; retry 30 s later fills        | #16                |
| 4.29 | `X` calls `processWithdrawal` and `closeFor` for `U2`'s request                 | allowed; money goes to `U2`, never to `X`                                     | —                  |
| 4.30 | `processWithdrawal` sends `usdClassTransfer` and `sendAsset` in one transaction | both land, in order                                                           | #24, #40           |
| 4.31 | Close a position down to less than 10 USD with a withdrawal                     | the small reduce-only close is accepted                                       | #18                |
| 4.32 | `L1` withdraws below the 30% leader share                                       | reverts `LeaderShareTooLow`                                                   | —                  |
| 4.33 | `checkpoint()` from `X` daily                                                   | the daily checkpoint rolls                                                    | —                  |

## 5. API vault B: the key's powers

Settings: API mode, `K1` as the key, markets free, lock-up 0.

| Step  | Action                                                                                                                                                                                                                                                   | Expected                                                                                                                                           | Covers        |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| 5.1   | `L2` creates B with `K1`, a seed of 100; `U3` deposits 50                                                                                                                                                                                                | as 4.1–4.6                                                                                                                                         | #1            |
| 5.2   | `K1` places and cancels orders through the API                                                                                                                                                                                                           | fills on B's account                                                                                                                               | #1            |
| 5.3   | `K1` signs `setReferrer` with the platform code                                                                                                                                                                                                          | `info.referral` shows it                                                                                                                           | #19           |
| 5.4   | `K1` order with `builder: {b: B, f: 1}`                                                                                                                                                                                                                  | builder fee charged                                                                                                                                | #4            |
| 5.5   | `K1` tries `withdraw3`, `usdSend`, `spotSend`, `usdClassTransfer`                                                                                                                                                                                        | each refused                                                                                                                                       | #3            |
| 5.6   | `K1` spot buy, transfer to a HIP-3 dex                                                                                                                                                                                                                   | record what is accepted                                                                                                                            | #21           |
| 5.7   | `K1` deposits 5 USDC into a user vault (`vaultTransfer`)                                                                                                                                                                                                 | accepted (trust-based); `trackCoreVault` + `recover` bring it back after 1 day                                                                     | #25, #35, #28 |
| 5.8   | `K1` supplies 10 USDC and borrows 2 USDC (`borrowLend`)                                                                                                                                                                                                  | NAV counts supply minus borrow; units as assumed                                                                                                   | #29, #42      |
| 5.9   | `K1` switches the account to unified mode                                                                                                                                                                                                                | read every precompile the NAV uses; `recover(ACCOUNT_MODE)` sets standard back                                                                     | #23, #41      |
| 5.10  | `K1` opens an isolated position                                                                                                                                                                                                                          | 0x80F against `clearinghouseState`: is isolated margin included                                                                                    | #48 (M-13)    |
| 5.11  | `K1` tries `createSubAccount`, `agentSendAsset`, `cDeposit2`                                                                                                                                                                                             | record what is accepted; sub-accounts need 100k USDC volume, skip if refused for that                                                              | #27, #35, #36 |
| 5.11a | `L2` calls `addPerpDex` for a dex B never used, reads `netAssets()`                                                                                                                                                                                      | zeros, no revert                                                                                                                                   | #8            |
| 5.11b | For each place the key put money (5.6 dex, 5.7 vault, 5.8 lending, 5.9 mode, 5.11 stake and sub-account if accepted), anyone calls `recover` with that kind: `PERP_DEX`, `CORE_VAULT`, `LEND`, `ACCOUNT_MODE`, `STAKE`, `SUB_ACCOUNT`, `SUB_ACCOUNT_DEX` | the money returns to the main account; amounts and units in `Recovered` match the API; money found where only the key could put it stops the vault | #28           |
| 5.12  | `L2` replaces `K1` with `K2`; `K1` places an order                                                                                                                                                                                                       | refused; `K2` trades                                                                                                                               | #2, #14       |
| 5.13  | `L2` tries `setAgent(K1)` again                                                                                                                                                                                                                          | reverts `AgentReused`                                                                                                                              | —             |
| 5.14  | B with positions on 5 and 10 markets, margin fully used; `U3` withdraws                                                                                                                                                                                  | gas of `closeFor` and `processWithdrawal` per market count                                                                                         | #20           |

## 6. Public vault C: the stop

Settings: as A, markets BTC, HYPE perps and HYPE/USDC spot, maximum drawdown 3%.

| Step | Action                                                                                                                   | Expected                                                    | Covers        |
| ---- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- | ------------- |
| 6.1  | `L3` creates C, seed 100; `U4` deposits 30; open BTC and HYPE positions, a resting GTC, some HYPE spot                   | —                                                           | —             |
| 6.2  | `U4` asks a withdrawal that waits (no buffer, closes pending)                                                            | queued                                                      | —             |
| 6.3  | `L3` calls `triggerEmergency` with the resting order                                                                     | in one transaction: cancel, 100% closes, the key revoked    | #32, #37, #46 |
| 6.4  | `K`/`T` key of C places an order                                                                                         | refused                                                     | #32           |
| 6.5  | `X` deposits into C; `U4` asks a new withdrawal                                                                          | both refused                                                | —             |
| 6.6  | `X` calls `emergencyClose` for what is left, twice in a minute                                                           | second call refused per market                              | —             |
| 6.7  | `X` calls `distribute(25)`                                                                                               | `U4`'s queued withdrawal paid first, then a round per share | H-2           |
| 6.8  | HYPE spot left: `X` calls `sellUntrackedSpot` in steps                                                                   | 25% per step, a minute apart                                | R11, R19      |
| 6.9  | Some USDC arrives late (a fill after the round)                                                                          | paid in a later round                                       | —             |
| 6.10 | Drawdown path on a second small vault, if a 3% fall happens during the run: sightings 10 min apart, then anyone stops it | stop allowed only after 10 minutes of sightings             | —             |

## 7. Hyperliquid's own vaults through us

| Step | Action                                                                  | Expected                                                                                                                                                     | Covers        |
| ---- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------- |
| 7.1  | `U1` deposits 20 into HLP through VaultAccountFactory                   | account created; 1 USDC fee; `investPending` from the next block puts it in                                                                                  | #30           |
| 7.2  | `U1` deposits 10 more                                                   | goes in the same transaction                                                                                                                                 | —             |
| 7.3  | `U1` withdraws during the 4-day lock                                    | reverts with the lock's end                                                                                                                                  | —             |
| 7.4  | After 4 days, `U1` withdraws all, then `collect` once `onCore` shows it | `withdraw` leaves `onCore` = equity a few seconds later; after `collect` and `claim` paid to `U1`'s wallet only; compare `userVaultEquity` with what arrives | #13, #39, #51 |
| 7.5  | `U2` deposits 10 into a user vault with a profit, withdraws after 1 day | leader's 10% profit share visible in the difference                                                                                                          | #39           |
| 7.6  | `X` calls `withdraw` and `collect` on `U1`'s VaultAccount               | both revert `OnlyOwner`                                                                                                                                      | —             |
| 7.7  | `O` pauses deposits into HLP; `U2` deposits; `U1` withdraws             | deposit refused, withdrawal allowed                                                                                                                          | —             |

## 8. Showcase, fees, wind-down

| Step | Action                                                                           | Expected                                                                                   | Covers |
| ---- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------ |
| 8.1  | `L1` sets A's showcase profile; `X` tries to set it                              | `X` reverts; page shows the live figures                                                   | —      |
| 8.2  | `O` withdraws FeeRouter's HYPE and USDC, redeems its performance-fee shares of A | amounts match the fee events                                                               | —      |
| 8.3  | Every depositor withdraws everything; leaders stop A and B and distribute        | each vault's HyperCore account near zero                                                   | —      |
| 8.4  | Every role sends its HYPE and USDC back to `F`                                   | —                                                                                          | —      |
| 8.5  | Reconcile                                                                        | start balance = end balance + fees paid to HyperCore + gas + trading result, within 1 USDC | —      |

## 9. What this run cannot show

A run with small amounts and honest roles covers the paths and Hyperliquid's real behaviour. It does not cover:

| Gap                                                                                       | Why                                                          | Where it is covered instead                                     |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------ | --------------------------------------------------------------- |
| Liquidation of a vault                                                                    | needs a 30% move against a 3x position, or deliberate losses | simulator tests (`contracts/test`), audit H-12                  |
| A pushed mark on a thin market (H-11, 7.1)                                                | needs capital to move a book; allowed markets are liquid     | accepted risk; sampler 3.3 measures normal gaps                 |
| A HIP-3 deployer halting or moving its oracle                                             | outside our control                                          | R17: only dexes the platform allows                             |     |
| Many holders at once                                                                      | four depositors; `processWithdrawal` pays 30 per call        | gas measured in 5.14, scale in simulator tests                  |
| Long timers: 180-day trader key, a day's unpaid withdrawal, drawdown after a real 3% fall | the run lasts about a week                                   | simulator tests with warped time; 6.10 only if the market falls |
| Performance fee on a real profit                                                          | needs the vault to make money                                | simulator tests; check on the first vault that does             |
| Same-block races and front-running (M-12)                                                 | needs a bot competing for block order                        | simulator tests; M-12 accepted                                  |
| Bugs nobody thought of                                                                    | a plan only checks what it names                             | an outside audit and a bug bounty before large deposits         |

## 10. After the run

- Fill the Result column of [TESTNET_CHECKLIST.md](TESTNET_CHECKLIST.md) with the tx hashes, and update
  [docs/knowledge](knowledge/README.md): every U fact the run settled becomes C-live with the date.
- Open an issue for each surprise, with the ledger rows.
- Correct the HYPE budget and the gas limits (#20) in `docs/PARAMETERS.md`.
- Only then deploy production with the multisig as owner.
