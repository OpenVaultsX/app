# openvaults

A small Python client for OpenVaults public vaults on HyperEVM. It reads the chain through JSON-RPC and HyperCore
through the read precompiles and the public info API, and it signs transactions with Foundry's `cast` using a
keystore the user unlocks. It needs Python 3.10+, Foundry on `PATH` and the forge artifacts (`forge build` in
`contracts/`: the ABIs, event topics and error names come from there, nothing is copied by hand). No other
dependency.

It is written for the vault model on `main` since 2026-12-30 ("Model A", docs/SECURITY_REVIEW.md): a withdrawal
fixes its amount at the request, sends one closing round at the band its owner chose and is resolved once the closes
have landed. The mainnet run (`web/scripts/mainnet-run/run_v3.py`, docs/MAINNET_RUN.md section 10) is written on it.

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
print(vault.total_owed(), vault.pending_burned(), vault.open_round())
for w in vault.unresolved():                      # withdrawal records whose closes are out or waiting
    print(w.id, w.owner, to_usd(w.assets), w.max_slippage_bps, w.sent_block, w.waiting)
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
```

## Act as a participant

Every write is signed by an `Account`: a keystore of `~/.foundry/keystores` by name (`Account.named("my-key")`,
the password is asked for or read from a file), a keystore by path, or a private key on a local chain. A
`Participant` wraps the account with the actions; each waits for what it should produce and returns it:

```python
from openvaults import Account, Band, Participant, Side, usd

me = Participant(platform, Account.named("my-key", password_file="/path/to/password"))

me.deposit(vault, usd(50))                        # approves and deposits; code=referral_key("friend") binds a referrer
payout = me.withdraw(vault, usd(20))              # withdraws at the Auto band, then processWithdrawal until paid
print(payout.request.charge, payout.resolution, payout.received, payout.as_quoted)
fill = me.trade(vault, hype, Side.BUY, 11)        # a market order worth 11 USD, waited for: Fill(filled, size, fee, ...)
resting = me.rest(vault, hype, Side.BUY, 11, cloid=1)   # a GTC 1.5% under the oracle; cancel with me.cancel(vault, hype, 1)
print(fill.filled, fill.size, fill.fee)           # the trading fee the leader paid, as PlatformTradeFeePaid said
print(me.order_refused(vault, me.order(vault, hype, Side.BUY, 1000)))   # the contract's error, without sending
```

### Withdrawals

`withdraw(shares, minAssets, maxSlippageBps, markets)`: the band of the closes is `Band.AUTO` (the site's rule: the
worst market's book impact × 1.5 + 5 bps, from the info API's books; 1% when a book cannot be read; 10 bps with no
position to close), `Band.NARROWEST` (10 bps), `Band.WIDEST` (500 bps) or a number of bps. The fixed closing charge
is `(band + taker fee + the vault's close fee) × the share of the positions`, kept by the vault; what is owed is fixed at
the request (`Request`, from `Withdrawn`). `markets` is left empty for a public vault; an Agent-mode vault lists the
perps its closes should take, which the client sorts and checks as the contract does (at most 10, perps only).

`me.withdraw` is `request_withdrawal` followed by `settle`: `settle` calls `processWithdrawal` until the request is
paid, sending a round that waits for the one ahead, resolving one whose closes landed `coreCreditBlocks` ago, and
letting the USDC asked from HyperCore land. It returns a `Payout` with the `Request`, the `Resolution`
(`WithdrawalResolved`: `filled_bps`, `assets`, `shares_returned`, `reason` as `Resolved.FULL`, `UNFILLED` or
`STOPPED`), what arrived and how many calls it took. A request whose closes did not fill within its band resolves
cancelled: nothing paid, every share back, nothing charged. Two requests settle together:

```python
first = d1.request_withdrawal(vault, usd(25))
second = d2.request_withdrawal(vault, usd(20))   # accepted at once; its closes wait for the first to resolve
p1, p2 = d1.settle(vault, [first, second])
```

An opening order that would use margin the queue is owed reverts `QueueOwed`; closing orders are never refused for
the queue (`me.order_refused` shows a revert without sending). The review-11 build also refused the leader's orders on
a market whose close was out and unread (`MarketBusy`); the follow-up lets the leader trade and attributes fills to
the leaver first, so a run treats that refusal as a property of the platform it finds, not as a rule.

`Platform.on_fill`, `Platform.on_request` and `Platform.on_payout` are hooks a script can set to check every fill,
request and payout in one place; `Platform.roles` names the addresses `Vault.holders()` reports by, and
`Platform.markets` (by order asset id) is how the Auto band finds a vault's positions when a call names no markets.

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
