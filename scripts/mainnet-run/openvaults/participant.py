"""Someone acting on the platform: the leader, a depositor, the referrer. Every write goes through their account;
every action waits for what it should produce (a fill, a payout) and returns it."""

from __future__ import annotations

import os
import secrets
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from pathlib import Path

from . import dust
from .chain import Account, Chain, cast, poll
from .contracts import Factory, ProfileRegistry, ReferralRouter, code_key
from .hypercore import Core, InfoClient
from .markets import Pricer
from .model import Balances, Distribution, Fill, Market, Order, OrderContext, Payout, Request, Role, Side, Tif, VaultParams
from .rpc import ChainError, Receipt
from .settings import Deployments
from .units import USDC, coins
from .vault import Vault

FillHook = Callable[[Vault, Fill], None]
RequestHook = Callable[[Vault, Request], None]
PayoutHook = Callable[[Vault, Payout], None]


@dataclass
class Hooks:
    """What a run checks on every fill, every withdrawal request and every payout."""

    on_fill: FillHook | None = None
    on_request: RequestHook | None = None
    on_payout: PayoutHook | None = None


@dataclass
class Platform:
    """The chain, HyperCore and the deployed contracts, shared by every participant; `roles` names the addresses the
    run cares about."""

    chain: Chain
    core: Core
    info: InfoClient
    deployments: Deployments
    roles: dict[Role, str] = field(default_factory=dict)
    hooks: Hooks = field(default_factory=Hooks)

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
        return Vault(self.chain, self.core, self.info, address)

    def role_of(self, address: str) -> str:
        """The role an address plays, or the address."""
        return next((r.value for r, a in self.roles.items() if a.lower() == address.lower()), address)


class Wallet:
    """An address on HyperEVM with its balances (the FeeRouter, for one)."""

    def __init__(self, platform: Platform, address: str, role: Role) -> None:
        self.platform, self.address, self.role = platform, address, role

    def __repr__(self) -> str:
        return f"{self.role}({self.address})"

    def balances(self) -> Balances:
        return Balances(self.usdc(), self.hype())

    def usdc(self) -> int:
        return self.platform.chain.usdc(self.address)

    def hype(self) -> int:
        return self.platform.chain.hype(self.address)


def new_keystore(folder: Path, name: str) -> Account:
    """A keystore `name` in `folder` (0700) with a random password in `folder/password` (0600), or the existing one."""
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    password = folder / "password"
    if not password.exists():
        with open(os.open(password, os.O_WRONLY | os.O_CREAT, 0o600), "w") as f:
            f.write(secrets.token_hex(16))
    if not (folder / name).exists():
        # The password goes to cast through its environment, not its arguments (which every process can read).
        cast("wallet", "new", folder, name, env={"CAST_PASSWORD": password.read_text()})
    return Account.keystore(str(folder / name), str(password))


