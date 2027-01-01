# Knowledge base

What we know about Hyperliquid, and how we know it. Changes to the contracts, the site or the docs that depend on how
HyperCore, HyperEVM, CoreWriter or API wallets behave cite a fact from here.

| File                                         | What                                                                                                                        |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| [hyperliquid-facts.md](hyperliquid-facts.md) | Facts with IDs, each with its primary source and a confidence: C confirmed, I inferred, U unknown                           |
| [decision-tree.md](decision-tree.md)         | Questions that come up in design and the facts that answer them                                                             |
| [open-risks.md](open-risks.md)               | One row per risk in our code: the fix, the test that covers it, what is left, and the status; other docs link to the row id |

Rules:

- A fact needs a primary source: Hyperliquid's docs, the official SDK's code, the official frontend's code, Circle's
  contracts, or a live mainnet read (say which). Blog posts and third-party audits only support an I or U.
- A U fact gets a step in the next mainnet run ([MAINNET_RUN.md](../MAINNET_RUN.md)), and the design assumes the
  outcome worse for depositors until a run confirms it.
- "API" means the read-only info endpoint; "API wallet" or "agent key" means a key that signs actions for an account.
- When a fact changes (a Hyperliquid upgrade, a mainnet run's result), update it here first, then the risks, then the code.
