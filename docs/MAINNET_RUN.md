# Mainnet rehearsal

> **Next run (after the new factory, 2026-12-25):** section 9 lists the scenarios for the no-market-caps version, run
> on the new production factory (owned by the Safe, docs/DEPLOY.md section 6). Its vaults are published as "mainnet
> test cases" in their own site tab, one entry per vault in `web/lib/config/testCases.ts` (see
> docs/design/NO_LIST_CAPS.md). Sections 1–8 describe the first rehearsal (23-24 December 2026) and still apply where
> section 9 says so.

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

| File                                   | What it is                                                                     |
| -------------------------------------- | ------------------------------------------------------------------------------ |
| `web/scripts/mainnet-run/rehearsal.py` | the steps, with their checks                                                   |
| `web/scripts/mainnet-run/keys.mjs`     | what the API keys do; the big-block switch                                     |
| `web/scripts/mainnet-run/local.py`     | a local chain with a model of HyperCore: the same run without money            |
| `contracts/test/mainnet-run/`          | the model, and the run as Foundry tests                                        |
| `web/scripts/mainnet-run/run.py`       | the whole run from one funded wallet: setup, deploy, the steps, the money back |

Needs Foundry, Node and Python 3. Use a separate clone, on the release commit, and run everything in
`web/scripts/mainnet-run`:

```sh
git clone --recurse-submodules https://github.com/OpenVaultsX/app.git openvaults-rehearsal
cd openvaults-rehearsal && git checkout <release commit> && git submodule update --recursive
cd web/scripts/mainnet-run
python3 run.py setup             # wallets, keys, settings, npm install, forge build; prints W1
# send W1 230 USDC and 0.4 HYPE on HyperEVM; USDC is 0xb88339CB7199b77E23DB6E890353E22632Ba630f
python3 run.py day1              # any time, about 25 minutes
python3 run.py day2 <address>    # a day after C1; everything goes back to <address>
```

**The run without money,** about 12 minutes, the same `run.py` on a local chain:

```sh
python3 local.py                                                # first terminal, wait for "ready"
python3 run.py --local day1                                     # second terminal
python3 local.py day && python3 run.py --local day2
```

`setup` makes the wallets W1 and W2 as Foundry keystores in `~/.openvaults-rehearsal` with a random password beside
them, two API keys K1 and K2 that hold no money, and `rehearsal.env` (git-ignored, readable only by its owner). The
scripts take every setting from that file and none from the shell or a default; they stop if one is missing, if `RPC`
answers with another chain id, or if W1 does not own the factory.

`day1`:

1. Stops before anything is sent if W1 has less than 220 USDC and 0.33 HYPE. Gives W2 110 USDC and 0.05 HYPE.
2. Sends W1 0.02 HYPE to HyperCore: big blocks cannot be switched on without its account there.
3. Switches W1 to big blocks, runs `Deploy.s.sol` with the platform settings of `rehearsal.env`, switches back. The
   deploy is 12 transactions, one big block a minute each, up to 7M gas. `--disable-block-gas-limit`: forge runs the
   script on its own copy of the chain first, with the latest block's limit, a small block's 3M.
4. Allows the markets of `contracts/script/allowlist/mainnet.json` one transaction each. Not through `Allowlist.s.sol`:
   the factory checks every market against HyperCore's precompiles, and forge's own copy of the chain has none.
5. Runs A1 to C1, each step once its start checks pass (it waits up to an hour for gas, the full hour or a mark gap).

`day2` runs D1 and D2 at once, waits for chain time to pass C1 by a day, runs C2, C3 and `end`, then W2 sends everything to W1 and W1 to
`<address>`. What passed is kept in `rehearsal.state.json`: `day1` or `day2` started again goes on from the first stage
that did not pass. A stage that failed is not run again until `--retry`, which is only for once the log has been read.

## 4. Steps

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

Keep `rehearsal.log`: it has the transaction hashes for the "Result" column of
[TESTNET_CHECKLIST.md](TESTNET_CHECKLIST.md). Do not commit `contracts/deployments/999.json` and `contracts/broadcast/`
from this clone: production will have its own.

