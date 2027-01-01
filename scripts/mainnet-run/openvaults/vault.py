"""A public (strict) OpenVault: its reads, and its writes signed by an `Account`."""

from __future__ import annotations

import json
import time
from collections.abc import Iterable, Mapping, Sequence

from .abi import address_of
from .chain import Account, Chain, cast, signed, word
from .contracts import Contract, Factory
from .dust import SpotHolding
from .hypercore import Core, InfoClient
from .markets import Pricer
from .model import (
    USDC_TOKEN,
    ActiveMarket,
    Distribution,
    Market,
    Mode,
    Order,
    Payment,
    Position,
    Quote,
    Request,
    Role,
    Round,
    TrackedSpot,
    TradeFee,
    Tunables,
    VaultLists,
    Withdrawal,
)
from .rpc import LATEST, BlockTag, ChainError, Receipt
from .units import BPS, SHARE, core_usdc, lots_value, shares_value, wei_value


class Vault(Contract):
    """One vault by address. Reads name the contract's views; writes take the signing account first."""

    NAME = "OpenVault"

    def __init__(self, chain: Chain, core: Core, info: InfoClient, address: str) -> None:
        super().__init__(chain, address)
        self.core, self.info, self.pricer = core, info, Pricer(core)

    def __repr__(self) -> str:
        return f"Vault({self.address})"

    def _at(self, name: str, *args: object, block: BlockTag = LATEST) -> list[int]:
        return self.chain.call(self.address, self._sig(name, len(args)), *args, block=block)

    def _one(self, name: str, *args: object, block: BlockTag = LATEST) -> int:
        return self._at(name, *args, block=block)[0]

    # ---- shares and prices

    def nav(self, block: BlockTag = LATEST) -> int:
        """`netAssets()`: USDC (6 decimals) the vault is worth, signed."""
        return signed(self._one("netAssets", block=block))

    def share_price(self, block: BlockTag = LATEST) -> int:
        """`sharePrice()`: USDC per share at the mark, 18 decimals."""
        return self._one("sharePrice", block=block)

    def quote(self, block: BlockTag = LATEST) -> Quote:
        w = self._at("quotePrices", block=block)
        return Quote(w[0], w[1])

    def supply(self, block: BlockTag = LATEST) -> int:
        return self._one("totalSupply", block=block)

    def balance_of(self, who: str, block: BlockTag = LATEST) -> int:
        return self._one("balanceOf", who, block=block)

    def holders(self, roles: Mapping[Role, str], block: BlockTag = LATEST) -> dict[Role, int]:
        """The shares of the run's roles, read in one block."""
        got = self.chain.read([(self.address, "70a08231" + word(a)) for a in roles.values()], block)
        return {role: (x or [0])[0] for role, x in zip(roles, got, strict=False)}

    def priced_assets(self) -> int:
        """What the withdrawal price values the whole vault at."""
        return shares_value(self.supply(), self.quote().withdrawal)

    def worth(self, who: str) -> int:
        """`who`'s shares at the withdrawal price."""
        return shares_value(self.balance_of(who), self.quote().withdrawal)

    def shares_for(self, usdc: int) -> int:
        """Shares worth `usdc` at the live share price, rounded up."""
        return usdc * 10**30 // self.share_price() + 1

    # ---- settings

    def mode(self) -> Mode:
        return Mode(self._get("mode"))

    def leader(self) -> str:
        return address_of(self._get("leader"))

    def leader_referrer(self) -> tuple[str, int]:
        """(leader referrer, until when the binding lasts)."""
        return address_of(self._get("leaderReferrer")), self._get("leaderReferrerUntil")

    def locked_until(self, who: str) -> int:
        return self._get("lockedUntil", who)

    def stopped(self) -> bool:
        return bool(self._get("emergency"))

    def draft(self) -> bool:
        """`draft()`: a public vault its leader has not started; it may list more markets and takes no deposit."""
        return bool(self._get("draft"))

    def price_band_bps(self) -> int:
        return self._get("priceBandBps")

    def max_order_notional_bps(self) -> int:
        return self._get("maxOrderNotionalBps")

    def min_leader_share_bps(self) -> int:
        return self._get("minLeaderShareBps")

    def performance_fee_bps(self, block: BlockTag = LATEST) -> int:
        return self._one("performanceFeeBps", block=block)

    def close_fee_bps(self, block: BlockTag = LATEST) -> int:
        """The platform's close fee (bps) a payment pays on the paid shares' part of the positions."""
        return self._one("closeFeeBps", block=block)

    def platform_entry_fee_ppm(self) -> int:
        return self._get("platformEntryFeePpm")

    def entry_price(self, who: str, block: BlockTag = LATEST) -> int:
        return self._one("entryPrice", who, block=block)

    def factory(self) -> Factory:
        return Factory(self.chain, address_of(self._get("factory")))

    def tunables(self) -> Tunables:
        return self.factory().tunables()

    def order_cap(self) -> int:
        return max(self.nav(), 0) * self.max_order_notional_bps() // BPS

    # ---- the queue

    def locked_shares(self, block: BlockTag = LATEST) -> int:
        """`lockedShares`: the shares waiting in the withdrawal queue (still in the supply and their owners' balances)."""
        return self._one("lockedShares", block=block)

    def locked_of(self, who: str, block: BlockTag = LATEST) -> int:
        return self._one("locked", who, block=block)

    def need(self, block: BlockTag = LATEST) -> int:
        """N = lockedShares × P_out: USDC the queue needs at the exit price now."""
        return shares_value(self.locked_shares(block), self.quote(block).withdrawal)

    def pay_head(self) -> int:
        return self._get("payHead")

    def last_round_block(self, block: BlockTag = LATEST) -> int:
        """`lastRoundBlock`: the block the last closing round went out in full."""
        return self._one("lastRoundBlock", block=block)

    def withdrawal(self, id_: int, block: BlockTag = LATEST) -> Withdrawal:
        return _withdrawal(id_, self._at("withdrawal", id_, block=block))

    def withdrawals(self) -> list[Withdrawal]:
        """Every withdrawal record, read in one block."""
        count = self._get("nextWithdrawalId")
        selector = cast("sig", self._sig("withdrawal", 1))[2:]
        rows = self.chain.read([(self.address, selector + word(i)) for i in range(count)]) if count else []
        return [_withdrawal(i, w) for i, w in enumerate(rows) if w]

    def queued(self) -> list[Withdrawal]:
        return [w for w in self.withdrawals() if not w.paid]

    # ---- the cash and HyperCore

    def cash(self, block: BlockTag = LATEST) -> int:
        """E − R: the vault's USDC on HyperEVM less what is held for owners the USDC contract refused and what the
        distribution set aside (`OpenVaultBase._cash`)."""
        reserved = self._one("totalUnclaimed", block=block) + self._one("distributionOwed", block=block)
        return max(self.chain.usdc(self.address, block) - reserved, 0)

    def core_free(self, block: BlockTag = LATEST) -> int:
        """Free USDC on HyperCore: spot USDC no resting order holds plus the withdrawable perp margin (`_coreFree`)."""
        return core_usdc(self.core.spot_balance(self.address, USDC_TOKEN, block).free) + self.core.withdrawable(self.address, block)

    def free_cash(self, block: BlockTag = LATEST) -> int:
        """`_freeCash`: the cash on HyperEVM and the free USDC on HyperCore."""
        return self.cash(block) + self.core_free(block)

    def shortfall(self, block: BlockTag = LATEST) -> int:
        """The queue's need beyond the free cash (0 when the free cash covers it)."""
        return max(self.need(block) - self.free_cash(block), 0)

    def lists(self, block: BlockTag = LATEST) -> VaultLists:
        w = self._at("lists", block=block)

        def array(i: int, width: int = 1) -> list[int]:
            at = w[i] // 32
            return w[at + 1 : at + 1 + w[at] * width]

        tracked = array(2, 5)
        spots = tuple(TrackedSpot(*tracked[k : k + 5]) for k in range(0, len(tracked), 5))
        return VaultLists(tuple(array(0)), tuple(array(1)), spots, tuple(array(3)))

    def tracked_markets(self, markets: Iterable[Market], block: BlockTag = LATEST) -> list[Market]:
        """The spot markets of `markets` whose token the NAV counts, in `_trackedSpots` order."""
        by_token = {m.token: m for m in markets if m.is_spot}
        out = []
        for t in self.lists(block).tracked:
            if t.token not in by_token:
                raise ChainError(f"the vault tracks token {t.token}, which none of the markets given is traded on")
            out.append(by_token[t.token])
        return out

    def _tokens_value(self, markets: Iterable[Market], block: BlockTag) -> int:
        return sum(self.token_value(m, block) for m in self.tracked_markets(markets, block))

    def core_value(self, markets: Iterable[Market], block: BlockTag = LATEST) -> int:
        """C, the HyperCore account at the mark (`CoreValuation.coreValue`): spot USDC, every perp dex's account value,
        the tracked tokens at their oracles."""
        spot = core_usdc(self.core.spot_balance(self.address, USDC_TOKEN, block).total)
        dexes = sum(self.core.margin_summary(dex, self.address, block).account_value for dex in self.lists(block).perp_dexes)
        return spot + dexes + self._tokens_value(markets, block)

    def locked(self, markets: Iterable[Market], block: BlockTag = LATEST) -> int:
        """C − free Core USDC: what closing every position and balance would free."""
        return self.core_value(markets, block) - self.core_free(block)

    def close_base(self, markets: Iterable[Market], block: BlockTag = LATEST) -> int:
        """What a payment's two fees are charged on (`_closeBase`): the perp notional of every dex the NAV counts plus
        the tracked tokens' whole balances at their oracles."""
        notional = sum(self.core.margin_summary(dex, self.address, block).notional for dex in self.lists(block).perp_dexes)
        return notional + self._tokens_value(markets, block)

    # ---- markets and positions

    def active_market(self, market: Market) -> ActiveMarket:
        w = self._at("activeMarkets", market.asset)
        return ActiveMarket(bool(w[1]), w[2], w[3])

    def active_perps(self, block: BlockTag = LATEST) -> list[int]:
        """`_active`: the perp assets a strict vault holds or held, in the order a closing round walks them."""
        w = self._at("activeMarkets", 0, block=block)
        at = w[0] // 32
        return w[at + 1 : at + 1 + w[at]]

    def walk_order(self, markets: Iterable[Market], block: BlockTag = LATEST) -> list[Market]:
        """The markets in the order a strict closing round walks them (`CoreOrders.closeRound`): the active perps, then
        the tracked tokens."""
        markets = list(markets)
        by_asset = {m.asset: m for m in markets if not m.is_spot}
        by_token = {m.token: m for m in markets if m.is_spot}
        perps = [by_asset[a] for a in self.active_perps(block) if a in by_asset]
        return perps + [by_token[t.token] for t in self.lists(block).tracked if t.token in by_token]

    def position(self, market: Market, block: BlockTag = LATEST) -> Position:
        """What the vault holds on `market`: a perp's lots, or a spot token's whole lots and balance."""
        if market.is_spot:
            b = self.core.spot_balance(self.address, market.token, block)
            return Position(market, b.total // market.lot_wei, b.total, b.hold)
        return Position(market, self.core.position(self.address, market.perp_index, block).szi)

    def positions(self, markets: Iterable[Market]) -> list[Position]:
        return [p for p in (self.position(m) for m in markets) if p.is_open]

    def leverage(self, market: Market) -> int:
        return self.core.position(self.address, market.perp_index).leverage

    def spot_usdc(self) -> int:
        return core_usdc(self.core.spot_balance(self.address, USDC_TOKEN).total)

    def spot_usdc_on_hold(self) -> int:
        """Spot USDC locked by resting buys."""
        return core_usdc(self.core.spot_balance(self.address, USDC_TOKEN).hold)

    def withdrawable(self) -> int:
        return self.core.withdrawable(self.address)

    def dex_value(self, dex: int) -> int:
        return self.core.margin_summary(dex, self.address).account_value

    def holding(self, market: Market, block: BlockTag = LATEST) -> SpotHolding:
        """A spot token's balance at its oracle (`CoreValuation.spotValue`)."""
        oracle = self.pricer.prices(market, block).oracle
        p = self.position(market, block)
        return SpotHolding(
            market.name, p.lots, wei_value(p.wei, oracle, market.wei_decimals), lots_value(p.lots, oracle, market.sz_decimals)
        )

    def token_value(self, market: Market, block: BlockTag = LATEST) -> int:
        return self.holding(market, block).value

    def unsellable(self, markets: Iterable[Market]) -> int:
        """What no sale can take of the tokens the NAV counts."""
        return sum(self.holding(m).unsellable for m in self.tracked_markets(markets))

    def resting(self) -> dict[str, int]:
        """The vault's resting orders on HyperCore (the info API): order id by coin."""
        return {o.coin: o.oid for o in self.info.open_orders(self.address)}

    # ---- leader shares

    def floor_deposit(self, leader: str) -> tuple[int, int]:
        """The largest deposit that keeps `leader` at or above the minimum leader share, and the shares it buys when no
        fee comes off (shares = deposit × supply / NAV)."""
        s, held, n = self.supply(), self.balance_of(leader), self.nav()
        most = held * BPS // self.min_leader_share_bps() - s
        d = most * n // s
        while d * s // n > most:
            d -= 1
        return d, d * s // n

    def leader_free_shares(self, leader: str) -> int:
        """The leader's shares above the minimum leader share of the supply."""
        return self.balance_of(leader) - -(-self.supply() * self.min_leader_share_bps() // BPS)

    def leader_share_bps(self, leader: str) -> float:
        return self.balance_of(leader) * BPS / self.supply()

    def capped_fee_for(self, leader: str) -> int:
        """The most one market order can charge `leader`: the order cap × the fee rate × the leader's share."""
        rate = self.tunables().platform_trade_fee_bps
        return self.order_cap() * rate * self.balance_of(leader) // (BPS * self.supply())

    # ---- waits

    def wait_until_gone(self, market: Market, seconds: int = 24) -> bool:
        """Waits until no order of the vault rests on `market`."""
        for _ in range(seconds // 2):
            if market.coin not in self.resting():
                return True
            time.sleep(2)
        return market.coin not in self.resting()

    def wait_for_cancel_floors(self, cloid: int) -> None:
        """Waits until the order with `cloid` is 30 blocks and 30 s old: only then does `cancelOrder` release it."""
        placed_block, placed_at = self._words("cloidPlaced", cloid)[:2]
        self.chain.wait_blocks(31, placed_block)
        self.chain.wait_for_time(placed_at + 31)

    def wait_for_unlock(self, who: str) -> None:
        self.chain.wait_for_time(self.locked_until(who))

    # ---- events of a receipt

    def _events(self, receipt: Receipt, event: str) -> list[dict[str, int]]:
        return self.chain.abi.events(receipt.logs, self.NAME, event, self.address)

    def payments_of(self, receipt: Receipt) -> list[Payment]:
        """The `WithdrawalPaid` of a receipt, in the order they went out."""
        return [
            Payment(
                e["id"],
                address_of(e["user"]),
                e["shares"],
                e["assets"],
                e["fee"],
                e["roundFee"],
                bool(e["done"]),
                receipt.block,
                receipt.tx,
                log.index,
            )
            for log, e in self.chain.abi.logs_of(receipt.logs, self.NAME, "WithdrawalPaid", self.address)
        ]

    def rounds_of(self, receipt: Receipt) -> list[Round]:
        return [
            Round(address_of(e["caller"]), e["fraction"], e["closedNotional"], bool(e["done"]), receipt.block, receipt.tx)
            for e in self._events(receipt, "ClosingRound")
        ]

    def request_of(self, receipt: Receipt, min_assets: int = 0) -> Request:
        """The `Withdrawn` of a receipt with the round and the payments of the same call."""
        w = self._events(receipt, "Withdrawn")[0]
        payments = tuple(p for p in self.payments_of(receipt) if p.id == w["id"])
        return Request(
            w["id"], address_of(w["user"]), w["shares"], w["price"], min_assets, receipt, tuple(self.rounds_of(receipt)), payments
        )

    def new_requests(self, receipt: Receipt) -> list[tuple[int, int]]:
        """(id, shares) of every `Withdrawn` in a receipt."""
        return [(e["id"], e["shares"]) for e in self._events(receipt, "Withdrawn")]

    def trade_fee(self, receipt: Receipt) -> TradeFee | None:
        """The trading fee an order's receipt shows, or None when none was charged."""
        fee = self._events(receipt, "PlatformTradeFeePaid")
        if not fee:
            return None
        ref = self._events(receipt, "ReferralSharesPaid")
        return TradeFee(fee[0]["fee"], fee[0]["shares"], ref[0]["shares"] if ref else 0)

    def perf_shares_moved(self, receipt: Receipt) -> int:
        """The performance-fee shares a call moved out of withdrawers' balances (not burned): `PerformanceFeeTaken`'s
        leader and platform parts and the referrers' `ReferralSharesPaid` on them."""
        taken = self._events(receipt, "PerformanceFeeTaken")
        payers = {e["user"] for e in taken}
        referrals = sum(e["shares"] for e in self._events(receipt, "ReferralSharesPaid") if e["user"] in payers)
        return sum(e["leaderShares"] + e["platformShares"] for e in taken) + referrals

    # ---- writes

    def refusal(self, by: Account, name: str, *args: object, value: int = 0) -> str:
        """What a call by `by` would revert with, without sending it ("" if it would pass)."""
        return self.chain.refusal(by.address, self.address, self._sig(name, len(args)), *args, value=value)

    def activate(self, by: Account) -> Receipt:
        return self._send(by, "activate")

    def list_markets(self, by: Account, markets: Sequence[Market]) -> Receipt:
        """`listMarkets(markets)`: the leader appends markets to a draft's list."""
        return self._send(by, "listMarkets", json.dumps([m.asset for m in markets]))

    def list_markets_refusal(self, by: Account, markets: Sequence[Market]) -> str:
        return self.refusal(by, "listMarkets", json.dumps([m.asset for m in markets]))

    def start(self, by: Account) -> Receipt:
        """`start()`: the leader fixes the list and activates the draft."""
        return self._send(by, "start")

    def prune(self, by: Account, market: Market) -> Receipt:
        return self._send(by, "prune", market.asset)

    def prune_refusal(self, by: Account, market: Market) -> str:
        return self.refusal(by, "prune", market.asset)

    def deposit(self, by: Account, amount: int, code: str | None = None) -> Receipt:
        """Approves and deposits `amount` USDC; with a referral code key the depositor binds to it. The share price is
        guarded at 1% above the live one."""
        self.chain.approve_usdc(by, self.address, amount)
        most = self.share_price() * 101 // 100
        return self._send(by, "deposit", amount, most, code) if code else self._send(by, "deposit", amount, most)

    def deposit_refusal(self, by: Account, amount: int) -> str:
        return self.refusal(by, "deposit", amount, self.share_price() * 101 // 100)

    def withdraw(self, by: Account, shares: int) -> Request:
        """`withdraw(shares, minAssets, [])`: locks `shares` in the queue (a public vault's rounds walk its own active
        set, so the market list is empty)."""
        least = self.least_for(shares)
        receipt = self._send(by, "withdraw", shares, least, self.market_list())
        return self.request_of(receipt, least)

    def withdraw_refusal(self, by: Account, shares: int) -> str:
        return self.refusal(by, "withdraw", shares, 0, self.market_list())

    def market_list(self) -> str:
        """The `markets` argument of `withdraw` and `processWithdrawal`: empty for a public vault; the harness runs
        public vaults only."""
        if self.mode() is not Mode.PUBLIC:
            raise ChainError(f"{self.address} is not a public vault: the harness lists no markets for an Agent-mode round")
        return json.dumps([])

    def least_for(self, shares: int) -> int:
        """A `minAssets` only a moved price trips: the shares at the withdrawal price, less 1% and less the close fee and a
        round fee at three times the NAV in positions (the exposure cap of the run's vaults)."""
        gross = shares_value(shares, self.quote().withdrawal)
        fees = 3 * (self.close_fee_bps() + self.tunables().taker_fee_bps)
        return max(0, gross * 99 // 100 - gross * fees // BPS)

    def process_withdrawal(self, by: Account, id_: int) -> Receipt:
        """`processWithdrawal(id, [])` (review 14): pays the queue as far as HyperEVM holds the USDC and sends a closing round when
        one is due."""
        return self._send(by, "processWithdrawal", id_, self.market_list())

    def settle(self, by: Account, ids: Iterable[int], calls: int = 30) -> tuple[int, list[Round], dict[int, list[Payment]]]:
        """`processWithdrawal` until every withdrawal of `ids` is paid whole. While a round's closes are landing the next
        call waits until they freed what the queue is short of, or until the credit window has passed. Returns (calls
        made, the rounds seen, the payments seen by id)."""
        made, rounds, seen = 0, list[Round](), dict[int, list[Payment]]()
        wanted = set(ids)
        credit = self.tunables().core_credit_blocks
        for _ in range(calls):
            records = self.withdrawals()
            if all(records[i].paid for i in wanted):
                return made, rounds, seen
            last = self.last_round_block()
            if last and self.chain.block_number() <= last + credit and self.shortfall():
                while self.chain.block_number() <= last + credit and self.shortfall():
                    time.sleep(2)
            else:
                time.sleep(2)  # the USDC asked from HyperCore lands a block later
            receipt = self.process_withdrawal(by, max(i for i in wanted if not records[i].paid))
            made += 1
            rounds.extend(self.rounds_of(receipt))
            for p in self.payments_of(receipt):
                seen.setdefault(p.id, []).append(p)
        if not all(w.paid for w in self.withdrawals() if w.id in wanted):
            raise ChainError(
                f"withdrawals {sorted(wanted)} are not all paid after {made} processWithdrawal calls: {len(rounds)} rounds, "
                f"need {self.need() / 10**6:.6f}, free cash {self.free_cash() / 10**6:.6f}"
            )
        return made, rounds, seen

    def _order_args(self, order: Order) -> tuple[object, ...]:
        return (
            order.market.asset,
            str(order.side.sign > 0).lower(),
            order.price,
            order.size_e8,
            str(order.reduce_only).lower(),
            int(order.tif),
            order.cloid,
        )

    def place_order(self, by: Account, order: Order) -> Receipt:
        return self._send(by, "placeOrder", *self._order_args(order))

    def order_refusal(self, by: Account, order: Order) -> str:
        return self.refusal(by, "placeOrder", *self._order_args(order))

    def cancel(self, by: Account, market: Market, cloid: int) -> Receipt:
        return self._send(by, "cancelOrder", market.asset, cloid)

    def move_usdc(self, by: Account, usdc: int, to_perp: bool) -> Receipt:
        """USDC between the spot and the perp account."""
        return self._send(by, "moveUsdc", usdc, str(to_perp).lower())

    def withdraw_from_core(self, by: Account, usdc: int) -> Receipt:
        """The leader brings `usdc` of free perp margin to HyperEVM, where it pays the queue; it lands a block later."""
        return self._send(by, "withdrawFromCore", usdc)

    def move_to_dex(self, by: Account, dex: int, usdc: int, to_dex: bool = True) -> Receipt:
        return self._send(by, "moveDexUsdc", dex, usdc, str(to_dex).lower())

    def emergency_reasons(self, receipt: Receipt) -> list[int]:
        """The `EmergencyTriggered` reasons of a receipt (1 the leader, 2 the drawdown, 3 the overdue queue)."""
        return [e["reason"] for e in self._events(receipt, "EmergencyTriggered")]

    def stop(self, by: Account, cancel: Mapping[Market, int]) -> Receipt:
        """`triggerEmergency` by the leader, cancelling the resting orders given (market: HyperCore order id)."""
        return self._send(by, "triggerEmergency", 0, "[]", json.dumps([m.asset for m in cancel]), json.dumps(list(cancel.values())))

    def emergency_close(self, by: Account) -> Receipt:
        return self._send(by, "emergencyClose", "[]")

    def distribute_all(self, by: Account, watch: str, calls: int = 10) -> dict[str, Distribution]:
        """`distribute` until a call after the first payment pays nothing more. Returns, per holder address, USDC per share
        over its payouts and the performance fee paid on them (`DistributionFeePaid`)."""
        paid, out = False, dict[str, Distribution]()
        for _ in range(calls):
            before = self.chain.usdc(watch)
            receipt = self._send(by, "distribute", 25)
            for e in self._events(receipt, "Distributed"):
                holder, d = address_of(e["holder"]), out.get(address_of(e["holder"]), Distribution(0, 0))
                out[holder] = Distribution(
                    d.per_share + e["assets"] * SHARE // e["shares"], e["shares"], d.fee_to_leader, d.fee_to_platform
                )
            for e in self._events(receipt, "DistributionFeePaid"):
                holder, d = address_of(e["holder"]), out.get(address_of(e["holder"]), Distribution(0, 0))
                out[holder] = Distribution(
                    d.per_share, d.shares, d.fee_to_leader + e["leaderAssets"], d.fee_to_platform + e["platformAssets"]
                )
            time.sleep(3)
            moved = self.chain.usdc(watch) != before
            if paid and not moved:
                break
            paid = paid or moved
        return out


def _withdrawal(id_: int, w: Sequence[int]) -> Withdrawal:
    return Withdrawal(id_, address_of(w[0]), w[1], w[2], w[3], w[4], w[5])
