"""Someone acting on the platform: a leader, a depositor, a referrer. Every write goes through their account, every
action waits for what it should produce (a fill, a payout) and returns it."""

from __future__ import annotations

import time
from dataclasses import dataclass, field, replace
from typing import Callable, Sequence, TypeVar

from .chain import Account, Chain, ChainError, Receipt
from .core import Core
from .deployments import Deployments
from .factory import Factory
from .markets import Pricer
from .profiles import ProfileRegistry
from .referrals import ReferralRouter
from .types import Balances, Fill, Market, MarketKind, Order, OrderContext, Payout, Request, Side, Tif, VaultParams
from .units import BPS, U
from .vault import Vault
from .wallets import balances, fund, sweep

T = TypeVar("T")


def poll(test: Callable[[], T], seconds: int = 24, every: int = 2) -> T:
    """Reads until `test()` is truthy, up to `seconds`; returns its last value."""
    for _ in range(max(1, seconds // every)):
        value = test()
        if value:
            return value
        time.sleep(every)
    return test()


@dataclass
class Platform:
    """The chain, HyperCore and the deployed contracts, shared by every participant. `roles` names the addresses a
    run cares about (W1, D1, FeeRouter, …) for the reads by role; the hooks let a run check every fill, every
    withdrawal request and every payout."""

    chain: Chain
    core: Core
    deployments: Deployments
    roles: dict[str, str] = field(default_factory=dict)
    markets: dict[int, Market] = field(default_factory=dict)  # the markets a run knows, by order asset id
    on_fill: Callable[[Vault, Fill], None] | None = None
    on_request: Callable[[Vault, Request], None] | None = None
    on_payout: Callable[[Vault, Payout, int], None] | None = None

    @property
    def factory(self) -> Factory:
        return Factory(self.chain, self.deployments.factory)

    @property
    def referrals(self) -> ReferralRouter:
        return ReferralRouter(self.chain, self.deployments.referral_router)

    @property
    def profiles(self) -> ProfileRegistry:
        return ProfileRegistry(self.chain, self.deployments.profile_registry)

    @property
    def pricer(self) -> Pricer:
        return Pricer(self.core)

    def vault(self, address: str) -> Vault:
        return Vault(self.chain, self.core, address)


class Wallet:
    """An address on HyperEVM with its balances (the FeeRouter, for one)."""

    def __init__(self, platform: Platform, address: str, name: str = "") -> None:
        self.platform, self.address, self.name = platform, address, name or address[:8]

    def __repr__(self) -> str:
        return f"{self.name}({self.address})"

    def balances(self) -> Balances:
        return balances(self.platform.chain, self.address)

    def usdc(self) -> int:
        return self.platform.chain.usdc(self.address)

    def hype(self) -> int:
        return self.platform.chain.hype(self.address)


class Participant(Wallet):
    """An account on the platform with the actions it can take. `name` is how a run refers to it (W1, D1, …)."""

    def __init__(self, platform: Platform, account: Account, name: str = "") -> None:
        super().__init__(platform, account.address, name)
        self.account = account

    # ---- money

    def fund(self, other: Wallet, usdc: int, hype: int) -> None:
        """Brings `other` up to `usdc` and `hype`."""
        fund(self.platform.chain, self.account, other.address, usdc, hype)

    def send_everything_to(self, other: Wallet) -> None:
        sweep(self.platform.chain, self.account, other.address)

    # ---- vaults

    def create_vault(self, params: VaultParams, seed: int, code: str | None = None) -> tuple[Vault, Receipt]:
        vault, receipt = self.platform.factory.create_vault(self.account, params, seed, code)
        return self.platform.vault(vault), receipt

    def activate(self, vault: Vault) -> None:
        """Activates the vault once its HyperCore account exists (the seed landed); nothing if it is active already."""
        time.sleep(5)
        if poll(lambda: not vault.refusal(self.account, "activate"), 30):
            vault.activate(self.account)
        elif "AlreadyActivated" not in vault.refusal(self.account, "activate"):
            raise ChainError(f"the vault cannot be activated: {vault.refusal(self.account, 'activate')}")

    def deposit(self, vault: Vault, amount: int, code: str | None = None) -> Receipt:
        """Deposits `amount` USDC (topped up from nobody: the participant must hold it); a code key binds a referrer."""
        return vault.deposit(self.account, amount, code)

    def deposit_refused(self, vault: Vault, amount: int) -> str:
        """The error a deposit of `amount` would revert with now ("" if it would pass; the allowance is not checked
        before the contract's own rules)."""
        return vault.refusal(self.account, "deposit", amount, vault.share_price() * 101 // 100)

    # ---- withdrawals

    def request_withdrawal(self, vault: Vault, usd: int | None = None, *, shares: int | None = None, markets: Sequence[Market] = ()) -> Request:
        """`withdraw` alone: shares worth `usd` (or `shares`), nothing settled. Returns what the request fixed (and the
        closing round or the payment its call made, if any); the platform's `on_request` hook sees it first. `markets`
        is left empty for a public vault (its rounds walk its own active set); an Agent-mode vault lists the perps its
        rounds should close."""
        burn = shares if shares is not None else vault.shares_for(usd or 0)
        before = self.platform.chain.usdc(self.address)
        request = replace(vault.withdraw(self.account, burn, markets=markets), usdc_before=before)
        if self.platform.on_request:
            self.platform.on_request(vault, request)
        return request

    def settle(self, vault: Vault, requests: Sequence[Request], *, settled_by: "Participant | None" = None,
               markets: Sequence[Market] = ()) -> list[Payout]:
        """`settled_by` (this participant by default) calls `processWithdrawal` until every request is paid whole (an
        Agent-mode vault's rounds reduce the perps of `markets` it holds; a public vault's walk its own active set).
        Returns a payout per request, in order, with every payment of the record (the request's own call's included);
        the platform's `on_payout` hook sees each."""
        chain = self.platform.chain
        calls, rounds, seen = vault.settle((settled_by or self).account, [r.id for r in requests], markets)
        # A request's own call may have sent a round, paid the request itself (whole, from the vault's USDC on
        # HyperEVM, or a part of it) or paid an earlier one.
        rounds = sorted({(r.tx, r.block): r for r in [*rounds, *(x for q in requests for x in q.rounds)]}.values(), key=lambda r: r.block)
        for q in requests:
            for p in vault.payments_of(q.receipt):
                seen.setdefault(p.id, []).append(p)
        out = []
        for r in requests:
            payments = tuple(sorted({(p.tx, p.index): p for p in seen.get(r.id, [])}.values(), key=lambda p: (p.block, p.index)))
            if not payments or not payments[-1].done:
                raise ChainError(f"withdrawal {r.id} is paid but no WithdrawalPaid with done was seen for it ({len(payments)} payment(s))")
            # What arrived since the request was made; several requests of one owner share the owner's balance change,
            # so each of those is told what its payments said.
            received = chain.usdc(r.owner) - r.usdc_before if sum(1 for q in requests if q.owner.lower() == r.owner.lower()) == 1 \
                else sum(p.assets for p in payments)
            payout = Payout(r, received, payments, tuple(rounds), calls)
            out.append(payout)
            if self.platform.on_payout:
                self.platform.on_payout(vault, payout, r.id)
        return out

    def withdraw(self, vault: Vault, usd: int | None = None, *, shares: int | None = None, markets: Sequence[Market] = (),
                 settled_by: "Participant | None" = None) -> Payout:
        """Withdraws shares worth `usd` (or `shares`), then settles it (`settle`). Returns the payout."""
        return self.settle(vault, [self.request_withdrawal(vault, usd, shares=shares, markets=markets)], settled_by=settled_by, markets=markets)[0]

    def withdraw_refused(self, vault: Vault, usd: int, markets: Sequence[Market] = ()) -> str:
        """The error a withdrawal of `usd` would revert with now ("" if it would pass)."""
        return vault.refusal(self.account, "withdraw", vault.shares_for(usd), 0, vault.market_list(vault.mode(), markets))

    # ---- orders

    def order(self, vault: Vault, market: Market, side: Side, usd: float | None = None, *, lots: int | None = None, tif: Tif = Tif.IOC,
              reduce_only: bool = False, pct: float | None = None, price: int | None = None, cloid: int = 0) -> Order:
        """An order worth `usd` (or `lots`) at the taking price (or `pct` past the reference, or `price`)."""
        pricer = self.platform.pricer
        if lots is None:
            lots = pricer.spot_lots_to_buy(market, usd or 11.0) if market.kind is MarketKind.SPOT and side is Side.BUY else pricer.lots_for(market, usd or 11.0)
        return Order(market, side, lots, price if price is not None else pricer.limit(market, side, pct), tif, reduce_only, cloid)

    def order_refused(self, vault: Vault, order: Order) -> str:
        """The error `order` would revert with now ("" if the contract would send it)."""
        return vault.refusal(self.account, "placeOrder", order.market.asset, str(order.side.is_buy).lower(), order.price, order.size_e8,
                             str(order.reduce_only).lower(), int(order.tif), order.cloid)

    def place(self, vault: Vault, order: Order, wait: bool = True) -> Fill:
        """Places `order`, waits for its fill when `wait` (an IOC that may fill), returns what it did. The platform's
        `on_fill` hook sees every fill (a run checks the trading fee there)."""
        m, before = order.market, self._context(vault, order)
        size0 = vault.position(m)
        receipt = vault.place_order(self.account, order)
        fee = vault.trade_fee(receipt)
        filled, size = False, 0.0
        if wait and order.tif is Tif.IOC:
            if m.kind is MarketKind.SPOT:
                # HyperCore takes the taker fee in the token: a few lots short of the size is a whole fill.
                want = order.lots * 998 // 1000 - 1
                done = poll(lambda: abs(vault.position(m).lots - size0.lots) >= want)
                moved = abs(vault.position(m).lots - size0.lots)
                filled, size = bool(done) or (order.side is Side.SELL and vault.position(m).lots < 1), moved / 10**m.sz_decimals
            else:
                want = order.lots if not order.reduce_only else min(order.lots, abs(size0.lots))
                done = poll(lambda: abs(vault.position(m).lots - size0.lots) >= want)
                moved = abs(vault.position(m).lots - size0.lots)
                filled, size = bool(done), moved / 10**m.sz_decimals
        elif not wait:
            time.sleep(6)
        joined = vault.token_value(m)[0] / U if before.joins_token else 0.0
        fill = Fill(order, receipt, fee, filled, size, before, joined)
        if self.platform.on_fill:
            self.platform.on_fill(vault, fill)
        return fill

    def trade(self, vault: Vault, market: Market, side: Side, usd: float, *, reduce_only: bool = False, pct: float | None = None,
              wait: bool = True) -> Fill:
        """A market order (IOC) worth `usd` on `market`, waited for."""
        return self.place(vault, self.order(vault, market, side, usd, reduce_only=reduce_only, pct=pct), wait)

    def close(self, vault: Vault, market: Market) -> Fill:
        """A reduce-only market order for the vault's whole position on `market`."""
        p = vault.position(market)
        return self.place(vault, self.order(vault, market, Side.SELL if p.lots > 0 else Side.BUY, lots=abs(p.lots), reduce_only=True))

    def rest(self, vault: Vault, market: Market, side: Side, usd: float, cloid: int, pct: float = -1.5) -> Fill:
        """A resting order (GTC) `pct` behind the reference price (1.5%: inside the 2% band, behind the book)."""
        return self.place(vault, self.order(vault, market, side, usd, tif=Tif.GTC, pct=pct, cloid=cloid), wait=False)

    def cancel(self, vault: Vault, market: Market, cloid: int) -> Receipt:
        return vault.cancel(self.account, market, cloid)

    def _context(self, vault: Vault, order: Order) -> OrderContext:
        p, m = self.platform, order.market
        referrer, until = vault.leader_referrer()
        now = p.chain.time()
        roles_referrer = p.roles.get("R", "")
        return OrderContext(vault.holders(p.roles), vault.supply(), vault.nav(), vault.quote(), max(vault.nav(), 0) * vault.max_order_notional_bps() // BPS,
                            now < vault.locked_until(self.address), now < until and referrer.lower() == roles_referrer.lower(),
                            m.kind is MarketKind.SPOT and order.side is Side.BUY and not vault.active_market(m)[0] and vault.position(m).wei > 0)

    # ---- the vault's money between its accounts

    def fund_spot(self, vault: Vault, need: int) -> None:
        """USDC on the vault's spot account at least `need` (6 decimals), moved from the perp margin."""
        if vault.spot_usdc() >= need:
            return
        vault.move_usdc(self.account, need - vault.spot_usdc() + U, to_perp=False)
        if not poll(lambda: vault.spot_usdc() >= need):
            raise ChainError(f"USDC did not reach the spot account ({vault.spot_usdc() / U:.4f} of {need / U:.2f})")

    def bring_cash(self, vault: Vault, usd: int) -> int:
        """The leader brings `usd` USDC of free perp margin to HyperEVM (`withdrawFromCore`) and waits for it to land.
        Returns the vault's cash on HyperEVM then."""
        before = vault.cash()
        vault.withdraw_from_core(self.account, usd)
        if not poll(lambda: vault.cash() >= before + usd):
            raise ChainError(f"the USDC asked from HyperCore did not land on HyperEVM ({vault.cash() / U:.4f} of {(before + usd) / U:.4f})")
        return vault.cash()

    def fund_dex(self, vault: Vault, dex: int, usd: int) -> bool:
        """Moves `usd` to a HIP-3 dex and waits for it to show."""
        vault.move_to_dex(self.account, dex, usd)
        return bool(poll(lambda: vault.dex_value(dex) >= usd))

    def empty_dex(self, vault: Vault, dex: int) -> bool:
        """Moves a HIP-3 dex's USDC back to the main perp account."""
        if (value := vault.dex_value(dex)) > 0:
            vault.move_to_dex(self.account, dex, value, to_dex=False)
        return bool(poll(lambda: vault.dex_value(dex) <= U // 100))

    # ---- the end of a vault

    def stop(self, vault: Vault, cancel: dict[Market, int] | None = None) -> Receipt:
        return vault.stop(self.account, cancel)

    def close_everything(self, vault: Vault, markets: list[Market], rounds: int = 8) -> int:
        """After a stop: `emergencyClose` once a minute until no position and no saleable token balance is left.
        Returns the rounds it took."""
        def left() -> bool:
            return any(vault.position(m).lots != 0 for m in markets if m.kind is not MarketKind.SPOT) \
                or any(vault.token_value(m)[1] >= 10 * U for m in markets if m.kind is MarketKind.SPOT)

        done = 0
        time.sleep(8)
        while left() and done < rounds:
            done += 1
            time.sleep(60 if done > 1 else 20)
            vault.emergency_close(self.account)
            time.sleep(8)
        return done

    def distribute_all(self, vault: Vault, watch: Wallet) -> tuple[dict[str, tuple[int, int]], dict[str, tuple[int, int]]]:
        return vault.distribute_all(self.account, watch.address)

    def set_profile(self, vault: Vault, fields: dict[str, str]) -> Receipt:
        return self.platform.profiles.set(self.account, vault.address, fields)

    # ---- referrals

    def register_code(self, code: str) -> str:
        """Registers `code` (or returns the key of the one this account already owns)."""
        from .referrals import key

        existing = self.platform.referrals.code_of(self.address)
        return key(existing) if existing else self.platform.referrals.register(self.account, code)

    def claim_referral_balances(self) -> Receipt | None:
        r = self.platform.referrals
        if r.usdc_balance(self.address) or r.hype_balance(self.address):
            return r.claim(self.account)
        return None