**Checklist items the run answers:** 3 (B5), 10 (deploy), 13 and 39 (C2, C3), 16 (A6), 20 in part (the gas of every
transaction is in the log, up to 6 markets; 10 and 20 markets and 30 payouts stay open), 21 (B7), 27 and 35 (B6–B8, without vaults, staking and sub-accounts), 28 (`recover` 1, 4, 5), 30 (C1),
32 and 37 (B8), 46 (A11: the log notes what the stop transaction left), 51 (C1, C2).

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

## 9. Run on the new factory (no-market-caps version)

### 9.0 What changes from sections 1–8

- **The production factory, not a rehearsal one.** The vaults run on the new Safe-owned factory, after the allowlist
  batch (docs/DEPLOY.md 6.7). Owner steps (tunables, builder) are Safe transactions, prepared with
  `contracts/script/SafeBatch.s.sol` or the Transaction Builder by hand; nobody holds an owner key.
- **The vaults stay public as test cases.** Each vault gets one entry in `web/lib/config/testCases.ts`
  (`TEST_CASES`): `network: 'mainnet'`, address, one-line scenario, a note on what was done and what came out, and
  the transactions worth opening. The site lists them under Test cases and keeps them out of Discover. Name each
  vault "Test case: …" so a reader of the chain sees it too.
- **Roles and ledger.** Instead of `run.py`'s W1 and W2: `F` funds, `L1`–`L4` leaders, `U1`–`U3` depositors, `X`
  outsider, `B` = the platform builder of the factory (no new account). Every transfer is written down with its
  transaction, as `rehearsal.log` did; the rows also go into the test case's note.
- **Budget.** About 1,100 USDC and 4 HYPE: T1 needs open positions worth about 260 USD, the rest uses minimum seeds.
- Constants of this version (`OpenVaultBase`): `CLOSES_PER_CALL` 8, `MAX_ACTIVE` 30, `PRUNE_FLOOR_BLOCKS` 30, a
  counted resting order is released by `cancelOrder` only once it is 30 blocks and 30 s old; tunables at their
  defaults (docs/PARAMETERS.md 2a) unless T7 changed them.

### 9.1 Scenarios

**T1. Public vault, more than 8 positions, withdrawal over several calls** (vault `L1`, strict, 12 perps listed:
BTC, ETH, SOL, HYPE and 8 liquid others; exposure cap 3x; lock-up 1 hour; seed 150)

| Step | Action                                                                                    | Expected                                                                                                                          |
| ---- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| T1.1 | `L1` creates the vault (the site says when the list needs a big block); `U1` deposits 150 | `activeMarkets(asset)` lists nothing before the first order                                                                       |
| T1.2 | Trader key opens 12 positions of about 22 USD each (IOC)                                  | each market enters the active set on its first opening order; NAV and the info API agree                                          |
| T1.3 | After the lock-up `U1` withdraws everything                                               | the withdrawal call pays what free USDC covers and sends no closes (more than 8 active assets); `closeCost(id)` shows the hold    |
| T1.4 | `X` calls `processWithdrawal(id, [])` / `closeFor` until done                             | at most 8 close orders per call; no market closed twice in a round; `measuring()` non-zero until the last call settles            |
| T1.5 | After settlement                                                                          | `CloseCostSettled` matches the fills in `userFills`; the unused hold is refunded; `U1` paid in full; gas of every call under 2.5M |
| T1.6 | `U2` deposits while T1.4's measurement runs                                               | record what happens: no deposit to HyperCore goes out until the measurement settles (design, "Second review fixes")               |

**T2. Spot: a resting buy and the USDC hold guard** (testnet item 52, knowledge P8; vault `L1`, spot HYPE/USDC and
UBTC/USDC listed)

| Step | Action                                                              | Expected                                                                                                      |
| ---- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| T2.1 | `moveUsdc` 40 to spot; IOC buy of UBTC for 12 USD, then sell it all | UBTC balance 0 (or dust under 10 USD)                                                                         |
| T2.2 | GTC buy of HYPE with a client id, 5% under the mark                 | rests; spot-balance precompile 0x801 for USDC on the vault shows the order's USDC as `hold`, and nothing else |
| T2.3 | `X` calls `prune` on UBTC while the HYPE buy rests                  | reverts `CannotPrune` (USDC on hold)                                                                          |
| T2.4 | `cancelOrder` on the HYPE buy right away                            | the cancel is sent; the order stays counted (`activeMarkets(HYPE pair)` resting count unchanged)              |
| T2.5 | `cancelOrder` again once 30 blocks and 30 s have passed             | released; `hold` back to 0; `prune` on UBTC and HYPE now succeeds                                             |
| T2.6 | Record: whether `hold` ever showed for anything but a resting buy   | fills the Result of testnet item 52 and knowledge P8                                                          |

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
| T7.4 | Safe signs `setTunables` back to the defaults                                                                                  | `tunables()` = (10000000, 5, 300, 30, 15552000, 10)         |
| T7.5 | Simulate (Safe screen or `cast call --from <Safe>`) a `coreCreditBlocks` of 4                                                  | reverts `InvalidParams("coreCreditBlocks")`; nothing signed |

