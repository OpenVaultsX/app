# openvaults

A small Python client for OpenVaults public vaults on HyperEVM. It reads the chain through JSON-RPC and HyperCore
through the read precompiles and the public info API, and it signs transactions with Foundry's `cast` using a
keystore the user unlocks. It needs Python 3.10+, Foundry on `PATH` and the forge artifacts (`forge build` in
`contracts/`: the ABIs, event topics and error names come from there, nothing is copied by hand). No other
dependency.

It is written for the vault model on `main` since 2026-12-31 ("Swing pricing", docs/SECURITY_REVIEW.md;
ARCHITECTURE.md section 3): a withdrawal burns its shares and fixes its amount at the request, the shares at the exit
price less a closing charge on its share of every market at that market's band, and is paid exactly that, in request
order, from the vault's cash; when the queue is short of cash, any call sends a closing round for the shortfall's
fraction of every position. The mainnet run (`web/scripts/mainnet-run/run_v3.py`, docs/MAINNET_RUN.md section 10) is
written on it.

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
print(vault.total_owed(), vault.free_cash(), vault.shortfall(), vault.last_round_block())
for w in vault.owed():                            # withdrawal records not paid yet, in payment order
    print(w.id, w.owner, to_usd(w.assets), w.cum_assets)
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
print(vault.close_bps(hype), vault.charge_rate(hype))   # the market's closing band; band + taker fee + close fee (bps)
print(vault.core_value(markets.values()), vault.core_free(), vault.locked(markets.values()))   # C, the free Core USDC, C − free
```

## Act as a participant

Every write is signed by an `Account`: a keystore of `~/.foundry/keystores` by name (`Account.named("my-key")`,
the password is asked for or read from a file), a keystore by path, or a private key on a local chain. A
`Participant` wraps the account with the actions; each waits for what it should produce and returns it:

```python
from openvaults import Account, Participant, Side, usd

me = Participant(platform, Account.named("my-key", password_file="/path/to/password"))

me.deposit(vault, usd(50))                        # approves and deposits; code=referral_key("friend") binds a referrer
payout = me.withdraw(vault, usd(20))              # withdraws, then processWithdrawal until paid
print(payout.request.charge, payout.received, payout.as_quoted, payout.rounds, payout.calls)
fill = me.trade(vault, hype, Side.BUY, 11)        # a market order worth 11 USD, waited for: Fill(filled, size, fee, ...)
resting = me.rest(vault, hype, Side.BUY, 11, cloid=1)   # a GTC 1.5% under the oracle; cancel with me.cancel(vault, hype, 1)
print(fill.filled, fill.size, fill.fee)           # the trading fee the leader paid, as PlatformTradeFeePaid said
print(me.order_refused(vault, me.order(vault, hype, Side.BUY, 1000)))   # the contract's error, without sending
```

### Withdrawals

`withdraw(shares, minAssets, markets)`: the shares are burned and the amount fixed at once: `gross = shares × P_out`
less the closing charge, `Σ_m slice_m × (closeBps_m + takerFeeBps + closeFeeBps)` over every market the vault holds,
where `slice_m` is the withdrawer's share of the position or balance and `closeBps_m` the market's closing band
(`VaultFactory.closeBps(asset)`, the platform's default of 50 bps unless the owner set one for the market). The
charge is kept by the vault; nothing about the withdrawal changes afterwards but `paid` (`Withdrawn`, `Request`).
`markets` is left empty for a public vault; an Agent-mode vault lists the perps its closing rounds should take, which
the client sorts and checks as the contract does (at most 10, perps only). `minAssets` defaults to `Vault.least_for`.

`Vault.slices(markets, burned, supply, block)` prices a withdrawal's share of every market as `CoreValuation.exitQuote`
does (a perp's `floor(size × burned / supply)` lots at the raw price its close is banded from, a tracked token's share
of its value at the oracle), and `Vault.exit_of(slices, burned, price)` is `VaultMath.exit` on them: a run checks a
`Withdrawn` event against the chain's state with these two.

Payment is in request order from the vault's USDC on HyperEVM: at once when it holds enough, otherwise after any
`processWithdrawal(id, markets)` (`Vault.process_withdrawal`, `Vault.settle`; `markets` is the perps an Agent-mode round
reduces, which `Vault.close_list` builds as the site does: the open positions, largest first, at most 10, sorted; a
public vault ignores it), which asks HyperCore for the free USDC the queue needs (it lands a block later) and, when the queue
is short of it (`totalOwed > free cash`, `Vault.shortfall`) and `coreCreditBlocks` have passed since the last one
(`lastRoundBlock`), sends a closing round: reduce-only IOCs for `fraction = min(shortfall / (C − free Core USDC), 1)`
of every position and balance, each within its market's band, a slice under 10 USD grown to it (`ClosingRound`,
`Round`; `Vault.expected_fraction` gives the fraction from the chain's state, `Vault.round_fraction` is the formula).
No payout depends on what a round filled: a round that does not fill leaves the queue short, and the next window's
round closes again.

`me.withdraw` is `request_withdrawal` followed by `settle`: `settle` calls `processWithdrawal` until the request is
paid, waiting while a round's closes land. It returns a `Payout` with the `Request`, the `Payment` (`WithdrawalPaid`:
the amount, the block, the log's place in it), what arrived, every `Round` seen and how many calls it took. Two
requests settle together, and are paid in request order:

```python
first = d1.request_withdrawal(vault, usd(25))
second = d2.request_withdrawal(vault, usd(20))   # accepted at once; paid after the first
p1, p2 = d1.settle(vault, [first, second])
assert p1.as_quoted and p2.as_quoted and (p1.payment.block, p1.payment.index) < (p2.payment.block, p2.payment.index)
```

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
