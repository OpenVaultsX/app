# openvaults

A small Python client for OpenVaults public vaults on HyperEVM. It reads the chain through JSON-RPC and HyperCore
through the read precompiles and the public info API, and it signs transactions with Foundry's `cast` using a
keystore the user unlocks. It needs Python 3.10+, Foundry on `PATH` and the forge artifacts (`forge build` in
`contracts/`: the ABIs, event topics and error names come from there, nothing is copied by hand). No other
dependency.

It is written for the vault model on `main` since 2026-12-31 ("Pay at fulfilment", docs/SECURITY_REVIEW.md;
ARCHITECTURE.md section 3): a withdrawal locks its shares in a queue (they stay in the supply), and every call that
prices the vault pays the queue in request order at its own exit price, less the platform's close fee and, once a
closing round went out for the request, the round fee; nothing is fixed at the request. When the queue needs more
than the free cash, the call sends a closing round for the shortfall's fraction of every position. The mainnet run
(`web/scripts/mainnet-run/run_v3.py`, docs/MAINNET_RUN.md section 10) is written on it.

## Units

`usd(12.5)`, `shares(1)`, `hype(0.05)` and `px(65.3)` give the integers the contracts take (6, 18, 18 and 8
decimals); `to_usd`, `to_shares`, `to_hype`, `to_px` go back. Order sizes are whole lots (`Market.lot_e8` is one lot in
HyperCore's 1e8 size unit).

## Connect and read a vault

```python
from openvaults import Chain, Core, Deployments, Platform, to_usd, to_shares

chain = Chain()                                   # https://rpc.hyperliquid.xyz/evm, chain 999
platform = Platform(chain, Core(chain), Deployments.load())   # contracts/deployments/999.json, or OPENVAULTS_DEPLOYMENT
vault = platform.vault("0x...")

print(to_usd(vault.nav()), to_shares(vault.share_price()))
quote = vault.quote()                             # Quote(deposit, withdrawal), 1e18 per USDC
print(vault.leader(), vault.leader_referrer(), vault.stopped())
print(vault.locked_shares(), vault.need(), vault.free_cash(), vault.shortfall(), vault.last_round_block())
for w in vault.queued():                          # records with shares still in the queue, in payment order
    print(w.id, w.owner, to_shares(w.unpaid), to_usd(w.paid_assets))
```

`Deployments.load()` reads the platform's addresses (factory, implementation, FeeRouter, VaultAccountFactory, the
routers, the registry) from `contracts/deployments/999.json`; `OPENVAULTS_DEPLOYMENT=/path/to/999.json` points it at
a deploy that is not committed yet. Nothing is hard-coded.

Positions and prices need a `Market` (from `markets_v3.json` via `load_markets`, or built by hand):

```python
from openvaults import Pricer, load_markets

markets = load_markets("web/scripts/mainnet-run/markets_v3.json")
hype = markets["HYPE/USDC"]
print(vault.position(hype))                       # Position(market, lots, wei, hold)
oracle, spot_mid = Pricer(platform.core).prices(hype)   # 1e8 × the human price
print(vault.close_bps(hype))                      # the closing rounds' price band on the market (bps)
print(vault.core_value(markets.values()), vault.core_free(), vault.locked(markets.values()))   # C, the free Core USDC, C − free
print(vault.close_base(markets.values()))         # what a payment's fees are charged on: perp notional + tracked tokens
```

## Act as a participant

Every write is signed by an `Account`: a keystore of `~/.foundry/keystores` by name (`Account.named("my-key")`,
the password is asked for or read from a file), a keystore by path, or a private key on a local chain. A
`Participant` wraps the account with the actions; each waits for what it should produce and returns it:

```python
from openvaults import Account, Participant, Side, usd

me = Participant(platform, Account.named("my-key", password_file="/path/to/password"))

me.deposit(vault, usd(50))                        # approves and deposits; code=referral_key("friend") binds a referrer
payout = me.withdraw(vault, usd(20))              # withdraws, then processWithdrawal until paid whole
print(payout.request.estimate, payout.received, payout.payments, payout.fees, payout.round_fees, payout.rounds, payout.calls)
fill = me.trade(vault, hype, Side.BUY, 11)        # a market order worth 11 USD, waited for: Fill(filled, size, fee, ...)
resting = me.rest(vault, hype, Side.BUY, 11, cloid=1)   # a GTC 1.5% under the oracle; cancel with me.cancel(vault, hype, 1)
print(fill.filled, fill.size, fill.fee)           # the trading fee the leader paid, as PlatformTradeFeePaid said
print(me.order_refused(vault, me.order(vault, hype, Side.BUY, 1000)))   # the contract's error, without sending
```

### Withdrawals