**T8. Stop and distribution with more than 8 positions** (vault `L3`, strict, 10 perps open, HYPE spot, a resting
GTC; `U3` deposited 30 and has a queued withdrawal)

| Step | Action                                       | Expected                                                                               |
| ---- | -------------------------------------------- | -------------------------------------------------------------------------------------- |
| T8.1 | `L3` calls `triggerEmergency`                | cancels, sends the first chunk (at most 8 orders), the trading key is revoked          |
| T8.2 | `X` calls `emergencyClose` for the rest      | the remaining markets closed; a second call within the retry delay refused per market  |
| T8.3 | `X` calls `distribute`                       | `U3`'s queued withdrawal paid first, then a round per share; every call under 2.5M gas |
| T8.4 | HYPE spot left: `sellUntrackedSpot` in steps | sold; paid in a later round                                                            |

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
USD); an API vault (`L4`) with HLP through `vaultTransfer`, then `recover` as in B7.

### 9.2 After the run

- One `TEST_CASES` entry per vault (T1–T3–T5–T7 can share vault `L1`'s entry with a note per scenario; `L2` and `L3`
  get their own), committed with the web change.
- Results into testnet checklist item 52 and knowledge P8 (T2), and the measured gas of T1.4 and T8 into
  docs/PARAMETERS.md.
- Leave the vaults open where they show something worth seeing (T1, T6); distribute and close the rest (T8 ends
  stopped by design).

## 10. Run on the deployed factory (v3)

