# Mainnet run

A run with small real amounts on HyperEVM mainnet, repeated for every new factory. Two runs so far:

- **23–24 December 2026**, the first rehearsal on a rehearsal factory: sections 1–8; the result is in section 7. Its
  scripts (`run.py day1`/`day2`, `rehearsal.py`, `keys.mjs`) targeted the legacy model and were removed; they are in the
  history at commit `c4cfb7c` (`git show c4cfb7c:scripts/mainnet-run/run.py`).
- **31 December 2026**, the run of the current model (draft public vaults, pay at fulfilment): section 9. All 22 steps passed.

The harness for the current model is `scripts/mainnet-run/run.py`: section 10.

Together they confirmed the Hyperliquid behaviour the contracts rely on. The next run follows section 9 on the new
factory ([docs/DEPLOY.md](DEPLOY.md) step 9); its vaults are published as "mainnet test cases", one entry per vault in
`web/lib/config/testCases.ts`.

## 1. What the run decides

HyperCore runs a contract's actions after the block and does not tell the contract when it refuses one. Unit tests, the
simulator and `eth_call` do not show that. The run uses small real amounts on HyperEVM mainnet (chain 999), before the
production deploy, to find out whether the contracts work with the real HyperCore. It gives three separate answers:

| Part                                    | What it checks                                                                                  | If it fails                                                                          |
| --------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| **A.** Public vault (Strict)            | deposit, withdrawal, trading on three venues, stop, payout                                      | no production deploy: both modes share the withdrawal queue, the stop and the payout |
| **B.** API vault (Agent)                | trading with a key, replacing and revoking it, bringing back money the key moved out of the NAV | deploy without Agent mode: `factory.setModeEnabled(0, false)`                        |
| **C.** Deposit into a Hyperliquid vault | deposit, partial and full exit through `VaultAccount`                                           | deploy with `accountFactory.setDepositsPaused(true)`                                 |

B or C can be skipped if the feature is not needed at launch. Each costs about $2.

The run costs about $7.5, needs $239 up front and takes two days. Day one: the deploy, about 12 minutes, then A, B and
C1, about 8 minutes of script time. Day two: C2, C3 and closing, 2 minutes. The day between them is Hyperliquid's lock
on a vault deposit.

The run does not replace a review of the NAV accounting.

## 2. Money

**Up front: 220 USDC and 0.3 HYPE, about $239** (HYPE at $64), all on HyperEVM. `run.py` takes it all on W1, 230 USDC
and 0.4 HYPE with room for gas and prices (about $256), and gives W2 its part.

| Wallet | Who it is                             | USDC                                       | HYPE                                                                                                      |
| ------ | ------------------------------------- | ------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| W1     | platform owner, leader of both vaults | 110: 100 into A and, once back, 100 into B | 0.25: 0.05 for A, 0.05 for B, 0.03 for C, 0.02 for its own HyperCore account, the rest is gas and reserve |
| W2     | depositor and "anyone"                | 110: up to 100 into A, 20 into C           | 0.05: gas                                                                                                 |

100 USDC is the contract's minimum seed. The depositor has as much, so that its share of every position is above $10:
HyperCore takes no smaller order.

**Spent for good: about $7.5.**

| Item                              | How it adds up                                                     | $   |
| --------------------------------- | ------------------------------------------------------------------ | --- |
| HyperCore's fee for a new account | W1, vault A, vault B, `VaultAccount`: 4 × $1                       | 4.0 |
| HYPE that stays on HyperCore      | 0.004 + 0.004 + 0.014 + 0.014 = 0.036 HYPE                         | 2.3 |
| Gas                               | deploy 33M × 0.1 gwei, everything else 25M × 0.35 gwei: 0.012 HYPE | 0.8 |
| Trading fees and spread           | A 0.25, B 0.08                                                     | 0.3 |

**Comes back: about $232**, as 221.6 USDC and 0.16 HYPE. There is more USDC than at the start because the stop of vault
A sells its HYPE.

What can make it cost more:

- **Price.** The net position is at most $85 and is open for minutes. A 3% move is ±$2.6.
- **Gas.** The script starts no step while gas is above 2 gwei. At 2 gwei the gas of the whole run is $7 instead of $0.8.
- **A bug in a contract.** The contracts have no upgrade and no rescue function. If a payout does not work, the money
  stays in the vault for good: up to 200 USDC in A, 100 in B, 20 in C.

## 3. Setup

The first rehearsal ran the removed v2 scripts (see the top of this file); sections 4–8 keep what it did and found, with
its commands as they were. The harness for the current model, its setup and its commands are in section 10.

## 4. Steps (the first rehearsal)

When: any time; HIP-3 markets trade around the clock and each step checks mark against oracle before it starts. C2, C3 and closing come a
day after C1.

```sh
python3 rehearsal.py A1          # one step, as run.py runs them
python3 rehearsal.py A B C1      # in a row, up to the first failure
```

