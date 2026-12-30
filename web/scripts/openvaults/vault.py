"""A public (strict) OpenVault: its reads, and its writes signed by an `Account`."""

from __future__ import annotations

import json
import time
from typing import Iterable, Sequence

from . import abi
from .chain import USDC, Account, Chain, ChainError, Receipt, cast, events, signed, word
from .core import Core
from .markets import Pricer
from .types import (MAX_WITHDRAW_MARKETS, Market, MarketKind, Mode, Order, Position, Quote, Request, Resolution, Resolved, TradeFee,
                    Tunables, Withdrawal)
from .units import BPS, SHARE, usd

C = "OpenVault"
WITHDRAWAL_WORDS = 14  # the fields of the `Withdrawal` struct, in order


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

    def mode(self) -> Mode:
        return Mode(self._get("mode"))

    def leader(self) -> str:
        return f"0x{self._get('leader'):040x}"

    def leader_referrer(self) -> tuple[str, int]:
        """(leader referrer, until when the binding lasts)."""
        return f"0x{self._get('leaderReferrer'):040x}", self._get("leaderReferrerUntil")

    def locked_until(self, who: str) -> int:
        return self._get("lockedUntil", who)

    def stopped(self) -> bool:
        return bool(self._get("emergency"))

    def total_owed(self) -> int:
        """USDC owed to withdrawals not paid yet."""
        return self._get("totalOwed")

    def pending_burned(self) -> int:
        """Shares burned by withdrawals not resolved yet (counted on the supply's side of the leader-share checks)."""
        return self._get("pendingBurned")

    def open_round(self) -> tuple[int, int, int]:
        """`openRound()`: (withdrawal id + 1 of the strict closing round partly out, or 0; perps walked; tokens
        walked). Only a vault holding more than 8 assets ever has one."""
        w = self._call("openRound")
        return w[0], w[1], w[2]

    def listed_assets(self) -> list[int]:
        """A public vault's market list (`lists()`'s first array): the order asset ids it may trade."""
        w = self._call("lists")
        at = w[0] // 32
        return w[at + 1:at + 1 + w[at]]

    def idle(self) -> int:
        """USDC on HyperEVM nobody is owed (`idleAssets()`)."""
        return self._get("idleAssets")

    def price_band_bps(self) -> int:
        return self._get("priceBandBps")

    def max_order_notional_bps(self) -> int:
        return self._get("maxOrderNotionalBps")

    def min_leader_share_bps(self) -> int:
        return self._get("minLeaderShareBps")

    def performance_fee_bps(self) -> int:
        return self._get("performanceFeeBps")

    def close_fee_bps(self) -> int:
        """The vault's own part of the fixed closing charge."""
        return self._get("closeFeeBps")

    def platform_entry_fee_ppm(self) -> int:
        return self._get("platformEntryFeePpm")

    def lockup_seconds(self) -> int:
        return self._get("lockupSeconds")

    def factory(self) -> str:
        return f"0x{self._get('factory'):040x}"

    def tunables(self) -> Tunables:
        w = self.chain.call(self.factory(), abi.signature("VaultFactory", "tunables"))
        return Tunables(*w[:5])

    def credit_blocks(self) -> int:
        """`coreCreditBlocks`: how long a HyperCore action may take to show; a closing round resolves after it."""
        return self.tunables().core_credit_blocks

    def charge_bps(self, band_bps: int) -> int:
        """The rate of the fixed closing charge for a withdrawal at `band_bps`: the band, the platform's taker fee and
        the vault's close fee."""
        return band_bps + self.tunables().taker_fee_bps + self.close_fee_bps()

    @staticmethod
    def _withdrawal(id_: int, w: Sequence[int]) -> Withdrawal:
        return Withdrawal(id_, f"0x{w[0]:040x}", w[1], bool(w[2]), bool(w[3]), bool(w[4]), w[5], w[6], w[7], w[8], w[9], w[10], w[11], w[12], w[13])

    def withdrawal(self, id_: int) -> Withdrawal:
        return self._withdrawal(id_, self._call("withdrawal", id_))

    def withdrawals(self) -> list[Withdrawal]:
        """Every withdrawal record, read in one block."""
        count = self._get("nextWithdrawalId")
        sig = cast("sig", abi.signature(C, "withdrawal", 1))[2:]
        rows = self.chain.read([(self.address, sig + word(i)) for i in range(count)]) if count else []
        return [self._withdrawal(i, w) for i, w in enumerate(rows) if w]

    def owed(self) -> list[Withdrawal]:
        """The withdrawal records not paid yet."""
        return [w for w in self.withdrawals() if not w.paid]

    def unresolved(self) -> list[Withdrawal]:
        return [w for w in self.withdrawals() if not w.resolved]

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

    def perp_notional(self, markets: Iterable[Market]) -> int:
        """USDC (6 decimals) of the perp positions on `markets` at the worse of mark and oracle for a close."""
        total = 0
        for m in markets:
            if m.kind is MarketKind.SPOT:
                continue
            p = self.position(m)
            if p.lots:
                oracle, mark = self.pricer.prices(m)
                ref = min(oracle, mark) if p.lots < 0 else max(oracle, mark)
                total += abs(p.lots) * ref // 10 ** (m.sz_decimals + 2)
        return total

    def floor_deposit(self, leader: str) -> tuple[int, int]:
        """The largest deposit (USDC) that keeps `leader` at or above the vault's minimum leader share, and the shares
        it buys when no fee comes off (shares = deposit × supply / NAV). The shares of unresolved withdrawals count
        on the supply's side, as the contract counts them."""
        s, l, n = self.supply(), self.balance_of(leader), self.nav()
        most = l * BPS // self.min_leader_share_bps() - s - self.pending_burned()
        d = most * n // s
        while d * s // n > most:
            d -= 1
        return d, d * s // n

    def leader_free_shares(self, leader: str) -> int:
        """The leader's shares above the vault's minimum leader share of the supply."""
        return self.balance_of(leader) - -(-(self.supply() + self.pending_burned()) * self.min_leader_share_bps() // BPS)

    def leader_share_bps(self, leader: str) -> float:
        return self.balance_of(leader) * BPS / self.supply()

    def capped_fee_for(self, leader: str) -> int:
        """The most one market order can charge `leader`: the order cap × the fee rate × the leader's share."""
        rate = self.tunables().platform_trade_fee_bps
        cap = max(self.nav(), 0) * self.max_order_notional_bps() // BPS
        return cap * rate * self.balance_of(leader) // (BPS * self.supply())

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
        self._wait_for_time(placed_at + 31)

    def wait_for_unlock(self, who: str) -> None:
        """Waits until `who`'s shares are past their lock-up."""
        self._wait_for_time(self.locked_until(who))

    def _wait_for_time(self, at: int, patience: int = 120) -> None:
        """Waits until the chain's clock reaches `at`; gives up (ChainError) `patience` seconds after it should have."""
        deadline = time.time() + max(at - self.chain.time(), 0) + patience
        while self.chain.time() < at:
            if time.time() > deadline:
                raise ChainError(f"the chain's clock is at {self.chain.time()}, not {at}, after {patience} s of grace: is it mining?")
            time.sleep(2)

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

    @staticmethod
    def market_list(mode: Mode, markets: Sequence[Market] = ()) -> str:
        """The `markets` argument of `withdraw`: empty for a public vault (its closes walk its own active set); an
        Agent-mode vault's perps, strictly sorted and at most MAX_WITHDRAW_MARKETS (the contract refuses more,
        a spot pair or an unsorted list: `TooMany`, `MarketNotAllowed`, `MarketsNotSorted`)."""
        if mode is Mode.PUBLIC:
            return "[]"
        if any(m.kind is MarketKind.SPOT for m in markets):
            raise ValueError("an Agent-mode withdrawal lists perps only")
        assets = sorted({m.asset for m in markets})
        if len(assets) > MAX_WITHDRAW_MARKETS:
            raise ValueError(f"an Agent-mode withdrawal lists at most {MAX_WITHDRAW_MARKETS} markets, not {len(assets)}")
        return json.dumps(assets)

    def withdraw(self, by: Account, shares: int, band_bps: int, min_assets: int | None = None, markets: Sequence[Market] = ()) -> Request:
        """Burns `shares` with the closes banded at `band_bps`; returns what the request fixed. `min_assets` defaults
        to the shares at the withdrawal price less the widest charge (5.5% of the share of the positions) and 1%."""
        least = min_assets if min_assets is not None else self.least_for(shares)
        receipt = self._send(by, "withdraw", shares, least, band_bps, self.market_list(self.mode(), markets))
        return self.request_of(receipt)

    def least_for(self, shares: int) -> int:
        """A `minAssets` that only a moved price trips: the shares at the withdrawal price, less 1% and less the
        widest closing charge the request could fix (the widest band plus the fees on the whole NAV's share)."""
        gross = shares * self.quote().withdrawal // 10**30
        return max(0, gross * 99 // 100 - gross * self.charge_bps(500) // BPS)

    def request_of(self, receipt: Receipt) -> Request:
        """The `Withdrawn` of a receipt with the `PositionsReduced` of the same call, if any."""
        w = events(receipt, C, "Withdrawn", self.address)[0]
        sent = [e for e in events(receipt, C, "PositionsReduced", self.address) if int(e["id"]) == int(w["id"])]
        return Request(int(w["id"]), str(w["user"]), int(w["shares"]), int(w["assets"]), int(w["closeNotional"]), int(w["closeFee"]), int(w["price"]),
                       self.withdrawal(int(w["id"])).max_slippage_bps, receipt, sum(int(e["closedNotional"]) for e in sent), any(bool(e["done"]) for e in sent))

    def resolutions_of(self, receipt: Receipt) -> list[Resolution]:
        return [Resolution(int(e["id"]), str(e["owner"]), int(e["filledBps"]), int(e["assets"]), int(e["sharesReturned"]), Resolved(int(e["reason"])),
                           receipt.block, receipt.tx) for e in events(receipt, C, "WithdrawalResolved", self.address)]

    def process_withdrawal(self, by: Account, id_: int) -> Receipt:
        return self._send(by, "processWithdrawal", id_)

    def settle(self, by: Account, ids: Iterable[int], calls: int = 30) -> tuple[int, dict[int, Resolution]]:
        """`processWithdrawal` until every withdrawal of `ids` is paid: a round that waits for the one ahead is sent,
        one whose closes are out is resolved once `coreCreditBlocks` have passed, and the USDC HyperCore is asked for
        lands a block later. Returns (calls made, the resolutions seen by id)."""
        made, seen = 0, dict[int, Resolution]()
        wanted = set(ids)
        credit = self.credit_blocks()
        for _ in range(calls):
            records = self.withdrawals()
            if all(records[i].paid for i in wanted):
                break
            head = next((w for w in records if not w.resolved), None)
            if head and head.sent_block and self.chain.block_number() <= head.sent_block + credit:
                self.chain.wait_blocks(head.sent_block + credit + 1 - self.chain.block_number())
            else:
                time.sleep(2)  # the USDC asked from HyperCore lands a block later
            receipt = self.process_withdrawal(by, min(i for i in wanted if not records[i].paid))
            made += 1
            for r in self.resolutions_of(receipt):
                seen[r.id] = r
        return made, seen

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

    def distribute(self, by: Account, max_holders: int = 25) -> Receipt:
        """One `distribute` call."""
        return self._send(by, "distribute", max_holders)

    def distribute_all(self, by: Account, watch: str, calls: int = 10) -> tuple[dict[str, tuple[int, int]], dict[str, tuple[int, int]]]:
        """`distribute` until a call after the first payment pays nothing more. Returns, per holder, (USDC per share
        over all its payouts, 1e18 scaled; its shares), and per holder the performance fee paid in USDC on their
        payouts (to the leader, to the platform: `DistributionFeePaid`)."""
        paid, out, fees = False, dict[str, tuple[int, int]](), dict[str, tuple[int, int]]()
        for _ in range(calls):
            before = self.chain.usdc(watch)
            receipt = self.distribute(by)
            for e in events(receipt, C, "Distributed", self.address):
                holder = str(e["holder"])
                per_share, _ = out.get(holder, (0, 0))
                out[holder] = (per_share + int(e["assets"]) * SHARE // int(e["shares"]), int(e["shares"]))
            for e in events(receipt, C, "DistributionFeePaid", self.address):
                holder = str(e["holder"])
                to_leader, to_platform = fees.get(holder, (0, 0))
                fees[holder] = (to_leader + int(e["leaderAssets"]), to_platform + int(e["platformAssets"]))
            time.sleep(3)
            moved = self.chain.usdc(watch) != before
            if paid and not moved:
                break
            paid = paid or moved
        return out, fees
