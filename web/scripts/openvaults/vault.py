"""A public (strict) OpenVault: its reads, and its writes signed by an `Account`."""

from __future__ import annotations

import json
import time
from typing import Iterable, Sequence

from . import abi
from .chain import USDC, Account, Chain, ChainError, Receipt, cast, events, signed, word
from .core import Core
from .markets import Pricer
from .types import (FRACTION_ONE, MAX_WITHDRAW_MARKETS, ROUND_BUFFER_BPS, Market, MarketKind, Mode, Order, Payment, Position, Quote, Request,
                    Round, TradeFee, Tunables, Withdrawal)
from .units import BPS, SHARE, usd

C = "OpenVault"
WITHDRAWAL_WORDS = 6  # the fields of the `Withdrawal` struct, in order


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

    def share_price(self, block: str = "latest") -> int:
        """`sharePrice()`: USDC per share at the mark (`_livePrice`), 18 decimals."""
        return self._get("sharePrice", block=block)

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

    def locked_shares(self, block: str = "latest") -> int:
        """`lockedShares`: the shares waiting in the withdrawal queue (in the supply and in their owners' balances)."""
        return self._get("lockedShares", block=block)

    def locked_of(self, who: str, block: str = "latest") -> int:
        """`locked[who]`: the holder's shares waiting in the queue."""
        return self._get("locked", who, block=block)

    def queue_need(self, block: str = "latest") -> int:
        """`queueNeed`: the queue's need at the last pricing (the locked shares at that call's exit price), what a
        call that does not price sizes its round on."""
        return self._get("queueNeed", block=block)

    def need(self, block: str = "latest") -> int:
        """N = lockedShares × P_out: USDC the queue needs at the exit price now (`OpenVaultBase._need`)."""
        return self.locked_shares(block) * self.quote(block).withdrawal // 10**30

    def pay_head(self, block: str = "latest") -> int:
        """`payHead`: the first record not paid whole."""
        return self._get("payHead", block=block)

    def last_round_block(self, block: str = "latest") -> int:
        """`lastRoundBlock`: the block the last closing round went out in full; the next one waits `coreCreditBlocks`
        after it (the last one's orders are landing and the shortfall they leave is not known yet). A payment pays
        the round fee once it is at or past the record's `requestedBlock`."""
        return self._get("lastRoundBlock", block=block)

    def entry_price(self, who: str, block: str = "latest") -> int:
        """`entryPrice[who]`: the holder's average entry price (the performance fee is on gains above it)."""
        return self._get("entryPrice", who, block=block)

    def open_round(self) -> tuple[int, int, int]:
        """`openRound()`: (the fraction of every position the strict closing round partly out closes, FRACTION_ONE =
        all, 0 for none; active perps walked; tokens walked). Only a vault holding more than 8 assets ever has one."""
        w = self._call("openRound")
        return w[0], w[1], w[2]

    def _lists(self, block: str = "latest") -> tuple[list[int], list[int], list[tuple[int, int, int, int, int]], list[int]]:
        """`lists()`: (the public vault's market list, its perp dexes, the tracked spot tokens as (token, spot index,
        oracle perp + 1, size decimals, wei decimals), the HyperCore vaults)."""
        w = self._call("lists", block=block)

        def array(i: int, width: int = 1) -> list:
            at = w[i] // 32
            n = w[at]
            items = w[at + 1:at + 1 + n * width]
            return items if width == 1 else [tuple(items[k:k + width]) for k in range(0, len(items), width)]

        return array(0), array(1), array(2, 5), array(3)

    def listed_assets(self) -> list[int]:
        """A public vault's market list (`lists()`'s first array): the order asset ids it may trade."""
        return self._lists()[0]

    def perp_dexes(self, block: str = "latest") -> list[int]:
        """The perp dexes the NAV counts (the main one and the HIP-3 dexes added by trading)."""
        return self._lists(block)[1]

    def tracked_spots(self, block: str = "latest") -> list[tuple[int, int, int, int, int]]:
        """The spot tokens the NAV counts and the closing rounds sell: (token, spot index, oracle perp + 1, size
        decimals, wei decimals)."""
        return self._lists(block)[2]

    def idle(self) -> int:
        """USDC on HyperEVM nobody is owed (`idleAssets()`)."""
        return self._get("idleAssets")

    # ---- the queue's cash (what decides whether a closing round is due, and its size)

    def cash(self, block: str = "latest") -> int:
        """E − R: the vault's USDC on HyperEVM less what is held for owners the USDC contract refused and what the
        distribution set aside (`OpenVaultBase._cash`)."""
        balance = self.chain.get(USDC, "balanceOf(address)", self.address, block=block)
        reserved = self._get("totalUnclaimed", block=block) + self._get("distributionOwed", block=block)
        return max(balance - reserved, 0)

    def core_free(self, block: str = "latest") -> int:
        """Free USDC on HyperCore (6 decimals): spot USDC not held by resting orders plus the withdrawable perp
        margin (`_coreFree`): what a funds request can bring to HyperEVM."""
        total, hold = self.core.spot_balance(self.address, 0, block=block)
        return max(total - hold, 0) // 100 + self.core.withdrawable(self.address, block=block)

    def free_cash(self, block: str = "latest") -> int:
        """`_freeCash`: what can pay withdrawals now or within a block: the cash on HyperEVM and the free USDC on
        HyperCore (USDC on its way to HyperCore in this very block, counted by the contract, is left out: a call that
        reads this is never in the block of a deposit)."""
        return self.cash(block) + self.core_free(block)

    def core_value(self, markets: Iterable[Market], block: str = "latest") -> int:
        """C, the HyperCore account at the mark (`CoreValuation.coreValue`, 6 decimals): spot USDC, every perp dex's
        account value, the tracked tokens at their oracles (`markets` names the spot pairs they are traded on)."""
        total = self.core.spot_balance(self.address, 0, block=block)[0] // 100
        for dex in self.perp_dexes(block):
            total += self.core.margin_summary(dex, self.address, block=block)[0]
        by_token = {m.token: m for m in markets if m.kind is MarketKind.SPOT}
        for token, _spot_index, _oracle, _sz, _wei in self.tracked_spots(block):
            m = by_token.get(token)
            if m is None:
                raise ChainError(f"the vault tracks token {token}, which none of the markets given is traded on")
            total += self.token_value(m, block=block)[0]
        return total

    def shortfall(self, block: str = "latest") -> int:
        """What the queue is short: its need (the locked shares at the exit price) beyond the free cash (0 when the
        free cash covers it); a closing round is due when it is not 0 and the credit window since `lastRoundBlock`
        has passed."""
        return max(self.need(block) - self.free_cash(block), 0)

    def locked(self, markets: Iterable[Market], block: str = "latest") -> int:
        """C − free Core USDC: what closing every position and balance would free."""
        return self.core_value(markets, block) - self.core_free(block)

    def close_base(self, markets: Iterable[Market], block: str = "latest") -> int:
        """What the two fees of a payment are charged on (`OpenVaultBase._closeBase`, USDC 6 decimals): the perp
        notional of every dex the NAV counts (`ntlPos`) plus the tracked tokens' whole balances at their oracles."""
        total = sum(self.core.margin_summary(dex, self.address, block=block)[2] for dex in self.perp_dexes(block))
        by_token = {m.token: m for m in markets if m.kind is MarketKind.SPOT}
        for token, _spot_index, _oracle, _sz, _wei in self.tracked_spots(block):
            m = by_token.get(token)
            if m is None:
                raise ChainError(f"the vault tracks token {token}, which none of the markets given is traded on")
            total += self.token_value(m, block=block)[0]
        return total

    @staticmethod
    def buffered(shortfall: int) -> int:
        """The shortfall a round is sized on: ROUND_BUFFER_BPS over it (the fills' fee and the sizes' rounding)."""
        return shortfall * (BPS + ROUND_BUFFER_BPS) // BPS

    @staticmethod
    def round_fraction(shortfall: int, locked: int) -> int:
        """`VaultMath.roundFraction`: the fraction (FRACTION_ONE = all) of every position a closing round closes for a
        (buffered) `shortfall` over `locked`, what closing everything would free."""
        if locked <= 0:
            return 0
        return min(shortfall * FRACTION_ONE // locked, FRACTION_ONE)

    def expected_fraction(self, markets: Iterable[Market], block: str = "latest") -> tuple[int, int, int]:
        """(the fraction a closing round sent from the state at `block` would close, the buffered shortfall, what is
        locked), from the chain alone: `min(shortfall × 1.005 / (C − free Core USDC), 1)`."""
        short, lock = self.buffered(self.shortfall(block)), self.locked(markets, block)
        return self.round_fraction(short, lock), short, lock

    def price_band_bps(self) -> int:
        return self._get("priceBandBps")

    def max_order_notional_bps(self) -> int:
        return self._get("maxOrderNotionalBps")

    def min_leader_share_bps(self) -> int:
        return self._get("minLeaderShareBps")

    def performance_fee_bps(self, block: str = "latest") -> int:
        return self._get("performanceFeeBps", block=block)

    def close_fee_bps(self, block: str = "latest") -> int:
        """The platform's close fee (bps) a payment pays on the paid shares' part of the positions (`VaultMath.closeFee`),
        sent to the FeeRouter."""
        return self._get("closeFeeBps", block=block)

    def platform_entry_fee_ppm(self) -> int:
        return self._get("platformEntryFeePpm")

    def lockup_seconds(self) -> int:
        return self._get("lockupSeconds")

    def factory(self) -> str:
        return f"0x{self._get('factory'):040x}"

    def tunables(self) -> Tunables:
        w = self.chain.call(self.factory(), abi.signature("VaultFactory", "tunables"))
        return Tunables(*w[:6])

    def credit_blocks(self) -> int:
        """`coreCreditBlocks`: how long a HyperCore action may take to show; one closing round per window."""
        return self.tunables().core_credit_blocks

    def close_bps(self, market: Market) -> int:
        """The market's closing band (`VaultFactory.closeBps(asset)`): the price band of a closing round's reduce-only
        IOCs on it; the platform's default unless the owner set one for the market."""
        return self.chain.get(self.factory(), abi.signature("VaultFactory", "closeBps"), market.asset)

    @staticmethod
    def _withdrawal(id_: int, w: Sequence[int]) -> Withdrawal:
        return Withdrawal(id_, f"0x{w[0]:040x}", w[1], w[2], w[3], w[4], w[5])

    def withdrawal(self, id_: int, block: str = "latest") -> Withdrawal:
        return self._withdrawal(id_, self._call("withdrawal", id_, block=block))

    def withdrawals(self, block: str = "latest") -> list[Withdrawal]:
        """Every withdrawal record, read in one block."""
        count = self._get("nextWithdrawalId", block=block)
        sig = cast("sig", abi.signature(C, "withdrawal", 1))[2:]
        rows = self.chain.read([(self.address, sig + word(i)) for i in range(count)], block) if count else []
        return [self._withdrawal(i, w) for i, w in enumerate(rows) if w]

    def queued(self, block: str = "latest") -> list[Withdrawal]:
        """The withdrawal records with shares still in the queue, in payment order."""
        return [w for w in self.withdrawals(block) if not w.paid]

    def active_market(self, market: Market) -> tuple[bool, int, int]:
        """`activeMarkets(asset)`'s state: (active, resting orders counted, block of the last order)."""
        w = self._call("activeMarkets", market.asset)
        return bool(w[1]), w[2], w[3]

    def active_perps(self, block: str = "latest") -> list[int]:
        """`_active` (`activeMarkets()`'s first array): the perp assets a strict vault holds or held, in the order a
        closing round walks them (then the tracked tokens, `tracked_spots`)."""
        w = self._call("activeMarkets", 0, block=block)
        at = w[0] // 32
        return w[at + 1:at + 1 + w[at]]

    def walk_order(self, markets: Iterable[Market], block: str = "latest") -> list[Market]:
        """The markets of `markets` in the order a strict vault's closing round walks them (`CoreOrders.closeRound`):
        the active perps in `_active` order, then the tracked tokens in `_trackedSpots` order."""
        by_asset = {m.asset: m for m in markets if m.kind is not MarketKind.SPOT}
        by_token = {m.token: m for m in markets if m.kind is MarketKind.SPOT}
        perps = [by_asset[a] for a in self.active_perps(block) if a in by_asset]
        return perps + [by_token[t[0]] for t in self.tracked_spots(block) if t[0] in by_token]

    def cloid_placed(self, cloid: int) -> tuple[int, int]:
        """(block, timestamp) the order with this client id was placed in."""
        w = self._call("cloidPlaced", cloid)
        return w[0], w[1]

    def position(self, market: Market, block: str = "latest") -> Position:
        """What the vault holds on `market`: a perp's lots, or a spot token's balance."""
        if market.kind is MarketKind.SPOT:
            total, hold = self.core.spot_balance(self.address, market.token, block=block)
            return Position(market, total // market.lot_wei, total, hold)
        return Position(market, self.core.position(self.address, market.perp_index, block=block))

    def positions(self, markets: Iterable[Market]) -> list[Position]:
        return [p for p in (self.position(m) for m in markets) if p.is_open]

    def spot_usdc(self) -> int:
        return self.core.spot_usdc(self.address)

    def dex_value(self, dex: int) -> int:
        """Account value of a perp dex (6 decimals)."""
        return self.core.margin_summary(dex, self.address)[0]

    def token_value(self, market: Market, oracle_e8: int | None = None, block: str = "latest") -> tuple[int, int]:
        """(value of the whole balance, value of its whole lots) of a spot token at its oracle, 6 decimals
        (`CoreValuation.spotValue`)."""
        oracle_e8 = oracle_e8 if oracle_e8 is not None else self.pricer.prices(market, block)[0]
        p = self.position(market, block)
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
        it buys when no fee comes off (shares = deposit × supply / NAV)."""
        s, l, n = self.supply(), self.balance_of(leader), self.nav()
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

    def withdraw(self, by: Account, shares: int, min_assets: int | None = None, markets: Sequence[Market] = ()) -> Request:
        """`withdraw(shares, minAssets, markets)`: locks `shares` in the queue; returns the request with the closing
        round the call sent if the queue was short, and the payments the call made for it (whole, when the vault's
        USDC on HyperEVM covered it; a part otherwise). `min_assets` defaults to `least_for`; it applies only when the
        request is paid whole in this call."""
        least = min_assets if min_assets is not None else self.least_for(shares)
        receipt = self._send(by, "withdraw", shares, least, self.market_list(self.mode(), markets))
        return self.request_of(receipt, least)

    def least_for(self, shares: int) -> int:
        """A `minAssets` that only a moved price trips: the shares at the withdrawal price, less 1% and less the
        platform's close fee and a round fee at three times the NAV in positions (the exposure cap of the run's
        vaults), the most a payment in the request's own call can be short of its exit value."""
        gross = shares * self.quote().withdrawal // 10**30
        fees = 3 * (self.close_fee_bps() + self.tunables().taker_fee_bps)
        return max(0, gross * 99 // 100 - gross * fees // BPS)

    def request_of(self, receipt: Receipt, min_assets: int = 0) -> Request:
        """The `Withdrawn` of a receipt with the `ClosingRound` and the `WithdrawalPaid` of the same call, if any."""
        w = events(receipt, C, "Withdrawn", self.address)[0]
        payments = tuple(p for p in self.payments_of(receipt) if p.id == int(w["id"]))
        return Request(int(w["id"]), str(w["user"]), int(w["shares"]), int(w["price"]), min_assets, receipt, tuple(self.rounds_of(receipt)), payments)

    def rounds_of(self, receipt: Receipt) -> list[Round]:
        return [Round(str(e["caller"]), int(e["fraction"]), int(e["closedNotional"]), bool(e["done"]), receipt.block, receipt.tx)
                for e in events(receipt, C, "ClosingRound", self.address)]

    def payments_of(self, receipt: Receipt) -> list[Payment]:
        """The `WithdrawalPaid` of a receipt, in the order they went out."""
        topic = abi.topic(C, "WithdrawalPaid")
        out = []
        for log in receipt.logs:
            if log["topics"][0] == topic and log["address"].lower() == self.address.lower():
                e = abi.decode_event(C, "WithdrawalPaid", log)
                out.append(Payment(int(e["id"]), str(e["user"]), int(e["shares"]), int(e["assets"]), int(e["fee"]), int(e["roundFee"]), bool(e["done"]),
                                   receipt.block, receipt.tx, int(log["logIndex"], 16)))
        return out

    def payments_in(self, tx: str) -> list[Payment]:
        """The `WithdrawalPaid` of a mined transaction, by hash."""
        return self.payments_of(self.chain.receipt(tx))

    def close_list(self, markets: Sequence[Market] = ()) -> str:
        """The `markets` argument of `processWithdrawal`: the perps an Agent-mode round it sends reduces, as the site
        lists them (`useCloseList`): those of `markets` the vault holds a position on, the largest first, at most
        MAX_WITHDRAW_MARKETS, sorted as the contract wants (`_checkMarkets`). Empty for a public vault, whose rounds
        walk its own active set (the list is ignored)."""
        if self.mode() is Mode.PUBLIC:
            return "[]"
        held = [(abs(p.lots) * self.pricer.prices(p.market)[1], p.market) for p in self.positions(m for m in markets if m.kind is not MarketKind.SPOT)]
        return self.market_list(Mode.API, [m for _, m in sorted(held, key=lambda x: -x[0])[:MAX_WITHDRAW_MARKETS]])

    def process_withdrawal(self, by: Account, id_: int, markets: Sequence[Market] = ()) -> Receipt:
        """`processWithdrawal(id, markets)` (review 14): pays the queue as far as HyperEVM holds the USDC and sends a
        closing round when one is due, on `close_list(markets)` for an Agent-mode vault."""
        return self._send(by, "processWithdrawal", id_, self.close_list(markets))

    def settle(self, by: Account, ids: Iterable[int], markets: Sequence[Market] = (), calls: int = 30) -> tuple[int, list[Round], dict[int, list[Payment]]]:
        """`processWithdrawal` until every withdrawal of `ids` is paid whole: each call pays what the USDC on HyperEVM
        covers at its exit price, in request order (a record whole, or as many of its shares as the cash buys); sends
        a closing round when the queue is short and the credit window since the last one has passed (an Agent-mode
        round on the perps of `markets` the vault holds, `close_list`); and asks HyperCore for the free USDC the queue
        needs, which lands a block later. While a round's closes are landing the next call waits until they freed
        what the queue is short of, or until the window has passed (then the call sends the next round). Returns
        (calls made, the rounds seen, the payments seen by id, in order)."""
        made, rounds, seen = 0, list[Round](), dict[int, list[Payment]]()
        wanted = set(ids)
        credit = self.credit_blocks()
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
            receipt = self.process_withdrawal(by, max(i for i in wanted if not records[i].paid), markets)
            made += 1
            rounds.extend(self.rounds_of(receipt))
            for p in self.payments_of(receipt):
                seen.setdefault(p.id, []).append(p)
        if not all(w.paid for w in self.withdrawals() if w.id in wanted):
            raise ChainError(f"withdrawals {sorted(wanted)} are not all paid after {made} processWithdrawal calls: {len(rounds)} rounds, "
                             f"need {self.need() / 10**6:.6f}, free cash {self.free_cash() / 10**6:.6f}")
        return made, rounds, seen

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

    def withdraw_from_core(self, by: Account, usd: int) -> Receipt:
        """`withdrawFromCore(usd)`: the leader brings `usd` USDC (6 decimals) of free perp margin to HyperEVM, where it
        pays the queue; it lands a block later."""
        return self._send(by, "withdrawFromCore", usd)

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