A step sends its transactions and reads the vault every 2 s in one Multicall3 call: NAV, share price, USDC on HyperEVM,
spot, main dex and xyz, HYPE, positions and what withdrawals are owed. Amounts received are taken from the balances of
W1 and W2. The script prints `OK` or `FAIL` for every check, `passed` at the end, and writes it all to `rehearsal.log`.

Before a step it checks the gas price, the gap between mark and oracle (at most 0.3%) and, where it matters, that the
full hour is more than 3 minutes away. After a step it waits 12 blocks: some of the contract's rules look 10 blocks
back, and a closing cost is measured only if nothing else happened meanwhile.

The numbers below come from the model at the prices of 2026-12-22. In the run the script sizes orders and expectations
from the prices of the moment. On the model the same amounts also work with prices 40% lower and twice as high.

### A. Strict vault: W1 leads, W2 deposits

| Step | Action                                                                                                                 | Expected                                                               | What it proves                                                                  |
| ---- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| A1   | W1 creates the vault: 100 USDC, 0.05 HYPE; markets BTC, ETH, SOL, HYPE, NVDA (xyz), HYPE/USDC; the rest as on the site | 100.00 USDC of margin, 0.034 HYPE, share price 1.02                    | the seed arrives whole, the account fee is paid in HYPE                         |
| A2   | W2 deposits 100                                                                                                        | share price unchanged, margin 199.99                                   | money on its way to HyperCore is neither missing from the NAV nor counted twice |
| A3   | W2 withdraws 20, no positions                                                                                          | 20.00 to W2 with one `processWithdrawal`                               | the way from HyperCore to HyperEVM                                              |
| A4   | short $60 of the HYPE perp                                                                                             | −0.94 HYPE                                                             | a contract's order fills whole                                                  |
| A5   | W2 withdraws 40                                                                                                        | 0.20 HYPE closed, 39.99 received; 0.14 held back, 0.006 charged        | the leaver's share is closed at its measured cost                               |
| A6   | W1 moves 5 USDC more than is free to spot                                                                              | nothing changes                                                        | HyperCore refuses such a transfer whole; the withdrawal queue relies on it      |
| A7   | 47 USDC to spot, 75 to dex xyz; buy $45 of HYPE spot and $46 of NVDA                                                   | the transfers leave the NAV unchanged, both orders fill                | transfers between dexes, accounting on three venues                             |
| A8   | W2 withdraws everything                                                                                                | 39.94 in 2–3 `processWithdrawal` calls                                 | closing in three markets, collecting from two dexes and spot                    |
| A9   | W2 deposits 60 while positions are open                                                                                | share price unchanged                                                  | a fair entry price                                                              |
| A10  | BTC, ETH and SOL, $12.4 each; resting orders: buy BTC, sell HYPE spot                                                  | three positions, two resting orders                                    | sets up the stop                                                                |
| A11  | W1 stops the vault                                                                                                     | 2 cancels and 6 closes in one transaction; no positions or orders left | the whole vault stops in one block                                              |
| A12  | W2 calls `distribute`                                                                                                  | W1 and W2 receive the same per share, 1.02; $0.23 stays in the vault   | everyone is paid without the leader                                             |

### B. Agent vault: keys K1 and K2

| Step | Action                                                                  | Expected                                              | What it proves                                                                                                                                                                                   |
| ---- | ----------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| B1   | W1 creates the vault: 100 USDC, 0.05 HYPE, key K1; W2 calls `activate`  | share price 1.00                                      | the contract registers the key, anyone can activate                                                                                                                                              |
| B2   | K1 sets 1x and buys $85 of the HYPE perp                                | 1.33 HYPE, 15.6 USDC free                             | a key registered by the contract trades                                                                                                                                                          |
| B3   | W1 withdraws 40                                                         | 0.53 HYPE closed, 39.98 received                      | a withdrawal larger than the free margin                                                                                                                                                         |
| B4   | W1 replaces K1 with K2                                                  | K1 is refused, K2 sells 0.39 HYPE                     | key rotation                                                                                                                                                                                     |
| B5   | K2 tries to send 1 USDC to W2: `agentSendAsset`, `withdraw3`, `usdSend` | all three refused                                     | the key cannot send the vault's money with `agentSendAsset`; `withdraw3` and `usdSend` are user-signed, so HyperCore reads them as K2's own (empty) account and they say nothing about the vault |
| B6   | K2 switches to unified mode, W2 calls `recover(5)`                      | NAV unchanged, standard mode again                    | unified mode counts nothing twice                                                                                                                                                                |
| B7   | K2 hides 12 USDC on dex xyz, W2 calls `recover(1)`                      | NAV 60 → 48 → 60, the vault works on                  | anyone can bring hidden money back                                                                                                                                                               |
| B8   | K2 lends 10 USDC, W2 calls `recover(4)`                                 | NAV 60 → 50 → 60, the vault is stopped, K2 is refused | automatic stop and key revocation                                                                                                                                                                |
| B9   | W2 calls `emergencyClose` and `distribute`                              | 59.94 to W1                                           | payout without the leader or a key                                                                                                                                                               |

