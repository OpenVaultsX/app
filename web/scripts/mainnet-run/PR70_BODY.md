# Mainnet test run v3 on swing pricing

The run harness (`web/scripts/mainnet-run/run_v3.py` and the `web/scripts/openvaults` client package, docs/MAINNET_RUN.md
section 10) ported to the vault model on `main` since 2026-12-31 ("Swing pricing", docs/SECURITY_REVIEW.md; ARCHITECTURE.md
section 3): a withdrawal's amount fixed at the request with a closing charge per market at the market's band, paid exactly
that in request order from the vault's cash; closing rounds sized on the queue's shortfall, one per credit window. It runs
on the factory, FeeRouter and VaultAccountFactory that the deploy from `main` will write to `contracts/deployments/999.json`;
nothing is hard-coded, and a deployments file of an earlier platform is refused (`tunables()` with five fields, no
`closeBps(asset)`).

## What changed in the client (`web/scripts/openvaults`)

- `withdraw(shares, minAssets, markets)`: no band argument. `Request` (from `Withdrawn`: shares burned, owed, `closeNotional`,
  the fixed charge, the price) carries the `ClosingRound` the same call sent and the `WithdrawalPaid` if it paid at once.
  `Round` (`ClosingRound`: caller, fraction, closedNotional, done) and `Payment` (`WithdrawalPaid`: amount, block, log index)
  are new; `Payout` is (request, received, payment, rounds, calls) and `as_quoted` means received = `WithdrawalPaid.assets` =
  `Withdrawn.assets`. Gone: `Band`, the Auto band, `Resolution`, `Resolved`, `pending_burned`, `unresolved`, `charge_bps(band)`,
  `MIN_/MAX_BAND_BPS`.
- `Withdrawal` is the seven-field record (`owner, requestedAt, paid, shares, price, assets, cumAssets`); `Tunables` has six
  fields (`closeBps` last); `Vault.close_bps(market)` / `Factory.close_bps(asset)` read the per-market band, `charge_rate` adds
  the taker and close fees.
- The queue's cash, as the contract reads it: `cash`, `core_free`, `free_cash`, `core_value(markets)` (C), `locked` (C − free
  Core USDC), `shortfall`, `last_round_block`, `round_fraction` (`VaultMath.roundFraction`) and `expected_fraction` from the
  chain's state; `tracked_spots` and `perp_dexes` from `lists()`.
- `Vault.slices(markets, burned, supply, block)` prices a withdrawal's share of every market as `CoreValuation.exitQuote` does
  (a perp's `floor(size × burned / supply)` lots at the raw price its close is banded from, a tracked token's share of its
  oracle value), and `exit_of` is `VaultMath.exit` on them. Every `Core` read takes a block, so a request is checked against
  the state its call saw (the end of the block before it).
- `Vault.settle`: `processWithdrawal` until paid, waiting while a round's closes land (until they freed the shortfall or the
  window passed, when the call sends the next round); it returns the rounds and the payments seen. `Core.leverage` reads the
  leverage HyperCore margins a position at.

## The scenario (21 steps, as before; narrowBand and partialClose replaced by roundSize and leaderReduce)

fund, referral, createA, depositsA, floor, prices, marketsA, gtc, dust, stopA, createB, depositsB, **position**,
**withdrawClose**, **twoLeavers**, **roundSize**, **leaderReduce**, fullExit, marketsB, stopB, closeout.

Every request is checked against `VaultMath.exit` with the factory's per-market bands (`v3_rules.check_request`: the slices
are listed per market with their bands) and every payout against the fixed amount exactly (`check_payout`); every order
against the trading-fee rule as before.

