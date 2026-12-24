# Mainnet rehearsal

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