### C. A Hyperliquid vault through `VaultAccountFactory`

| Step | Action                                                             | Expected                                 | What it proves                                                                                                                                                            |
| ---- | ------------------------------------------------------------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1   | W2 deposits 20                                                     | 19.998 in the vault a few seconds later  | the first deposit, through `investPending`                                                                                                                                |
| C2   | a day later W2 takes out 10 with `withdraw`, `collect` and `claim` | 10.00 to W2                              | a partial exit                                                                                                                                                            |
| C3   | W2 takes out all but 5.5 USDC                                      | all but 5.5 to W2, 5.5 left in the vault | a part that leaves the $5 HyperCore asks for (knowledge V6). A whole exit goes only at the exact equity of the moment HyperCore runs it (V7): 0 of 12 tries on 2026-12-24 |

### D. Our lock-up

| Step | Action                                                                                                     | Expected                                                 | What it proves                           |
| ---- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------- |
| D1   | W1 creates vault D with a 2-minute lock-up; W2 deposits 20, tries to withdraw, then withdraws once it ends | `SharesLocked` within the lock-up, 19.998 to W2 after it | `lockupSeconds` on chain time            |
| D2   | W2 deposits 10, W1 stops vault D, `distribute`                                                             | 9.999 to W2 within its lock-up, the seed back to W1      | the lock-up keeps nobody in after a stop |

## 5. When the run has passed

- A part has passed when all its steps ended with `passed` on one deployment, on the commit that goes to production. A
  `NOTE` in B7 or B8 means that HyperCore did not let the key hide money; the step still passes.
- A step failed for an outside reason (price, gas, RPC): repeat the part from its first step on a new vault, about $2.
- A step failed because of a contract: fix it, deploy again, repeat A and B. About $4 more.
- After any change to `OpenVault*` or `VaultFactory` repeat A and B, after a change to `VaultAccount*` repeat C.
- Only NVDA or only HYPE spot failed in A: production can go without that venue in the allowlist, once A has passed
  without it (take the market out of A1, A7 and A10).

## 6. When a step fails

Do not repeat a step that has already sent a transaction. Look at the state with
`python3 rehearsal.py watch <vault> 30`. The money can be taken out at any moment: `A11 A12` for vault A, `B9` for vault
B, `C3` a day after the deposit for C. Then start the part over.

| What you see                                                        | What it is                                                                                       | What to do                                                                                                                     |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `FAIL` before the first transaction: gas, mark against oracle, time | an outside condition                                                                             | wait, run the same step                                                                                                        |
| `STOPPED: … MarkOffOracle` or `Locked`                              | the contract asks to wait; this transaction was not sent, earlier ones of the step may have been | check `rehearsal.log` for what went through before repeating the step: C1, A7 and A10 send several                             |
| An order did not fill, or only in part                              | HyperCore refused it                                                                             | find the reason (command 1). `iocCancelRejected`: the price moved, start the part over. Anything else is a bug in the contract |
| `price within …`                                                    | the share price jumped in two readings in a row                                                  | compare with the market. If the market stood still, the NAV is wrong and the part has failed                                   |
| `every withdrawal record paid`                                      | a payout did not arrive                                                                          | the vault has almost no HYPE: command 2. Otherwise command 3 every 30 s                                                        |
| `no positions`                                                      | the stop did not close everything                                                                | command 4 once a minute: the price tolerance grows by 0.5% an hour                                                             |
| `charged the measured closing cost`                                 | the contract could not measure the closing cost and kept the worst case, up to $0.4              | repeat the part. Twice in a row is a bug in the measurement                                                                    |
| `nothing moved` in A6                                               | HyperCore moved part of the amount                                                               | the withdrawal queue rests on a wrong assumption, A has failed                                                                 |
| `ACCEPTED` in B5, `K1 is refused`, `K2 is refused`                  | the key takes money out, or trades after it was revoked                                          | do not launch Agent mode                                                                                                       |
| `TARGET takes deposits`                                             | the Hyperliquid vault is closed for deposits                                                     | put another one from app.hyperliquid.xyz/vaults into `TARGET`, not HLP                                                         |
| `is not in a block after 60 s`                                      | blocks are full                                                                                  | `cast receipt <tx>`: if it went through, look at the state; if not, wait                                                       |
| `429`, timeouts, `no answer from HyperCore`                         | the RPC's or the API's limit, 100 requests a minute                                              | set `RPC=https://hyperliquid.drpc.org` in `rehearsal.env`; for the API, wait a minute                                          |
| `STOPPED: … is not led by W1`, `W1 does not own the factory`        | `rehearsal.vaults.json` or `DEPLOYMENT` points at someone else's contract                        | stop: nothing was sent. Fix the file; never point the script at a vault it did not create                                      |
| The deploy broke off                                                |                                                                                                  | `run.py day1 --retry` deploys again from the start, about 0.01 HYPE                                                            |