Vault B's positions are built so that the withdrawals are short of cash: at HyperCore's leverage the HYPE short (120 USD)
and the BTC long (12) lock about 13 USD of a 230 USD account, so the leader also buys USOL/USDC (the liquid pair of B's list)
with the free USDC down to about 15 USD. A spot balance is locked whole; without it no closing round would ever go out.

| Step                                                 | On mainnet                                                                                                                                                                                                                                                                                                                                   | Locally                                     |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| floor, dust, depositsB                               | withdrawals without positions (or with dust only): no round, paid exactly as quoted after the funds request; the dust slice charged at the pair's band                                                                                                                                                                                       | same                                        |
| depositsB                                            | static calls: a deposit under the minimum (`BelowMinimum`), `SharesLocked` within the lock-up                                                                                                                                                                                                                                                | same                                        |
| position                                             | HYPE short 120 USD, BTC long 12 USD, USOL bought with the free USDC but 15; the leverage printed; free cash checked under the next withdrawal                                                                                                                                                                                                | same (the model margins at 10x)             |
| withdrawClose                                        | D1 30: the charge per market (three slices, each at its `closeBps`) against the chain; the request's call sends a `ClosingRound`; paid exactly in a later block; the round's fraction against the formula, no market down by more than it (slices under 10 USD grown to it); `totalOwed` 0                                                   | same                                        |
| twoLeavers                                           | D1 20 and D2 20 back to back: D2 accepted at once (`cumAssets` after D1's); both paid exactly as quoted, D1's `WithdrawalPaid` before D2's; the rounds noted (D2's shortfall is closed by the next window's round)                                                                                                                           | same                                        |
| roundSize                                            | the cash locked again; D1 20: `fraction` = min((owed − free cash) / (C − free Core USDC), 1) from the chain at the block before the request, within rounding (3% when the RPC gives no past block); every market down by at most its fraction or the 10 USD minimum; the notional sent at most the fraction of the positions; paid as quoted | same (exact: anvil answers for past blocks) |
| leaderReduce                                         | the cash locked again; D1 20 with a round out; the leader's reduce-only buy on the HYPE short is accepted and fills; an opening buy on ETH passes or is `QueueOwed`; D1 paid exactly as quoted; the short down by the leader's close at least                                                                                                | same                                        |
| fullExit                                             | D1 leaves with about 10 USD: paid exactly; the round noted                                                                                                                                                                                                                                                                                   | same                                        |
| marketsA/B, gtc, prices, stopA/B, referral, closeout | as before (every allowlisted market, fees, referral, stop and distribution); the USOL balance is sold back within the order cap in marketsB                                                                                                                                                                                                  | same                                        |

Not forced anywhere: a round that does not fill (the model fills every close within the 50-bps band, as a liquid book does);
`local.py spread` can show the next window's round trying again. The scenario has no Agent-mode vault, so the market-list
rule (at most 10, sorted, perps only) is enforced by the client (`Vault.market_list`) and not exercised on-chain.

## Money

W1: 250 USDC (seed 100 twice, the first back before the second; D1 100; D2 40; reserve 10) and 0.2 HYPE (2 × 0.0515
creation, 0.03 for D1, D2 and R, 0.02 gas, 0.03 reserve): unchanged. Spent for good about 18 USD at HYPE 65: 2 (HyperCore
account fees) + 4.5 (HYPE left on the vaults' accounts) + 0.15 (creation fees) + 7.2 (spot dust) + 2.5 (about 1,250 USD of
orders at 0.2%: vault B's positions add 322 and the closing rounds about 150) + 0.05 (platform fees) + 1.0 (gas, about 260
transactions). Closing charges (each market's `closeBps` + 5 bps on about 300 USD of slices, about 1.7 USD) stay with the
vault and come back to W1 at the distributions. Price risk: about 320 USD of positions in vault B for some ten minutes.

## Local run

`python3 local.py` (anvil, the HyperCore model) then `python3 run_v3.py --local run` (`docs/MAINNET_RUN.md` 10.4). The
rehearsal of this port on 2026-12-31 passed fund, referral, createA, depositsA, floor and prices (6 of 21; the floor
withdrawal exercised the new request, settle and payout path) and was interrupted in marketsA when the host went to sleep
on battery (the chain mines only while the host is awake). It is resumable as it stands: with `local.py` still running,
`python3 run_v3.py --local run` goes on from marketsA; after a restart of `local.py`, delete `runs/local-v3.json` first
(the chain is new). The steps still to pass locally are marketsA, gtc, dust, stopA, createB, depositsB, position,
withdrawClose, twoLeavers, roundSize, leaderReduce, fullExit, marketsB, stopB and closeout.

## Before the mainnet run

1. Deploy from `main` (docs/DEPLOY.md), commit `contracts/deployments/999.json`, or export
   `OPENVAULTS_DEPLOYMENT=/path/to/999.json`; finish the Safe batch (`setup` checks the routers allow the factory; the
   per-market `closeBps` the batch sets are read by the run, whatever they are).
2. `forge build` in `contracts/` on that commit; `python3 run_v3.py markets`.
3. `python3 run_v3.py setup --leader <keystore>`; fund W1 as printed; `python3 run_v3.py run --leader <keystore>`.
