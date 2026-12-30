"""A public (strict) OpenVault: its reads, and its writes signed by an `Account`."""

from __future__ import annotations

import json
import time
from typing import Iterable

from . import abi
from .chain import USDC, Account, Chain, Receipt, cast, events, signed, word
from .core import Core
from .markets import Pricer
from .types import Market, MarketKind, Order, Position, Quote, TradeFee, Withdrawal
from .units import BPS, SHARE, usd

C = "OpenVault"


class Vault:
    """One vault by address. Reads name the contract's views; writes take the signing account first."""

    def __init__(self, chain: Chain, core: Core, address: str) -> None:
        self.chain, self.core, self.address = chain, core, address
        self.pricer = Pricer(core)

    def __repr__(self) -> str:
        return f"Vault({self.address})"

    # ---- reads

    def _get(self, name: str, *args: object, block: str = "latest") -> int:
        return self.chain.get(self.address, abi.signature(C, name, len(args)), *args, block=block)

    def _call(self, name: str, *args: object, block: str = "latest") -> list[int]:
        return self.chain.call(self.address, abi.signature(C, name, len(args)), *args, block=block)

    def nav(self, block: str = "latest") -> int:
        """`netAssets()`: USDC (6 decimals) the vault is worth, signed."""
        return signed(self._get("netAssets", block=block))

    def share_price(self) -> int:
        """`sharePrice()`: USDC per share, 18 decimals."""
        return self._get("sharePrice")

    def quote(self, block: str = "latest") -> Quote:
        """`quotePrices()`: the deposit and withdrawal prices."""
        w = self._call("quotePrices", block=block)
        return Quote(w[0], w[1])

    def supply(self, block: str = "latest") -> int:
        return self._get("totalSupply", block=block)

    def balance_of(self, who: str, block: str = "latest") -> int:
        return self._get("balanceOf", who, block=block)

    def holders(self, who: dict[str, str], block: str = "latest") -> dict[str, int]:
        """The shares of several addresses (by label) read in one block."""
        got = self.chain.read([(self.address, "70a08231" + word(a)) for a in who.values()], block)
        return {name: (x or [0])[0] for name, x in zip(who, got)}

    def leader(self) -> str:
        return f"0x{self._get('leader'):040x}"

    def leader_referrer(self) -> tuple[str, int]:
        """(leader referrer, until when the binding lasts)."""
        return f"0x{self._get('leaderReferrer'):040x}", self._get("leaderReferrerUntil")

    def locked_until(self, who: str) -> int:
        return self._get("lockedUntil", who)

    def stopped(self) -> bool:
        return bool(self._get("emergency"))

    def total_held(self) -> int:
        return self._get("totalHeld")

    def price_band_bps(self) -> int:
        return self._get("priceBandBps")

    def max_order_notional_bps(self) -> int:
        return self._get("maxOrderNotionalBps")

    def min_leader_share_bps(self) -> int:
        return self._get("minLeaderShareBps")

    def performance_fee_bps(self) -> int:
        return self._get("performanceFeeBps")

    def platform_entry_fee_ppm(self) -> int:
        return self._get("platformEntryFeePpm")

    def lockup_seconds(self) -> int:
        return self._get("lockupSeconds")

    def withdrawal(self, id_: int) -> Withdrawal:
        w = self._call("withdrawal", id_)
        return Withdrawal(id_, f"0x{w[0]:040x}", bool(w[2]), bool(w[3]), w[4], w[5], w[6], w[7], w[11])

    def withdrawals(self) -> list[Withdrawal]:
        """Every withdrawal record, read in one block."""
        count = self._get("nextWithdrawalId")
        sig = cast("sig", abi.signature(C, "withdrawal", 1))[2:]
        rows = self.chain.read([(self.address, sig + word(i)) for i in range(count)]) if count else []
        return [Withdrawal(i, f"0x{w[0]:040x}", bool(w[2]), bool(w[3]), w[4], w[5], w[6], w[7], w[11]) for i, w in enumerate(rows) if w]

    def owed(self) -> list[Withdrawal]:
        """The withdrawal records not paid yet."""
        return [w for w in self.withdrawals() if not w.paid]

    def active_market(self, market: Market) -> tuple[bool, int, int]:
        """`activeMarkets(asset)`'s state: (active, resting orders counted, block of the last order)."""
        w = self._call("activeMarkets", market.asset)
        return bool(w[1]), w[2], w[3]

    def cloid_placed(self, cloid: int) -> tuple[int, int]:
        """(block, timestamp) the order with this client id was placed in."""
        w = self._call("cloidPlaced", cloid)
        return w[0], w[1]

    def position(self, market: Market) -> Position:
        """What the vault holds on `market`: a perp's lots, or a spot token's balance."""
        if market.kind is MarketKind.SPOT:
            total, hold = self.core.spot_balance(self.address, market.token)
            return Position(market, total // market.lot_wei, total, hold)
        return Position(market, self.core.position(self.address, market.perp_index))

    def positions(self, markets: Iterable[Market]) -> list[Position]:
        return [p for p in (self.position(m) for m in markets) if p.is_open]

    def spot_usdc(self) -> int:
        return self.core.spot_usdc(self.address)

    def dex_value(self, dex: int) -> int:
        """Account value of a perp dex (6 decimals)."""
        return self.core.margin_summary(dex, self.address)[0]

    def token_value(self, market: Market, oracle_e8: int | None = None) -> tuple[int, int]:
        """(value of the whole balance, value of its whole lots) of a spot token at its oracle, 6 decimals."""
        oracle_e8 = oracle_e8 if oracle_e8 is not None else self.pricer.prices(market)[0]
        p = self.position(market)
        return p.wei * oracle_e8 // 10 ** (market.wei_decimals + 2), p.lots * oracle_e8 // 10 ** (market.sz_decimals + 2)

    def dust(self, market: Market) -> int:
        """USD (6 decimals) of a token balance no sale can take: all of it when its whole lots are under 10 USD, else the
        sub-lot rest (CoreValuation.unsellable)."""
        value, lots = self.token_value(market)
        return value - lots if lots >= usd(10) else value

    def unsellable(self, markets: Iterable[Market]) -> int:
        """`dust` summed over the spot pairs of `markets`."""
        return sum(self.dust(m) for m in markets if m.kind is MarketKind.SPOT)

    def priced_assets(self) -> int:
        """What the withdrawal price values the whole vault at (USDC, 6 decimals)."""
        return self.quote().withdrawal * self.supply() // 10**30

    def floor_deposit(self, leader: str) -> tuple[int, int]:
        """The largest deposit (USDC) that keeps `leader` at or above the vault's minimum leader share, and the shares
        it buys when no fee comes off (shares = deposit × supply / NAV)."""
        s, l, n = self.supply(), self.balance_of(leader), self.nav() + self.total_held()
        most = l * BPS // self.min_leader_share_bps() - s
        d = most * n // s
        while d * s // n > most:
            d -= 1
        return d, d * s // n

    def leader_free_shares(self, leader: str) -> int:
        """The leader's shares above the vault's minimum leader share of the supply."""
        return self.balance_of(leader) - -(-self.supply() * self.min_leader_share_bps() // BPS)

    def leader_share_bps(self, leader: str) -> float:
        return self.balance_of(leader) * BPS / self.supply()

    def capped_fee_for(self, leader: str) -> int:
        """The most one market order can charge `leader`: the order cap × the fee rate × the leader's share."""
        rate = self.chain.call(self.factory(), abi.signature("VaultFactory", "tunables"))[6]
        cap = max(self.nav(), 0) * self.max_order_notional_bps() // BPS
        return cap * rate * self.balance_of(leader) // (BPS * self.supply())

    def factory(self) -> str:
        return f"0x{self._get('factory'):040x}"

    def resting(self) -> dict[str, int]:
        """The vault's resting orders on HyperCore by coin."""
        return self.core.open_orders(self.address)

    def spot_usdc_on_hold(self) -> int:
        """Spot USDC (6 decimals) locked by resting buys."""
        return self.core.spot_balance(self.address, 0)[1] // 100

    def wait_until_gone(self, market: Market, seconds: int = 24) -> bool:
        """Waits until no order of the vault rests on `market`."""
        for _ in range(seconds // 2):
            if market.coin not in self.resting():
                return True
            time.sleep(2)
        return market.coin not in self.resting()

    def wait_for_cancel_floors(self, cloid: int) -> None:
        """Waits until the order with `cloid` is 30 blocks and 30 s old: only then does `cancelOrder` release it."""
        placed_block, placed_at = self.cloid_placed(cloid)
        self.chain.wait_blocks(31, placed_block)
        while self.chain.time() < placed_at + 31:
            time.sleep(2)

    def wait_for_unlock(self, who: str) -> None:
        """Waits until `who`'s shares are past their lock-up."""
        while self.chain.time() < self.locked_until(who):
            time.sleep(3)

    def shares_for(self, usd: int) -> int:
        """Shares worth `usd` (6 decimals) at the live share price, rounded up."""
        return usd * 10**30 // self.share_price() + 1

    def refusal(self, by: Account, name: str, *args: object, value: int = 0) -> str:
        """What a call by `by` would revert with, without sending it ("" if it would pass)."""
        return self.chain.refusal(by.address, self.address, abi.signature(C, name, len(args)), *args, value=value)

    # ---- writes

    def _send(self, by: Account, name: str, *args: object, value: int = 0) -> Receipt:
        return self.chain.send(by, self.address, abi.signature(C, name, len(args)), *args, value=value)

    def activate(self, by: Account) -> Receipt:
        return self._send(by, "activate")

    def deposit(self, by: Account, amount: int, code: str | None = None, max_price: int | None = None) -> Receipt:
        """Approves and deposits `amount` USDC (6 decimals); with a referral code key the depositor binds to it.
        `max_price` guards the share price (default 1% above the live one)."""
        self.chain.send(by, USDC, "approve(address,uint256)", self.address, amount)
        most = max_price if max_price is not None else self.share_price() * 101 // 100
        if code:
            return self._send(by, "deposit", amount, most, code)
        return self._send(by, "deposit", amount, most)

    def withdraw(self, by: Account, shares: int, min_assets: int | None = None) -> int:
        """Burns `shares`; returns the withdrawal id. `min_assets` defaults to the shares at the withdrawal price less
        10%, room for the closing cost held back."""
        least = min_assets if min_assets is not None else shares * self.quote().withdrawal // 10**30 * 90 // 100
        receipt = self._send(by, "withdraw", shares, least, "[]")
        return int(events(receipt, C, "Withdrawn", self.address)[0]["id"])

    def process_withdrawal(self, by: Account, id_: int) -> Receipt:
        return self._send(by, "processWithdrawal", id_, "[]")

    def settle_withdrawals(self, by: Account, rounds: int = 30) -> tuple[int, int | None]:
        """Calls `processWithdrawal` on every unpaid record until all are paid. Returns (calls, measured closing
        cost summed over the `CloseCostSettled` events, or None)."""
        calls, cost = 0, None
        for _ in range(rounds):
            left = self.owed()
            if not left:
                break
            time.sleep(2)
            for w in left:
                for e in events(self.process_withdrawal(by, w.id), C, "CloseCostSettled", self.address):
                    cost = (cost or 0) + int(e["cost"])
                calls += 1
        return calls, cost

    def place_order(self, by: Account, order: Order) -> Receipt:
        return self._send(by, "placeOrder", order.market.asset, str(order.side.is_buy).lower(), order.price, order.size_e8,
                          str(order.reduce_only).lower(), int(order.tif), order.cloid)

    def trade_fee(self, receipt: Receipt) -> TradeFee | None:
        """The trading fee an order's receipt shows, or None when none was charged."""
        fee = events(receipt, C, "PlatformTradeFeePaid", self.address)
        if not fee:
            return None
        ref = events(receipt, C, "ReferralSharesPaid", self.address)
        return TradeFee(int(fee[0]["fee"]), int(fee[0]["shares"]), int(ref[0]["shares"]) if ref else 0)

    def cancel(self, by: Account, market: Market, cloid: int) -> Receipt:
        return self._send(by, "cancelOrder", market.asset, cloid)

    def move_usdc(self, by: Account, usd: int, to_perp: bool) -> Receipt:
        """USDC between the spot and the perp account."""
        return self._send(by, "moveUsdc", usd, str(to_perp).lower())

    def move_to_dex(self, by: Account, dex: int, usd: int, to_dex: bool = True) -> Receipt:
        """USDC between the main perp account and a HIP-3 dex."""
        return self._send(by, "moveDexUsdc", dex, usd, str(to_dex).lower())

    def stop(self, by: Account, cancel: dict[Market, int] | None = None) -> Receipt:
        """`triggerEmergency` by the leader, cancelling the resting orders given (market: HyperCore order id)."""
        cancel = cancel or {}
        return self._send(by, "triggerEmergency", 0, "[]", json.dumps([m.asset for m in cancel]), json.dumps(list(cancel.values())))

    def emergency_close(self, by: Account) -> Receipt:
        return self._send(by, "emergencyClose", "[]")

    def distribute(self, by: Account, max_holders: int = 25) -> list[dict]:
        """One `distribute` call; the `Distributed` events (holder, shares, assets)."""
        return events(self._send(by, "distribute", max_holders), C, "Distributed", self.address)

    def distribute_all(self, by: Account, watch: str, calls: int = 10) -> dict[str, tuple[int, int]]:
        """`distribute` until a call after the first payment pays nothing more. Returns, per holder, (USDC per share
        over all its payouts, 1e18 scaled; its shares)."""
        paid, out = False, dict[str, tuple[int, int]]()
        for _ in range(calls):
            before = self.chain.usdc(watch)
            for e in self.distribute(by):
                holder = str(e["holder"])
                per_share, _ = out.get(holder, (0, 0))
                out[holder] = (per_share + int(e["assets"]) * SHARE // int(e["shares"]), int(e["shares"]))
            time.sleep(3)
            moved = self.chain.usdc(watch) != before
            if paid and not moved:
                break
            paid = paid or moved
        return out