```sh
set -a; . ./rehearsal.env; set +a
send() { cast send --rpc-url $RPC --password-file ~/.openvaults-rehearsal/password "$@"; }

# 1. the vault's last orders and why they were refused
curl -s $INFO -H 'Content-Type: application/json' \
  -d '{"type":"historicalOrders","user":"<vault>"}' | jq -c '.[:5][] | [.order.coin, .order.side, .order.limitPx, .status]'
# 2. HYPE to pay for transfers
send <vault> 'fundCoreGas()' --value 0.02ether --keystore ~/.openvaults-rehearsal/w1
# 3. run a payout again; <id> counts withdrawals from zero; for vault B write '[159]' instead of '[]'
send <vault> 'processWithdrawal(uint256,uint32[])' <id> '[]' --keystore ~/.openvaults-rehearsal/w1
# 4. one more round of closes after the stop; for vault B '[159]'
send <vault> 'emergencyClose(uint32[])' '[]' --keystore ~/.openvaults-rehearsal/w2
```

## 7. Closing and getting the money back

`python3 run.py day2 <address>` ends with `end`: it stops new vaults and deposits and takes the platform's fees and
leftover HYPE to W1. Then W2 sends all its USDC and HYPE to W1, and W1 to `<address>`, keeping about 0.002 HYPE each
for gas. The HYPE that the vaults hold on HyperCore stays there (section 2), and so do the 5.5 USDC C3 leaves in the
Hyperliquid vault: W2 owns them through its `VaultAccount` and takes them out once that vault holds no positions, so
keep `~/.openvaults-rehearsal`.

When a step stops on HyperCore, the log shows HyperCore's own answer (`EXPLORER` in `rehearsal.env`, knowledge X13).

### Result of 23-24 December 2026

Every stage passed except B6, which HyperCore refused ("Abstraction transition not allowed"). 230 USDC and 0.5 HYPE
went in; 227.09 USDC and 0.289 HYPE came back; 5.5 USDC stay in the Hyperliquid vault (C3). On the way the run found:
the deploy needs `--disable-block-gas-limit` and `--legacy` (the public RPC refuses `eth_feeHistory`); `Allowlist.s.sol`
cannot broadcast on HyperEVM; a vault withdrawal must leave nothing or at least $5, and a whole one from a vault with
positions almost never lands (`VaultAccount` and the site now refuse what HyperCore would drop). All 12 contracts got
an `exact_match` on Sourcify.

Keep `rehearsal.log`: it has the transaction hashes of every step. Do not commit `contracts/deployments/999.json` and `contracts/broadcast/`
from this clone: production will have its own.

## 8. What the run does not check

| What                                                           | Why                                                                                                                                 |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Drawdown stop, performance fee, lock-up, limits, access rights | EVM logic, covered by the test suite. On HyperCore it sends the same actions as A and B                                             |
| Partly filled closes, a vault without HYPE                     | covered on the model in `contracts/test/mainnet-run/Rehearsal.t.sol`. A partial fill cannot be forced with $200                     |
| Liquidation, slippage of large positions                       | cannot be checked with $200. The contract caps the closing price: 1% for a withdrawal, 0.5% to 5% after a stop                      |
| HLP                                                            | the same code as C; the lock is 4 days instead of one                                                                               |
| `recover` for staking, Hyperliquid vaults and sub-accounts     | staking returns HYPE after 7 days, sub-accounts open after $100k of volume, C checks leaving a Hyperliquid vault                    |
| Builder fee, referrer                                          | off at launch                                                                                                                       |
| Multisig as the owner                                          | `Allowlist.s.sol` with `DRY_RUN=true` prints the calls; checked at the production deploy                                            |
| The site                                                       | can change without a deploy. To see it on this deployment: `npm run contracts:sync`, then `NEXT_PUBLIC_NETWORK=mainnet npm run dev` |
| Testnet                                                        | other market ids and empty books; the question is how mainnet behaves                                                               |

## 9. Run on the new factory (draft public vaults, pay at fulfilment)

### 9.0 What changes from sections 1–8

- **The production factory, not a rehearsal one.** The vaults run on the new Safe-owned factory, after the allowlist
  batch (docs/DEPLOY.md step 7). Owner steps (tunables, builder) are Safe transactions, prepared with
  `contracts/script/SafeBatch.s.sol` or the Transaction Builder by hand; nobody holds an owner key.
- **The vaults stay public as test cases.** Each vault gets one entry in `web/lib/config/testCases.ts`
  (`TEST_CASES`): `network: 'mainnet'`, address, one-line scenario, a note on what was done and what came out, and
  the transactions worth opening. The site lists them under Test cases and keeps them out of Discover. Name each
  vault "Test case: …" so a reader of the chain sees it too.
