# Decision tree

Questions that come up when changing the contracts, the site or the docs, and the answer each fact supports. Fact IDs
point to [hyperliquid-facts.md](hyperliquid-facts.md); risks to [open-risks.md](open-risks.md).

**General rule.** Where a fact is U (unknown), design for the outcome worse for depositors, and add a step to the next mainnet run ([MAINNET_RUN.md](../MAINNET_RUN.md)).
Never decide from memory: find the fact, or research it from a primary source and add it first.

## 1. Can the leader's API key do X?

```
Is X a user-signed action (EIP-712 "HyperliquidTransaction:…")?          [A1]
├── yes → the key cannot do it for the vault                               [A2]
│         (withdraw, send to another address, usdClassTransfer, delegate,
│          unstake, approve agents or builder fees)
└── no, it is an L1 action
    ├── is there an "agent" variant with a restriction? → that restriction  [A4 same address only, A5 no delegation]
    ├── does the official frontend sign it with the agent key?
    │   ├── yes → assume the key can do it                                  [A7 vaults, A8 borrow/lend, A9 sub-accounts, deploys]
    │   └── no evidence → U: assume it can; add a mainnet run step          [A10 sub-account transfers]
    └── trading actions → yes, also for sub-accounts                        [A3, A11]
```

Consequence: "the key can only trade" is false. Moving value out of the account is possible through trades against an
accomplice, deposits into an accomplice's vault (A7, R9) and deploy fees (A9). Borrowing (A8) no longer lifts the share
price: the NAV subtracts the debt (R2).

## 2. Does a CoreWriter action we send take effect, and when?

```
Does the vault's HyperCore account exist before this EVM block?            [W7]
├── no → the action is dropped. Activate first, act a block later.
└── yes → it runs after the EVM block, possibly seconds later              [W5]
          ├── reads in the same block do not see it                         [P2]
          ├── it can fail with no event to the EVM                          [W6]
          │   → contract state must not assume success; re-check later
          └── several actions in one tx: order undocumented                 [W8] → do not depend on it (R14)
```

## 3. Is money in place P counted in the share price?

| P                                                                           | Counted?                                                                                                                                | Why / fact                                     |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| USDC on HyperEVM (minus held payouts and USDC set aside for a distribution) | yes                                                                                                                                     | our NAV formula                                |
| USDC sent to HyperCore                                                      | yes, until HyperCore shows it landed, at most `coreCreditBlocks`                                                                        | W5, X2 → R5, R21                               |
| Spot USDC, perp account value on tracked dexes                              | yes, in standard mode                                                                                                                   | X8 → R3                                        |
| Tracked spot tokens (factory-allowed pairs)                                 | at the same coin's perp oracle only                                                                                                     | P4, M1, M3 → R16                               |
| Tracked Hyperliquid vaults                                                  | at `equity`                                                                                                                             | X6, X7 → R7                                    |
| Borrowed USDC                                                               | counted as cash, debt subtracted (`CoreValuation.borrowed` reads the borrow-lend precompile with 30k gas; a failing read means no debt) | A8, P6 → R2; units: A8, P6                     |
| Sub-accounts, staking, lending supply, untracked vaults/dexes/tokens        | no                                                                                                                                      | the contract cannot see or value them on-chain |

## 4. Can the contract bring money back from P?

| P                                  | Can it?                                                                           | How / fact                                                           |
| ---------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Untracked Hyperliquid vault        | after the lock; whatever is left                                                  | action 2 (W2); A7, X6 → R9                                           |
| Staking (undelegated)              | yes, after the 7-day queue                                                        | action 5 (W2); the key cannot delegate (A2)                          |
| Lending supply                     | yes                                                                               | action 15 (W2)                                                       |
| Untracked HIP-3 dex (main account) | free USDC                                                                         | action 13 (W2)                                                       |
| Sub-account, main dex and spot     | free USDC (`withdrawable` on the main dex)                                        | action 13 with subAccount (W2); `recover` kind 3 → R8                |
| Sub-account on HIP-3 dexes         | free USDC                                                                         | action 13 with subAccount and dex (W2); `recover` kind 6 → R10       |
| Account mode (main or sub-account) | yes                                                                               | action 16 (W2); `recover` kind 5, and kind 3 for a sub-account → R10 |
| Positions in a sub-account         | no                                                                                | W3                                                                   |
| Untracked spot tokens              | only by selling: after a stop, `sellUntrackedSpot` (25% per step on its own book) | action 1 (W2) → R11                                                  |

## 5. Can the contract close a position?

```
On the vault's own account?  → yes: action 1, reduce-only IOC, ×1e8 price and size,   [W2, P4, X10]
                               at least $10 per order                                   [X9 → R13]
In a sub-account?            → no                                                       [W3]
```

## 6. Units

Prices, sizes and balances: P4. Asset ids: P5. Order price precision: X10. USDC on HyperCore has 8 decimals (P4);
CoreWriter USDC amounts are in those units (×100 from 6-decimal USD).

## 7. How many markets and positions may a vault have?

```
Public (strict) vault:
  listed markets    → no cap; a permission list only                          [W9 → R12, history/no-list-caps]
  held at once      → at most 30 active assets (perps + tokens): each held one is read on every
                      deposit and withdrawal, and 30 is what fits a small block with room   [W9, V9: median vault holds 2]
  closing           → in chunks of CLOSES_PER_CALL per call, continued by anyone
  held but unread   → a fill after a prune or a balance that arrived early: anyone's reactivate   [R23, R24]
API (agent) vault   → no cap on positions: the NAV reads one margin summary per dex, and
                      closes are listed by the caller, market by market            [W9]
```