`withdraw(shares, minAssets, markets)`: the shares are locked in the queue (`Withdrawn(id, user, shares, price)`,
`Request`: the exit price of the call is an estimate, nothing is fixed) and stay in the supply and in the owner's
balance until paid; the record is `Withdrawal(owner, requestedAt, requestedBlock, shares, paidShares, paidAssets)`.
There is no cancellation. `markets` is left empty for a public vault; an Agent-mode vault lists the perps its closing
rounds should take, which the client sorts and checks as the contract does (at most 10, perps only). `minAssets`
defaults to `Vault.least_for` and applies only when the request is paid whole in its own call.

Every call that prices the vault (a deposit, a withdrawal, anyone's `processWithdrawal`) pays the queue in request
order from the vault's USDC on HyperEVM at that call's exit price P_out: the head gets as many shares as the cash
covers (the record whole when its worth fits), the performance fee on them, and `WithdrawalPaid(id, user, shares,
assets, fee, roundFee, done)` with `assets = (shares − perfFee) × P_out − fee − roundFee`, where `fee` is the
platform's close fee (`closeFeeBps` of the paid shares' part of the positions and tracked balances, `Vault.close_base`;
to the FeeRouter once per call) and `roundFee` the round fee (`takerFeeBps` of that part times the stayers' part of the
supply, `(supply − lockedShares) / supply`; kept by the vault), paid only once a closing round went out at or after the
request (`lastRoundBlock >= requestedBlock`). A deposit pays up to 2 records on the side, a withdrawal or a
`processWithdrawal` that sends a round 3, `processWithdrawal` alone 10 (`DEPOSIT_SIDE`, `ON_THE_SIDE`, `MAX_PER_CALL`).
`Payment` carries the event's fields with the block and the log's place in it.

The queue's need is `lockedShares × P_out` (`Vault.need`); when it is more than the free cash (HyperEVM cash + free
Core USDC, `Vault.free_cash`; `Vault.shortfall` is the difference) and `coreCreditBlocks` have passed since the last
round (`lastRoundBlock`), the call sends a closing round: reduce-only IOCs for `fraction = min(shortfall × 1.005 /
(C − free Core USDC), 1)` of every position and balance, each within its market's band (`Vault.close_bps`, default
30 bps), a slice under 10 USD grown to it while the round still has USDC to free (`ClosingRound`, `Round`;
`Vault.expected_fraction` gives the fraction from the chain's state, `Vault.buffered` and `Vault.round_fraction` are
the formula). The call also asks HyperCore for the free USDC the queue needs; it lands a block later and the next
call pays with it. No payout depends on what a round filled: a round that does not fill leaves the queue short, and
the next window's round closes again.

`me.withdraw` is `request_withdrawal` followed by `settle`: `settle` calls `processWithdrawal(id, markets)`
(`Vault.process_withdrawal`, `Vault.settle`; `markets` is the perps an Agent-mode round reduces, which
`Vault.close_list` builds as the site does: the open positions, largest first, at most 10, sorted; a public vault
ignores it) until the request is paid whole, waiting while a round's closes land. It returns a `Payout` with the
`Request`, every `Payment` of the record in order (one when the cash covered it, several when it was paid in parts
as the cash came), what arrived, every `Round` seen and how many calls it took. Two requests settle together and are
paid in request order:

```python
first = d1.request_withdrawal(vault, usd(25))
second = d2.request_withdrawal(vault, usd(20))   # accepted at once; paid after the first
p1, p2 = d1.settle(vault, [first, second])
assert p1.done and p2.done and (p1.payment.block, p1.payment.index) < (p2.payments[0].block, p2.payments[0].index)
```

The leader can bring free perp margin to HyperEVM with `withdrawFromCore` (`Vault.withdraw_from_core`,
`Participant.bring_cash`); a request the cash then covers is paid whole in its own call.

An opening order that would use margin the queue is owed reverts `QueueOwed`; closing orders are never refused for
the queue, and no market is held while a round is out on it (`me.order_refused` shows a revert without sending).

`Platform.on_fill`, `Platform.on_request` and `Platform.on_payout` are hooks a script can set to check every fill,
request and payout in one place; `Platform.roles` names the addresses `Vault.holders()` reports by, and
`Platform.markets` (by order asset id) the markets a run knows.

Creating a vault, the referral router and the profile registry:

```python
from openvaults import Mode, VaultParams

params = VaultParams("my vault", "MYV", Mode.PUBLIC, (markets["BTC"], markets["HYPE/USDC"]), lockup_seconds=3600)
vault, receipt = me.create_vault(params, seed=usd(100))          # pays the creation fee + HyperCore gas in HYPE
me.set_profile(vault, {"headline": "what the vault does"})
key = me.register_code("my-code")
print(platform.referrals.referrer_of(me.address))
```

## What it is not

It sends no transaction on its own, keeps no key and never reads a password from the shell. A revert comes back as
`ChainError` with the contract's error name (`NotReady(uint256) 123`); `NotReady` on an estimate is retried for 40 s,
since the contracts use it for "the next block".