- **Roles and ledger.** Instead of `run.py`'s W1 and W2: `F` funds, `L1`–`L4` leaders, `U1`–`U3` depositors, `X`
  outsider, `B` = the platform builder of the factory (no new account). Every transfer is written down with its
  transaction, as `rehearsal.log` did; the rows also go into the test case's note.
- **Budget.** About 1,100 USDC and 4 HYPE: T1 needs open positions worth about 260 USD, the rest uses minimum seeds.
- Constants of this version (`OpenVaultBase`): `CLOSES_PER_CALL` 8, `MAX_ACTIVE` 30, `MAX_TRACKED_SPOTS` 8 (both
  modes), `PRUNE_FLOOR_BLOCKS` 30, a counted resting order is released by `cancelOrder` only once it is 30 blocks and 30 s old; tunables at their
  defaults (docs/PARAMETERS.md 2a) unless T7 changed them.

### 9.1 Scenarios

**T1. Public vault, more than 8 positions, withdrawal over several calls** (vault `L1`, strict, 12 perps listed:
BTC, ETH, SOL, HYPE and 8 liquid others; exposure cap 3x; lock-up 1 hour; seed 150)

| Step | Action                                                                                                          | Expected                                                                                                                                                                          |
| ---- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1.1 | `L1` creates the vault with part of the list, adds the rest with `listMarkets`, then `start`; `U1` deposits 150 | before `start` a deposit reverts `NotStarted` and `draft()` is true; after it `listMarkets` reverts `AlreadyStarted`; `activeMarkets(asset)` lists nothing before the first order |
| T1.2 | Trader key opens 12 positions of about 22 USD each (IOC)                                                        | each market enters the active set on its first opening order; NAV and the info API agree                                                                                          |
| T1.3 | After the lock-up `U1` withdraws everything                                                                     | `Withdrawn` with the exit price; the call pays what free USDC covers (`WithdrawalPaid`, close fee in `fee`) and sends no closes itself (more than 8 active assets)                |
| T1.4 | `X` calls `processWithdrawal(id, [])` until the record is done                                                  | the chunk calls send at most 8 closes each and pay nothing (`openRound()` walks on); later calls pay in parts, each at its call's exit price, with `roundFee` > 0                 |
| T1.5 | After the last payment                                                                                          | `paidShares` = `shares`; the sum of `WithdrawalPaid.assets` + fees matches the exit prices of the paying calls; gas of every call under 2.5M                                      |
| T1.6 | `U2` deposits while T1.4's shares wait                                                                          | the deposit pays up to 2 queued records with its USDC (`DEPOSIT_SIDE`) before anything goes to HyperCore                                                                          |

**T2. Spot: a resting buy and the USDC hold guard** (knowledge P8; vault `L1`, spot HYPE/USDC and
UBTC/USDC listed)

| Step | Action                                                              | Expected                                                                                                      |
| ---- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| T2.1 | `moveUsdc` 40 to spot; IOC buy of UBTC for 12 USD, then sell it all | UBTC balance 0 (or dust under 10 USD)                                                                         |
| T2.2 | GTC buy of HYPE with a client id, 5% under the mark                 | rests; spot-balance precompile 0x801 for USDC on the vault shows the order's USDC as `hold`, and nothing else |
| T2.3 | `X` calls `prune` on UBTC while the HYPE buy rests                  | reverts `CannotPrune` (USDC on hold)                                                                          |
| T2.4 | `cancelOrder` on the HYPE buy right away                            | the cancel is sent; the order stays counted (`activeMarkets(HYPE pair)` resting count unchanged)              |
| T2.5 | `cancelOrder` again once 30 blocks and 30 s have passed             | released; `hold` back to 0; `prune` on UBTC and HYPE now succeeds                                             |
| T2.6 | Record: whether `hold` ever showed for anything but a resting buy   | goes into knowledge P8                                                                                        |

**T3. HIP-3** (vault `L1`, one `xyz` market listed)

| Step | Action                                                       | Expected                                                                 |
| ---- | ------------------------------------------------------------ | ------------------------------------------------------------------------ |
| T3.1 | `moveDexUsdc` 20 to `xyz`; one IOC trade of 11 USD; close it | the dex enters the active set on the move; NAV counts its margin summary |
| T3.2 | Move the USDC back; after 30 blocks `prune` the dex          | allowed once flat and empty; refused before the floor                    |

**T4. Prune and reactivate** (vault `L1`)

| Step | Action                                                                                   | Expected                                                                       |
| ---- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| T4.1 | Close one perp to zero; `X` calls `prune` within 30 blocks, then after                   | `CannotPrune` first, then removed from the active set                          |
| T4.2 | `prune` on a perp with a position                                                        | `CannotPrune`                                                                  |
| T4.3 | `reactivate` on a listed perp that is active, or flat                                    | `NothingToClose`                                                               |
| T4.4 | If a fill lands after a prune (a GTC whose cancel failed): `X` calls `reactivate(asset)` | the perp is back in the active set and in the NAV; record the tx if it happens |