class Participant(Wallet):
    """An account on the platform with the actions it can take."""

    def __init__(self, platform: Platform, account: Account, role: Role) -> None:
        super().__init__(platform, account.address, role)
        self.account = account

    @property
    def chain(self) -> Chain:
        return self.platform.chain

    # ---- money

    def fund(self, other: Wallet, usdc: int, hype: int) -> None:
        """Brings `other` up to `usdc` USDC and `hype` HYPE (sends only what is missing)."""
        if (short := usdc - other.usdc()) > 0:
            self.chain.transfer_usdc(self.account, other.address, short)
        if (short := hype - other.hype()) > 0:
            self.chain.send(self.account, other.address, value=short)

    def send_everything_to(self, other: Wallet) -> None:
        """Everything this account holds on HyperEVM: the USDC, and the HYPE less what the transfer may cost."""
        if amount := self.usdc():
            self.chain.transfer_usdc(self.account, other.address, amount)
        rest = self.hype() - 500_000 * (3 * self.chain.rpc.gas_price() + 2 * 10**8)
        if rest > 0:
            self.chain.send(self.account, other.address, value=rest)

    # ---- vaults

    def create_vault(self, params: VaultParams, seed: int, code: str | None) -> tuple[Vault, Receipt]:
        address, receipt = self.platform.factory.create_vault(self.account, params, seed, code)
        return self.platform.vault(address), receipt

    def activate(self, vault: Vault) -> None:
        """Activates the vault once its HyperCore account exists (the seed landed); nothing if it is active already."""
        time.sleep(5)
        if poll(lambda: not vault.refusal(self.account, "activate"), 30):
            vault.activate(self.account)
        elif "AlreadyActivated" not in (refused := vault.refusal(self.account, "activate")):
            raise ChainError(f"the vault cannot be activated: {refused}")

    def start(self, vault: Vault) -> Receipt:
        """The leader starts its draft once the vault's HyperCore account exists (the seed landed, a block later)."""
        time.sleep(5)
        if not poll(lambda: not vault.refusal(self.account, "start"), 30):
            raise ChainError(f"the draft cannot be started: {vault.refusal(self.account, 'start')}")
        return vault.start(self.account)

    def list_markets(self, vault: Vault, markets: Sequence[Market]) -> Receipt:
        return vault.list_markets(self.account, markets)

    def deposit(self, vault: Vault, amount: int, code: str | None = None) -> Receipt:
        return vault.deposit(self.account, amount, code)

    def deposit_refused(self, vault: Vault, amount: int) -> str:
        return vault.deposit_refusal(self.account, amount)

    # ---- withdrawals

    def request_withdrawal(self, vault: Vault, usdc: int | None = None, *, shares: int | None = None) -> Request:
        """`withdraw` alone: shares worth `usdc` (or `shares`), nothing settled; the platform's hook sees it first."""
        amount = shares if shares is not None else vault.shares_for(usdc or 0)
        before = self.usdc()
        request = replace(vault.withdraw(self.account, amount), usdc_before=before)
        if self.platform.hooks.on_request:
            self.platform.hooks.on_request(vault, request)
        return request

    def settle(self, vault: Vault, requests: Sequence[Request], *, settled_by: Participant | None = None) -> list[Payout]:
        """`settled_by` (this participant by default) calls `processWithdrawal` until every request is paid whole.
        Returns a payout per request with every payment of the record, the request's own call's included."""
        calls, rounds, seen = vault.settle((settled_by or self).account, [r.id for r in requests])
        # A request's own call may have sent a round, paid the request itself or paid an earlier one.
        every_round = {(r.tx, r.block): r for r in [*rounds, *(x for q in requests for x in q.rounds)]}
        all_rounds = tuple(sorted(every_round.values(), key=lambda r: r.block))
        for q in requests:
            for p in vault.payments_of(q.receipt):
                seen.setdefault(p.id, []).append(p)
        out = []
        for r in requests:
            payments = tuple(sorted({(p.tx, p.index): p for p in seen.get(r.id, [])}.values(), key=lambda p: p.order_key))
            if not payments or not payments[-1].done:
                raise ChainError(f"withdrawal {r.id} is paid but no WithdrawalPaid with done was seen for it ({len(payments)} payment(s))")
            # Several requests of one owner share the owner's balance change: each of those is told what its payments said.
            alone = sum(1 for q in requests if q.owner.lower() == r.owner.lower()) == 1
            received = self.chain.usdc(r.owner) - r.usdc_before if alone else sum(p.assets for p in payments)
            payout = Payout(r, received, payments, all_rounds, calls)
            out.append(payout)
            if self.platform.hooks.on_payout:
                self.platform.hooks.on_payout(vault, payout)
        return out

    def withdraw(
        self, vault: Vault, usdc: int | None = None, *, shares: int | None = None, settled_by: Participant | None = None
    ) -> Payout:
        """Withdraws shares worth `usdc` (or `shares`), then settles it."""
        return self.settle(vault, [self.request_withdrawal(vault, usdc, shares=shares)], settled_by=settled_by)[0]

    def withdraw_refused(self, vault: Vault, usdc: int) -> str:
        return vault.withdraw_refusal(self.account, vault.shares_for(usdc))

    # ---- orders

    def order(
        self,
        vault: Vault,
        market: Market,
        side: Side,
        usd: float = 11.0,
        *,
        lots: int | None = None,
        tif: Tif = Tif.IOC,
        reduce_only: bool = False,
        pct: float | None = None,
        price: int | None = None,
        cloid: int = 0,
    ) -> Order:
        """An order worth `usd` (or `lots`) at the taking price (or `pct` past the reference, or `price`). A spot buy is
        sized so that its whole lots after the in-token fee still sell back (the dust rule)."""
        pricer = self.platform.pricer
        if lots is None:
            lot_usd = pricer.lot_value(market)
            lots = dust.lots_to_buy(lot_usd, usd) if market.is_spot and side is Side.BUY else pricer.lots_for(market, usd)
        return Order(market, side, lots, price if price is not None else pricer.limit(market, side, pct), tif, reduce_only, cloid)

    def order_refused(self, vault: Vault, order: Order) -> str:
        return vault.order_refusal(self.account, order)

    def _filled(self, vault: Vault, order: Order, lots_before: int) -> tuple[bool, float]:
        """Waits for an IOC's fill; (filled whole, coins moved)."""
        m = order.market
        if m.is_spot:
            want = dust.whole_fill(order.lots)
        else:
            want = order.lots if not order.reduce_only else min(order.lots, abs(lots_before))
        done = poll(lambda: abs(vault.position(m).lots - lots_before) >= want)
        now = vault.position(m).lots
        sold_out = m.is_spot and order.side is Side.SELL and now < 1
        return bool(done) or sold_out, coins(abs(now - lots_before), m.sz_decimals)

    def place(self, vault: Vault, order: Order, wait: bool = True) -> Fill:
        """Places `order`, waits for its fill when `wait` (an IOC), returns what it did; the platform's hook sees it."""
        before, lots_before = self._context(vault, order), vault.position(order.market).lots
        receipt = vault.place_order(self.account, order)
        fee = vault.trade_fee(receipt)
        filled, size = False, 0.0
        if wait and order.tif is Tif.IOC:
            filled, size = self._filled(vault, order, lots_before)
        elif not wait:
            time.sleep(6)
        joined = vault.token_value(order.market) / USDC if before.joins_token else 0.0
        fill = Fill(order, receipt, fee, filled, size, before, joined)
        if self.platform.hooks.on_fill:
            self.platform.hooks.on_fill(vault, fill)
        return fill

    def trade(
        self,
        vault: Vault,
        market: Market,
        side: Side,
        usd: float,
        *,
        reduce_only: bool = False,
        pct: float | None = None,
        wait: bool = True,
    ) -> Fill:
        """A market order (IOC) worth `usd` on `market`."""
        return self.place(vault, self.order(vault, market, side, usd, reduce_only=reduce_only, pct=pct), wait)

    def sell_lots(self, vault: Vault, market: Market, lots: int) -> Fill:
        return self.place(vault, self.order(vault, market, Side.SELL, lots=lots))

    def rest(self, vault: Vault, market: Market, side: Side, usd: float, cloid: int, pct: float = -1.5) -> Fill:
        """A resting order (GTC) `pct` behind the reference price (1.5%: inside the 2% band, behind the book)."""
        return self.place(vault, self.order(vault, market, side, usd, tif=Tif.GTC, pct=pct, cloid=cloid), wait=False)

    def cancel(self, vault: Vault, market: Market, cloid: int) -> Receipt:
        return vault.cancel(self.account, market, cloid)

    def _context(self, vault: Vault, order: Order) -> OrderContext:
        p, m = self.platform, order.market
        referrer, until = vault.leader_referrer()
        now = p.chain.time()
        joins = m.is_spot and order.side is Side.BUY and not vault.active_market(m).active and vault.position(m).wei > 0
        return OrderContext(
            vault.holders(p.roles),
            vault.supply(),
            vault.nav(),
            vault.quote(),
            vault.order_cap(),
            now < vault.locked_until(self.address),
            now < until and referrer.lower() == p.roles.get(Role.R, "").lower(),
            joins,
        )

    # ---- the vault's money between its accounts

    def fund_spot(self, vault: Vault, need: int) -> None:
        """USDC on the vault's spot account at least `need`, moved from the perp margin."""
        if vault.spot_usdc() >= need:
            return
        vault.move_usdc(self.account, need - vault.spot_usdc() + USDC, to_perp=False)
        if not poll(lambda: vault.spot_usdc() >= need):
            raise ChainError(f"USDC did not reach the spot account ({vault.spot_usdc() / USDC:.4f} of {need / USDC:.2f})")

    def spot_to_perp(self, vault: Vault, keep: int) -> None:
        """The spot USDC but `keep` moved to the perp margin."""
        vault.move_usdc(self.account, vault.spot_usdc() - keep, to_perp=True)

    def bring_cash(self, vault: Vault, usdc: int) -> int:
        """`withdrawFromCore(usdc)` and the wait for it to land. Returns the vault's cash on HyperEVM then."""
        before = vault.cash()
        vault.withdraw_from_core(self.account, usdc)
        if not poll(lambda: vault.cash() >= before + usdc):
            raise ChainError(
                f"the USDC asked from HyperCore did not land on HyperEVM ({vault.cash() / USDC:.4f} of {(before + usdc) / USDC:.4f})"
            )
        return vault.cash()

    def fund_dex(self, vault: Vault, dex: int, usdc: int) -> bool:
        """Moves `usdc` to a HIP-3 dex and waits for it to show."""
        vault.move_to_dex(self.account, dex, usdc)
        return bool(poll(lambda: vault.dex_value(dex) >= usdc))

    def empty_dex(self, vault: Vault, dex: int) -> bool:
        """Moves a HIP-3 dex's USDC back to the main perp account."""
        if (value := vault.dex_value(dex)) > 0:
            vault.move_to_dex(self.account, dex, value, to_dex=False)
        return bool(poll(lambda: vault.dex_value(dex) <= USDC // 100))

    # ---- the end of a vault

    def stop(self, vault: Vault, cancel: Mapping[Market, int]) -> Receipt:
        return vault.stop(self.account, cancel)

    def close_everything(self, vault: Vault, markets: Sequence[Market], rounds: int = 8) -> int:
        """After a stop: `emergencyClose` once a minute until no position and no saleable token balance is left."""

        def left() -> bool:
            return any(vault.position(m).lots != 0 for m in markets if not m.is_spot) or any(
                vault.holding(m).whole_lots_value >= 10 * USDC for m in markets if m.is_spot
            )

        done = 0
        time.sleep(8)
        while left() and done < rounds:
            done += 1
            time.sleep(60 if done > 1 else 20)
            vault.emergency_close(self.account)
            time.sleep(8)
        return done

    def distribute_all(self, vault: Vault, watch: Wallet) -> dict[str, Distribution]:
        return vault.distribute_all(self.account, watch.address)

    def set_profile(self, vault: Vault, fields: Mapping[str, str]) -> Receipt:
        return self.platform.profiles.set(self.account, vault.address, fields)

    # ---- referrals

    def register_code(self, code: str) -> str:
        """Registers `code`, or returns the key of the one this account already owns."""
        existing = self.platform.referrals.code_of(self.address)
        return code_key(existing) if existing else self.platform.referrals.register(self.account, code)

    def claim_referral_balances(self) -> Receipt | None:
        r = self.platform.referrals
        if r.usdc_balance(self.address) or r.hype_balance(self.address):
            return r.claim(self.account)
        return None