`web/scripts/mainnet-run/run_v3.py` tests the platform of `contracts/deployments/999.json` with the owner's own
keystore as the leader and one funded wallet. It is written for the vault model on `main` since 2026-12-31 ("Pay at
fulfilment", docs/SECURITY_REVIEW.md; ARCHITECTURE.md section 3: a withdrawal locks its shares in a queue, every call
that prices the vault pays the queue in request order at its own exit price less the platform's close fee and, once
a closing round went out for the request, the round fee; nothing is fixed at the request; when the queue needs more
than the free cash, the call sends a closing round for the shortfall's fraction of every position, one per credit
window), so it runs on the factory, FeeRouter and VaultAccountFactory deployed from that `main`; it reads their
addresses from the deployments file alone (`--deployment PATH` or `OPENVAULTS_DEPLOYMENT` name a file not committed
yet) and refuses an earlier platform (`tunables()` of another shape, no `closeBps(asset)`, no `lockedShares()`,
`queueNeed()` or `openRound()`, forge artifacts whose `WithdrawalPaid` has no `roundFee`). The scenario is the `scenario()`
function of that file, one block per step; the rules every order, withdrawal request and payout are held to are in
`v3_rules.py`, the larger moves (a market's round trip, a stop) in `v3_checks.py`, the run's frame (settings, record,
export) in `v3_run.py`, and the chain, HyperCore and contract calls in the `web/scripts/openvaults` package (its README
shows how to use it on its own). It deploys nothing: the platform is the Safe-owned one, with its allowlist of 15 spot
pairs and the HIP-3 dexes xyz, para and io. Everything else about the rehearsal (sections 1–8) still holds: HyperCore
says nothing to a contract when it refuses an action, so the run reads the chain and the info API after every step and
prints `OK` or `FAIL` per check.

### 10.1 Names and records

Every vault the run creates is a test vault. Its name starts with `TECH_PREFIX` (`_`, set once in `run_v3.py`):
`_system markets` and `_system withdrawals`, symbols `_SYSMKT` and `_SYSWDR`. Each gets a profile in the
VaultProfileRegistry whose `headline` says it is a platform test run and not a vault to invest in. The site can
collect vaults with this prefix in a tab of their own.

The run writes a JSON record to `web/scripts/mainnet-run/runs/v3-<date>.json` (git-ignored): the vaults, every step
with its checks and transactions, every market with its fills, cost and fee shares, and the money in and out.
`python3 run_v3.py export` turns it into `docs/mainnet-runs/<date>.md` for the repository, with wallet addresses
replaced by their roles (W1, D1, D2, R) and only vault and transaction hashes kept.

### 10.2 What it checks

Wallets: W1 the leader (the owner's keystore), D1 a depositor without a code, D2 a depositor with R's code, R a
referrer. The markets go to two vaults so that each creation fits a small block (the site's gas fit,
`creationGas`, at most 2.2M per vault): A `_system markets` takes the three HIP-3 perps and the spot pairs that fit
(HYPE/USDC first), B `_system withdrawals` the four perps and the rest. A keeps the leader at 60% of the vault at
least; B has no floor and a 90-second lock-up.

| Step          | Action                                                                                                                                                                | Expected                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| fund          | W1 gives D1 100 USDC, D2 40 USDC, each and R 0.01 HYPE                                                                                                                | stops with nothing sent if W1 has less than the budget                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| referral      | R registers a code (`ovrun-…`)                                                                                                                                        | `codeOwner(key)` is R                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| createA       | W1 creates A with R's code, seed 100 USDC, creation fee + 0.05 HYPE; activates it; writes the profile                                                                 | `leaderReferrer` is R until the router's binding ends; R is credited 25% of the creation fee in HYPE on the router, the FeeRouter the rest; the whole seed is perp margin; share price 1; the headline reads back from the registry                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| depositsA     | D1 deposits 30 without a code; D2 deposits with the code, sized to the unit so that W1 lands on its 60% floor                                                         | share price unchanged; the FeeRouter gets D1's entry fee (0.01%), R nothing of it; D2's referrer is R, D2 pays no entry fee (30-day discount), its shares are deposit × supply / NAV exactly; W1 has no free shares                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| floor         | an opening market order by W1; a reduce-only order on a HIP-3 perp with no position; D2 withdraws 16                                                                  | `LeaderStakeTooLow` for the opening order (nothing sent); the reduce-only order moves no shares and opens nothing; D2's withdrawal right after its deposit is `NotReady` for `coreCreditBlocks`, then paid whole in one payment: no close fee, no round fee and no closing round without positions, the USDC asked from HyperCore pays it a block later; W1 is above the floor again                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| prices        | a buy 3% above the oracle; a buy worth 1.5 × NAV; a reduce-only sell worth 2 × NAV with no position; a buy 1.5% under the oracle                                      | `PriceOutOfBand` and `OrderTooLarge` revert; the reduce-only order costs D1, D2 and R nothing and W1 at most its share of one fee on the order cap; the buy under the bid fills nothing, pays the fee and leaves the NAV as it was                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| marketsA      | every spot pair and HIP-3 perp of A, one by one: buy about 11 USD (the first at the band's edge), sell back; HIP-3 with USDC moved to the dex and back                | each buy fills whole, the sale leaves under one lot; for every market order: fee = min(notional, cap) × 1 bp × W1's share, paid in W1's shares to the FeeRouter and R (25%), worth the fee at the withdrawal price, supply and prices unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| gtc           | a resting buy 1.5% under the oracle with a client id; `cancelOrder` at once and again after 30 blocks and 30 s                                                        | no fee; the order rests and holds spot USDC; the first cancel leaves it counted, the second releases it and the hold is gone                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| dust          | buy about 19 USD of HYPE, sell 10.5: under 10 USD of the token is left; D1 withdraws everything; the dust is bought up and sold                                       | the withdrawal price leaves the dust out; D1 is paid whole from the free USDC, the close fee on its part of the dust (10 bps of a few cents), no round and no round fee; afterwards under one lot is left                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| stopA         | a HIP-3 long, two tokens, a resting buy; W1 stops the vault; `emergencyClose` rounds; `distribute`                                                                    | stopped; the stop cancels the resting order; nothing but unsellable dust left; W1, D2, R and the FeeRouter paid the same per share                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| createB       | W1 creates B without a code: lock-up 90 s                                                                                                                             | `leaderReferrer` is still R (W1's binding on the router); the rest as createA                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| depositsB     | D1 deposits 100, D2 40; a deposit under the minimum as a static call; D2 withdraws 10 after the lock-up                                                               | `BelowMinimum` (the minimum deposit is the minimum withdrawal); `SharesLocked` within the lock-up, also after `coreCreditBlocks`; D2 still referred by R without a code; 10 USDC paid whole, no close fee, no round fee and no round without positions                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| position      | W1 shorts 120 USD of the HYPE perp, longs 12 USD of BTC, then buys a spot token (USOL/USDC, the liquid pair of B's list) with the vault's free USDC but about 15 USD  | all filled whole; the fee as above; HyperCore's leverage on the perps printed; the vault's free cash (HyperEVM cash + free Core USDC) is under the next withdrawal, so that one will need a closing round (a perp at 10x locks a tenth of its notional; a spot balance is locked whole)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| withdrawClose | D1 withdraws 30                                                                                                                                                       | `Withdrawn(id, user, shares, price)`: the shares locked (`lockedShares` and `locked[D1]` up by them, the supply and D1's balance unchanged), the record `{owner, requestedAt, requestedBlock, shares, 0, 0}`, the price the exit price the call saw; the queue is short, so the call sends a `ClosingRound` and pays nothing yet; D1 is paid in parts as the cash comes (the USDC asked from HyperCore a block later, the round's proceeds the call after): each `WithdrawalPaid` has shares = what the cash covered at P_out and assets = shares × P_out − fee − roundFee, fee = closeFeeBps × the paid shares' slice of the positions, roundFee = 5 bps taker × the slice × (supply − lockedShares) / supply (a round went out at the request), every part after the round paying it; the round's fraction is min(shortfall × 1.005 / (C − free Core USDC), 1) with shortfall = lockedShares × P_out − free cash from the chain; no market fell by more than the walk sized for it; the USDC that left the vault is the events' assets and fees; `lockedShares` back to 0 |
| twoLeavers    | D1 withdraws 20 and D2 20 back to back                                                                                                                                | D2's request is accepted at once (shares locked behind D1's, the head still D1's); whether each call sent a round is noted (the second is within the first's credit window, so usually not; its shortfall is closed by the next window's round); both paid whole, every part at the exit price of its paying call less the two fees (the same checks as withdrawClose per payment); FIFO: D1's last payment before D2's first; the rounds it took are noted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| roundSize     | W1 locks the free cash in the token again; D1 withdraws 15                                                                                                            | the request's call sends a round; its `fraction` equals min((need − free cash) × 1.005 / (C − free Core USDC), 1) with need = lockedShares × P_out after the call's own payments, read from the chain at the end of the block before the request (what the call saw) within rounding, or within 3% from the reads just before the request when the RPC gives no past block; every market fell by at most what the walk sized for it (the fraction, or the 10 USD minimum while the round still had USDC to free); the notional sent is at most the orders' sum; paid whole, each part checked                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| leaderReduce  | W1 locks the free cash again; D1 withdraws 15; while the round's closes land, W1 sends a reduce-only buy of 12 USD on the HYPE short, and tries an opening buy on ETH | the round goes out in the request's call; the reduce-only order is accepted (no market is held for a round) and fills; the opening order passes or is `QueueOwed` while the queue's USDC is on its way; D1 is paid whole at the price of each paying call whatever the leader did; the short fell by the leader's close at least                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| freeCash      | W1 sells 14 USD of the token, moves the USDC to the perp account and `withdrawFromCore`s 12 to HyperEVM; D1 withdraws 11                                              | the cash covers the request: paid whole in the request's own call, one `WithdrawalPaid`, no `processWithdrawal`; the platform's close fee only (positions are open), roundFee 0 (no round went out at or after the request), no `ClosingRound`; `minAssets` respected; the cash on HyperEVM is down by the payment                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| fullExit      | D1 withdraws everything (about 8 USD)                                                                                                                                 | no shares left; paid at the exit price of the paying call(s) less the two fees, within 3% of the estimate at the request (the rounds' costs are everyone's pro rata, the waiting shares' included); whether a round went out is noted (its slices are mostly under 10 USD: grown to the minimum while the round still has USDC to free)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| marketsB      | every perp (12 USD, open and close) and the rest of the spot pairs                                                                                                    | as marketsA                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| stopB         | BTC, ETH and SOL longs next to the HYPE short and the token, a resting buy; stop, rounds, `distribute`                                                                | as stopA                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| closeout      | R claims its router balances; D1, D2 and R send everything to W1                                                                                                      | the three are empty; W1's final balances and the run's cost are printed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

A market that does not fill or sell back does not stop the run: it is noted and listed in the record's market table
with what happened (`NOTE markets that did not fill or close`).

Every withdrawal goes through the hooks of `v3_rules.py`: `check_request` on the `Withdrawn` (the shares locked, the
record's fields, the exit price the call saw, `minAssets` when paid whole in the call) and `check_payout` on every
`WithdrawalPaid` of the record: `assets == shares × P_out − fee − roundFee` with P_out, the supply, `lockedShares`,
`lastRoundBlock`, the owner's entry price and the positions' notional read at the end of the block before the paying
call (what it saw), walked in the order the call paid, exactly; when the RPC gives no past block, the same inputs are
read now and the check is within 0.5% plus 10 units and the log says so. `fee` and `roundFee` are each checked against
their formula, the round fee 0 when no round went out at or after the request; the USDC `Transfer`s of the paying call
must be the payments' assets to each owner and the close fees to the FeeRouter, nothing else, and the FeeRouter's
balance over the block up by the fees. The run's vaults set `closeFeeBps` to 10 so the fee is not 0.

### 10.3 Money

The budget is printed by `setup` and `budget` from the live factory settings and the snapshot's prices. At HYPE 65
USD:

| Wallet | USDC                                                                                        | HYPE                                                                                                                |
| ------ | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| W1     | 250: the seed (100, twice, the first one back before the second), D1 100, D2 40, reserve 10 | 0.20: two creations at 0.0515 (fee 0.0015 + 0.05 HyperCore gas), 0.03 for D1, D2 and R, W1's gas 0.02, reserve 0.03 |

W1's USDC: 100 (seed A) + 100 (seed B, after A's distribution returned the first) + 100 (D1) + 40 (D2) + 10 (reserve)
= 250; the second seed is counted because A's money is back before B is created only if stopA passed. W1's HYPE:
2 × (0.0015 + 0.05) + 3 × 0.01 + 0.02 + 0.03 = 0.183, rounded to 0.2.

Spent for good, about 18 USD:

| Item                                              | How it adds up                                                                                                                                                                                                                                                                                                                                                                                                        | USD  |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| HyperCore's fee for a new account                 | two vaults, 1 USD each                                                                                                                                                                                                                                                                                                                                                                                                | 2.0  |
| HYPE that stays on the vaults' HyperCore accounts | 2 × (0.05 HYPE less the account fee); no function brings it back                                                                                                                                                                                                                                                                                                                                                      | 4.5  |
| Creation fees                                     | 2 × 0.0015 HYPE, the platform's 75% (R's 25% comes back to W1)                                                                                                                                                                                                                                                                                                                                                        | 0.15 |
| Spot dust that cannot be sold back                | HyperCore takes the taker fee in the token, so under one lot is left of each: XMR2 (4 USD), HTAO (1.6), HYPE (0.65), UBTC (0.5), the rest cents (USOL's lot is 6 cents)                                                                                                                                                                                                                                               | 7.2  |
| Trading fees and spread                           | about 1,250 USD of orders at about 0.2%: 15 pairs × 22, 3 HIP-3 × 22, 3 perps × 24, the dust step 60, vault B's positions 322 (the short 120, the BTC long 12, the token about 190), the closing rounds about 140 (the shortfalls 15 + 40 + 12 + 12 + 8 plus 0.5%, with slices grown to 10 USD), the leader's reduce-only order 12 and the freeCash sale 14, the stops 34 + 34 + 36 and B's positions left, about 130 | 2.5  |
| Platform close fees                               | `closeFeeBps` of the run's vaults (10 bps) × the leavers' part of the positions at each payment, about 150 USD of slices in all: to the FeeRouter                                                                                                                                                                                                                                                                     | 0.15 |
| Round fees                                        | 5 bps taker × the slices paid after a closing round × the stayers' part of the supply: a few cents, kept by the vault, so W1 gets them back at the distributions                                                                                                                                                                                                                                                      | 0    |
| Platform fees                                     | 0.01% of D1's deposits, the trading fee's platform part                                                                                                                                                                                                                                                                                                                                                               | 0.05 |
| Gas                                               | about 260 transactions at 0.1 gwei (two or three `processWithdrawal` calls per withdrawal that needs a closing round)                                                                                                                                                                                                                                                                                                 | 1.0  |

`--skip XMR2/USDC,HTAO/USDC` leaves the two dearest lots out of the market loop and saves about 5.6 USD. Prices add
risk: about 320 USD of positions in vault B (190 of USOL, the 120 HYPE short, the 12 BTC long) are open for some ten
minutes, the stops' 36 USD for a minute. The USOL position exists so that the withdrawals are short of cash: with the
perps alone at HyperCore's leverage over 200 USD of the 230 would stay free and no closing round would ever go out.

### 10.4 Commands

Needs Foundry, Node and Python 3, a clone on the release commit with `forge build` run in `contracts/`, and the
leader's keystore in `~/.foundry/keystores` (the name is passed, never stored).

```sh
cd web/scripts/mainnet-run
python3 run_v3.py markets                           # refresh markets_v3.json from the public API (optional)
python3 run_v3.py setup --leader <keystore>      # D1, D2, R in ~/.openvaults-run-v3; the budget; prints W1
# send W1 the USDC and HYPE it printed, on HyperEVM
python3 run_v3.py run --leader <keystore>        # about an hour; asks the keystore password once
python3 run_v3.py export                            # docs/mainnet-runs/<date>.md
```

`--password-file PATH` instead of the prompt; `LEADER_KEYSTORE=<keystore>` instead of `--leader`. `run` goes on
from the first step that did not pass; a step that failed is run again only with `--retry`, once `run_v3.log` has
been read, since some of its transactions may have gone through. `step NAME` runs one step; `status` lists them.

Before the run on the new platform: the deploy of docs/DEPLOY.md written to `contracts/deployments/999.json` (or
`--deployment PATH` / `OPENVAULTS_DEPLOYMENT` pointing at the file the deploy wrote), the Safe batch done (the
ReferralRouter and the VaultProfileRegistry allow the factory: `setup` checks both), `forge build` on that commit, and
`python3 run_v3.py markets` for a fresh snapshot. `setup` refuses a deployments file of an earlier platform.

The same run without money, about 30 minutes, on the local chain with the HyperCore model (prices from
`markets_v3.json`). It passed end to end on the Model A contracts on 2026-12-30 (21 of 21 steps); its rerun on the
swing-pricing contracts is recorded in the pull request (web/scripts/mainnet-run/PR70_BODY.md). The model cannot
show fill prices or price moves, so the market table's slippage column fills only on mainnet. `local.py spread P B`
sets a perp's book B bps either side of its mid (a round's close banded under it does not fill and the next window's
round tries again) and `local.py depth P N` fills at most N lots per order; the scenario uses neither (every round
fills in the model, as a 50-bps band on a liquid book does on mainnet):

```sh
caffeinate -dimsu python3 local.py                  # first terminal, wait for "ready"
caffeinate -dimsu python3 run_v3.py --local run     # second terminal
```

On a Mac `caffeinate -dimsu` keeps the host awake for as long as the process runs: the chain mines only while the
host is awake, and a run on battery was interrupted by sleep once.

### 10.5 When a step fails

Look at `run_v3.log` and the run file first; the money can be taken out at any time with `step stopA` or
`step stopB` (stop and distribute) and `step closeout`.

| What you see                                                                      | What it is                                                                                                                                                                                                   | What to do                                                                                                        |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `W1 … needs … more. Nothing was sent`                                             | W1 is short of the budget                                                                                                                                                                                    | send the difference, run again                                                                                    |
| `the ReferralRouter does not allow this factory`                                  | the Safe batch after the deploy is not done                                                                                                                                                                  | nothing was sent; finish docs/DEPLOY.md 6.7 first                                                                 |
| `FAIL … trading fee = …`                                                          | the contract charged another fee than its rule says                                                                                                                                                          | a contract finding: stop the run, read the receipt's `PlatformTradeFeePaid`                                       |
| `FAIL … prices unchanged to the unit`                                             | an order moved the holders' price                                                                                                                                                                            | a contract finding, unless the RPC answered for the wrong block (the log says "no past block": a tolerance check) |
| `FAIL … the buy filled whole` on one market                                       | HyperCore refused or did not fill the order                                                                                                                                                                  | the run goes on; look the order up (section 6, command 1) and report the market                                   |
| `FAIL W1 is at its floor` / `LeaderStakeTooLow` missing                           | D2's deposit did not land W1 on the floor                                                                                                                                                                    | prices moved between the read and the deposit: a vault without positions should not do this; report it            |
| `STOPPED: … NotReady`                                                             | a withdrawal within `coreCreditBlocks` of a deposit outlasted the 40 s the script gives it                                                                                                                   | run the step again with `--retry`                                                                                 |
| `FAIL … lockedShares and the owner's locked shares went up by the request`        | the request locked other shares than it said, or the supply or the owner's balance moved                                                                                                                     | a contract finding: compare `Withdrawn` with `lockedShares()`, `locked(owner)` and `totalSupply()` at the block   |
| `FAIL … assets = shares × P_out of the paying call − fee − roundFee`              | a `WithdrawalPaid` is not the formula on the state its call read (the log prints P_out, the notional, the supply and the locked shares it used)                                                              | a contract finding unless the RPC gave no past block (then a 0.5% tolerance applies and the log says so)          |
| `FAIL … fee = …` / `FAIL … roundFee = …` / `FAIL … no round fee`                  | a fee differs from `VaultMath.closeFee` / `VaultMath.roundFee`, or a round fee was paid with no round at or after the request                                                                                | a contract finding: compare `lastRoundBlock` with the record's `requestedBlock`                                   |
| `FAIL conservation: …`                                                            | the USDC that left the vault in the paying call is not the events' assets plus the close fees, or the FeeRouter's balance moved by something else                                                            | a contract finding: read the call's `Transfer` logs                                                               |
| `FAIL … the vault's free cash is under the withdrawal`                            | the token buy that locks the cash did not fill, or the free USDC is larger than expected (another leverage)                                                                                                  | the step sends nothing after it; read the log's free-cash line, run the step again with `--retry`                 |
| `FAIL … D1 was paid in parts as the cash came`                                    | withdrawClose: the first `processWithdrawal` paid the record whole (more USDC on HyperEVM than expected), or nothing was paid after the round                                                                | read the payments in the log; the per-payment checks still hold; a contract finding only if a part was mispriced  |
| `FAIL … the round's fraction is min(shortfall × 1.005 / (C − free Core USDC), 1)` | `ClosingRound.fraction` differs from the formula on the chain's state at the block before the request (the log prints the need, the free cash and the shortfall it used)                                     | a contract finding unless the RPC gave no past block (then a 3% tolerance applies and the log says so)            |
| `FAIL … fell by at most the fraction of what it held`                             | a market fell by more than the round's fraction (and more than the 10 USD minimum)                                                                                                                           | a contract finding: compare `ClosingRound.closedNotional` with the positions before and after                     |
| `FAIL … the reduce-only order on HYPE went through and filled`                    | the leader's closing order while the round's closes landed was accepted by the contract but HyperCore did not fill it                                                                                        | look the order up (section 6, command 1); the leaver's payout is checked either way                               |
| `STOPPED: withdrawals … are not all paid after 30 processWithdrawal calls`        | the rounds did not free what the queue is short of (the book moved out of the bands, the closes did not fill)                                                                                                | `processWithdrawal` by hand once a window; the step again with `--retry`; or `step stopB` to pay everyone         |
| `FAIL … the USDC is free perp margin` / `… brought 12 USDC to HyperEVM`           | freeCash: the token sale, the move to the perp account or `withdrawFromCore` did not land                                                                                                                    | the step again with `--retry` (the cash that did land stays on HyperEVM)                                          |
| `the factory … is not a pay-at-fulfilment platform`                               | the deployments file names an earlier platform                                                                                                                                                               | point `--deployment` / `OPENVAULTS_DEPLOYMENT` at the new deploy's file                                           |
| `no positions and no saleable token balance left` fails                           | the stop's closes did not fill in 8 rounds                                                                                                                                                                   | `emergencyClose` by hand once a minute (the band widens hourly), then `step stopA`/`stopB` with `--retry`         |
| `every holder was paid the same per share` fails                                  | `distribute` paid someone differently                                                                                                                                                                        | a contract finding unless a holder had a gain (the performance fee); compare `Distributed` events                 |
| `NOTE … the order activated the pair and the vault's own … joined the NAV`        | the first buy on HYPE/USDC makes the vault's gas HYPE a tracked token; the fee's shares for that one order are priced on the NAV before it joined, less its unsellable part (about 1.5% more shares from W1) | expected once per vault; nobody else's price moves. Worth a line in the next review                               |