**T5. Cancel floors and exposure release** (vault `L1`): a GTC opening order with a client id, `cancelOrder` before
30 blocks / 30 s (the order stays counted in the exposure check: a second order that would cross the cap reverts),
then after (released; the second order goes through). Client ids are never reused (`cloidPlaced`).

**T6. Builder fee** (vault `L2`, API mode, key `K1`)

| Step | Action                                                                                           | Expected                                                                             |
| ---- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| T6.1 | After activation read `builder()` and `builderMaxFeeRate()` on the vault                         | equal the factory's; `info` `maxBuilderFee` for (vault, `B`) equals the rate         |
| T6.2 | `K1` order through the API with `builder: {b: B, f: NEXT_PUBLIC_BUILDER_FEE}`; one above the max | first charged and credited to `B`'s HyperCore account; second refused by HyperCore   |
| T6.3 | Order from the site terminal on `L2`                                                             | carries the site's builder fee                                                       |
| T6.4 | A strict vault's order (T1)                                                                      | no builder fee (CoreWriter orders have no builder field)                             |
| T6.5 | `X` calls `approveBuilder()` on `L2` while the factory's values equal the vault's                | refused for `X` (only the leader resends the same values); `L2`'s leader may call it |
| T6.6 | On `L2` read a fill of T6.2 in `userFills`                                                       | `fee` = base fee + `builderFee` (knowledge V12): the builder fee is paid on top      |

**T6b. Platform trading fee on a public vault** (vault `L1`, strict; `F` the FeeRouter, `B` the platform builder)

| Step  | Action                                                                                                                                                                           | Expected                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T6b.1 | Leader sends a market order (tif Ioc) of about 100 USD through the site; read `F`'s and the leader's shares, `netAssets()`, `totalSupply()` and `quotePrices()` before and after | `PlatformTradeFeePaid(asset, notional, fee, F, shares)` in the receipt with fee = min(notional, order cap) × `platformTradeFeeBps` / 10000 × the leader's share of the vault; `F`'s shares up by `shares` and the leader's down by `shares` plus the leader referrer's part (`ReferralSharesPaid`, if any), together worth the fee at the withdrawal price; `netAssets()`, `totalSupply()` and both quotes unchanged to the unit; the order the only CoreWriter action in the receipt; `B`'s spot USDC unchanged |
| T6b.2 | A resting order (Gtc), then a reduce-only Ioc that only closes, then an Ioc whose fee needs more shares than the leader holds above the minimum share                            | no event and `F`'s shares unchanged for the first two; the third reverts `LeaderStakeTooLow(sharesNeeded, sharesFree)`                                                                                                                                                                                                                                                                                                                                                                                           |
| T6b.3 | A withdrawal that closes positions, and the stop's closes                                                                                                                        | no `PlatformTradeFeePaid`, `F`'s shares unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| T6b.4 | `netAssets()` right after the order's block and one block later                                                                                                                  | the same as before the order in both: the fee moved shares, no USDC                                                                                                                                                                                                                                                                                                                                                                                                                                              |

**T7. Tunables** (Safe; vault `L1`)

| Step | Action                                                                                                                         | Expected                                                    |
| ---- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| T7.1 | `U3` withdraws 6 USDC worth                                                                                                    | `BelowMinimum` (10 USDC)                                    |
| T7.2 | Safe signs `setTunables` with `minWithdrawal` 5 USDC, the rest unchanged (`TUNABLE_MIN_WITHDRAWAL=5000000`, owner-calls batch) | `TunablesSet` with all six values; `tunables()` shows it    |
| T7.3 | `U3` withdraws 6 USDC worth again                                                                                              | accepted: an existing vault reads the new value             |
| T7.4 | Safe signs `setTunables` back to the defaults                                                                                  | `tunables()` = (10000000, 5, 15552000, 10, 1, 30)           |
| T7.5 | Simulate (Safe screen or `cast call --from <Safe>`) a `coreCreditBlocks` of 4                                                  | reverts `InvalidParams("coreCreditBlocks")`; nothing signed |

**T8. Stop and distribution with more than 8 positions** (vault `L3`, strict, 10 perps open, HYPE spot, a resting
GTC; `U3` deposited 30 and has a queued withdrawal)

| Step | Action                                       | Expected                                                                                |
| ---- | -------------------------------------------- | --------------------------------------------------------------------------------------- |
| T8.1 | `L3` calls `triggerEmergency`                | cancels, sends the first chunk (at most 8 orders), the trading key is revoked           |
| T8.2 | `X` calls `emergencyClose` for the rest      | the remaining markets closed; a second call within the retry delay refused per market   |
| T8.3 | `X` calls `distribute`                       | a round per share, `U3`'s queued shares paid as any holder's; every call under 2.5M gas |
| T8.4 | HYPE spot left: `sellUntrackedSpot` in steps | sold; paid in a later round                                                             |

**T9. Pricing on the worse side** (vault `L1` with open perps): read `quotePrices()` before a deposit and a
withdrawal; the deposit's shares match the deposit price, the withdrawal's assets the withdrawal price; record the gap
between them against mark and oracle.

**T10. Referral code (later, not needed for the deploy)** — needs the platform's own code: an ordinary wallet
(the builder `B` fits) with $10,000 of its own volume creates it on app.hyperliquid.xyz/referrals (knowledge V11).
Then `NEXT_PUBLIC_REFERRAL_CODE` is set on the site; no contract changes. Check on an API vault (`L2`): the leader
panel applies the code with the vault's API key. Open question V11: whether an API wallet may set a referrer at all
(if not, the step fails and the feature stays off; public vaults have no API key, so it never applies to them). If it
works: `info` `referral` for the vault shows the code, a fill's base fee is 4% lower, and `B`'s referral rewards grow.

**Optional, if the budget allows:** `MAX_ACTIVE` — a 31st active asset on a strict vault reverts (30 positions of 11
USD); `MAX_TRACKED_SPOTS` — a buy of a 9th spot token reverts `TooMany`; an API vault (`L4`) with HLP through `vaultTransfer`, then `recover` as in B7.

### 9.2 After the run

- One `TEST_CASES` entry per vault (T1–T3–T5–T7 can share vault `L1`'s entry with a note per scenario; `L2` and `L3`
  get their own), committed with the web change.
- Results into knowledge P8 (T2), and the measured gas of T1.4 and T8 into
  docs/PARAMETERS.md.
- Leave the vaults open where they show something worth seeing (T1, T6); distribute and close the rest (T8 ends
  stopped by design).

## 10. The harness

`scripts/mainnet-run/` holds one harness for the current model (pay at fulfilment, public vaults): the 22 steps of the
31 Dec 2026 run, with the same checks and tolerances. It needs Python 3.11+ (standard library only), Foundry on `PATH`
and the forge artifacts (`forge build` in `contracts/`: the ABIs, event topics and error names come from there).

| Path                                    | What it is                                                                                     |
| --------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `run.py`                                | the one entry point: `python3 run.py --help`                                                   |
| `openvaults/settings.py`                | every setting, read once from the command line, the environment and the deployments file       |
| `openvaults/rpc.py`, `chain.py`         | the JSON-RPC client (rate limit, retries, past-block probe), reads, the one transaction sender |
| `openvaults/hypercore.py`               | the read precompiles and the info API, answers parsed into typed values                        |
| `openvaults/vault.py`, `participant.py` | a vault's reads and writes; the leader, depositors and referrer acting on it                   |
| `openvaults/rules.py`, `checks.py`      | the contract's formulas and tolerances, the draft's gas plan (pure), and the chain checks      |
| `openvaults/dust.py`                    | the no-unsellable-dust rule (10.3)                                                             |
| `openvaults/scenario.py`, `moves.py`    | the 22 steps, and the larger moves they are made of                                            |
| `openvaults/record.py`, `report.py`     | the run record, `status` and `export`                                                          |
| `openvaults/local_chain.py`             | the local chain with the HyperCore model of `contracts/test/mainnet-run/CoreModel.t.sol`       |
| `markets.json`                          | the public market snapshot (`run.py markets`)                                                  |
| `tests/`                                | unit tests (`python3 -m unittest discover -s tests`), a redacted copy of the 31 Dec record     |

### 10.1 Commands

Run everything in `scripts/mainnet-run`:

```sh
python3 run.py markets                       # public market data into markets.json (no keys, no money)
python3 run.py setup --leader NAME           # D1, D2 and R as keystores, the run file, the budget; prints what W1 needs
python3 run.py budget                        # the money table alone
python3 run.py run --leader NAME             # every step, resumable: a step that passed is skipped
python3 run.py run --leader NAME --retry     # runs the step that failed again; only once the log has been read
python3 run.py step dust stopA --leader NAME # the steps named, passed before or not
python3 run.py status [--balances]           # what passed, from the run record (the balances from the chain)
python3 run.py export ~/private/runs/2027-01-02.md   # the record as Markdown, without wallet addresses
```

Options: `--leader NAME` (a keystore of `~/.foundry/keystores` or a path; or `LEADER_KEYSTORE`), `--password-file
PATH` (else the password is asked once), `--skip MARKET[,MARKET]`, `--lock-token PAIR` (the pair that holds vault B's
cash), `--rpc URL`, `--deployment PATH` (or `OPENVAULTS_DEPLOYMENT`; default `contracts/deployments/999.json`), `--run
FILE` (a record in `runs/` or a path). D1, D2 and R are keystores in `~/.openvaults-run` (`OPENVAULTS_RUN_HOME`).

**The run without money**, on a local chain (anvil, the HyperCore model, the real `Deploy.s.sol`; `forge build` first):

```sh
python3 run.py local start                   # first terminal, wait for "ready"
python3 run.py run --local                   # second terminal
python3 run.py local depth 159 3             # the model fills at most 3 lots of perp 159 per order
python3 run.py local spread 159 30           # the book of perp 159 sits 30 bps either side of its mid
```

`local start` moves the previous local record (`runs/local.json`) to `runs/local.prev.json`: it named contracts of a
chain that is gone, so `run --local` starts from the first step.

### 10.2 Privacy

The repository is public. The run record (`runs/*.json`), the log (`run.log`) and any `*.out` hold wallet addresses,
the leader's included, and are git-ignored; keep them on the machine that ran the run. `export PATH` writes the Markdown
record with the wallets named by role (W1, D1, D2, R) and any other address but the vaults' and the factory's hidden;
the records are kept in a private repository.

### 10.3 No unsellable dust

A spot buy's fee is taken in the bought token and HyperCore sizes orders in whole lots, so a balance keeps a remainder
under one lot that no order can sell, and whole lots under 10 USD cannot be sold at all. The 31 Dec run left about
6.7 USD that way in its two stopped vaults (one lot of XMR2 was about 4 USD, of HTAO 1.6). The harness therefore:

- trades only spot tokens whose one lot is worth under 0.05 USD at the live price (the market loops note the others as
  not traded; at the 31 Dec prices: HSEI, HXMR, ONEAR, UENA in vault A, UMON, UPUMP, UXPL in vault B);
- sizes a spot buy so that the whole lots left after an in-token fee of up to 20 bps still make the intended sale;
- sends each vault exactly the factory's `minCoreGas` of HYPE for HyperCore gas, and never trades the HYPE pair (bought,
  that HYPE would join the NAV and its whole lots under 10 USD could not be sold);
- sells every spot token back (buying a remainder of whole lots up to a saleable size first) at the start of each stop
  step, and stops the run before `triggerEmergency` if any spot balance would still leave 0.05 USD or more;
- checks after the distribution that the dust left is under one lot of each token the vault traded.

Vault B's lock token (the spot balance that makes withdrawals short of cash) is the first of USOL, UBTC and UETH that
passes the rule, else the first of vault B's test tokens; `--lock-token PAIR` chooses it.
On mainnet pass `--lock-token USOL/USDC`: the pair the 31 Dec run passed with, one lot about 0.059 USD at that run's
prices (the 0.05 USD rule may turn it down at the live price; the option keeps it).

### 10.4 Draft public vaults

On the factory deployed on 1 Jan 2027 a public vault is a draft after `createVault`: every deposit, order and
withdrawal reverts `NotStarted` until its leader calls `start()`, and while it is a draft the leader can append
markets with `listMarkets(uint32[])`. The harness:

- creates vault A (`createA`) with the first half of its list and lists the rest in two `listMarkets` calls, each cut
  by the site's gas fit (`web/lib/create/draftPlan.ts`: 80,000 a call plus the per-market figures of the creation,
  with 30% margin) to fit a small block, and checks that each call used under 3M gas; vault B (`createB`) is created
  with its whole list;
- checks `draft()` is true and a deposit reverts `NotStarted` before the start, that the listed markets
  (`lists()`) equal the intended list in order, that `draft()` is false after `start()`, and that `listMarkets`
  then reverts `AlreadyStarted`;
- records each `listMarkets` call's gas (`listGas`) and the `start` transaction in the run record. A step run again
  finds a draft left by an earlier attempt, completes its list and starts it instead of creating another vault (a
  draft's seed cannot leave until the start).

### 10.5 The token cap and the stops

- A public vault tracks at most 8 spot tokens (`MAX_TRACKED_SPOTS`); a buy of a 9th reverts `TooMany`. A token stays
  tracked after it is sold until `prune` takes it off (30 blocks after its last order at the earliest). Before a buy
  that would pass the cap, the harness prunes a sold token (no whole lot, no resting order) once its window has
  passed, and stops the run if it would have to hold more than 8 at once: sell before buying the next. The dust rule
  is unchanged. With the allowlist of 1 Jan neither vault trades more than 7 tokens, so the prune does not happen in
  the scripted run.
- The `TooMany` check on a 9th token is not in the run: it needs 8 tokens bought and held first (fees and their
  remainders), which costs more than the check is worth; the contract tests cover it (`TrackedSpotGas.t.sol`).
- `reactivate` walks at most 32 assets (`MAX_WALKED`); the run never calls it.
- Both stops (`stopA`, `stopB`) are the leader's `triggerEmergency` (the site's "Retire"): the harness checks the
  receipt's `EmergencyTriggered` has reason 1 and records it (`stopReason`).
- The two tokens vault A holds at its stop are traded tokens whose book is within 15 bps of the oracle: the stop sells
  a token at no less than its oracle less the stop's band (50 bps at first, 50 more an hour), and a pair trading
  further off is not sold in the minutes the step waits (HXMR sat 98 bps under the XMR oracle on 1 Jan, and eight
  `emergencyClose` calls left it whole). The others are noted.
