"""The run on the deployed factory, top to bottom: 22 steps, each run once and recorded (docs/MAINNET_RUN.md). Every
vault it creates is a test vault named with TECH_PREFIX. The trading-fee rule is checked on every order and the
paid-in-full rule on every withdrawal (`checks.Rules`)."""

from __future__ import annotations

import secrets
import time
from collections.abc import Callable

from . import moves, rules
from .budget import Budget, Money, lines, plan
from .chain import poll
from .checks import Rules, expected_round, queue_before, round_check
from .markets import MarketSnapshot
from .model import Market, MarketKind, Mode, Payout, Role, Side, VaultParams
from .participant import Participant
from .record import Holdings, PaymentRecord, PayoutRecord, RoundRecord, Step
from .rpc import ChainError
from .runner import Run
from .units import SHARE, USDC, Percent, Shares, Usd, coins, hype, shares_value, usd
from .vault import Vault

TECH_PREFIX = "_"
SEED = usd(100)  # the factory's minimum
# What W1 gives the others (USDC, HYPE for gas) up front; the scenario puts D1 30 then 100 in, D2 about 37 then 40.
MONEY = Money(
    {Role.D1: (usd(100), hype(0.01)), Role.D2: (usd(40), hype(0.01)), Role.R: (0, hype(0.01))}, SEED, usd(10), hype(0.03), close_fee_bps=10
)  # the run's vaults charge the platform's close fee at 10 bps, so its formula is exercised
MIN_LEADER_A, LOCKUP_B = 6000, 90  # vault A keeps W1 at 60% of the vault at least; B has a 90-second lock-up
ATTACK_SIZE = 2.0  # a reduce-only order worth this many NAVs, with no position
# Vault B's positions: a HYPE short (120 USD) and a small BTC long (12 USD) at HyperCore's leverage, and a spot token
# bought with the vault's free USDC down to FREE_KEEP, so that every withdrawal over that is short of cash and needs a
# closing round (a spot balance is locked whole; a perp at 10x locks a tenth of its notional).
SHORT_USD, BTC_LONG_USD = 120, 12
FREE_KEEP = usd(15)
# D1 (100 in): 30 (withdrawClose), 20 (twoLeavers), 15 (roundSize), 15 (leaderReduce), 11 (freeCash), the rest
# (fullExit); D2 (30 in after depositsB): 20 (twoLeavers), the rest at the stop.
D1_CLOSE, D1_LEAVE, D2_LEAVE, D1_ROUND, D1_REDUCE, D1_FREE = usd(30), usd(20), usd(20), usd(15), usd(15), usd(11)
BRING = usd(12)  # what the leader brings from HyperCore to HyperEVM in freeCash
LOCK_PREFER = ("USOL/USDC", "UBTC/USDC", "UETH/USDC")  # liquid pairs a round's sale of 10-40 USD fills on


def draft_create(markets: int) -> int:
    """Vault A's markets that go with the creation: the first half, at least one."""
    return max(1, markets // 2)


def draft_per_batch(rest: int) -> int:
    """Vault A's `listMarkets` calls: the rest of its list in two (one when a single market is left)."""
    return max(1, -(-rest // 2))


def test_vault(name: str, symbol: str, markets: list[Market], min_leader_bps: int = 0, lockup: int = 0) -> VaultParams:
    """A public vault with a 10% performance fee, no entry fee, the platform's close fee, the drawdown stop off, the
    widest price band (2%), an order up to the whole NAV and a 3x exposure cap."""
    return VaultParams(
        TECH_PREFIX + name,
        TECH_PREFIX + symbol,
        Mode.PUBLIC,
        tuple(markets),
        close_fee_bps=MONEY.close_fee_bps,
        min_leader_share_bps=min_leader_bps,
        lockup_seconds=lockup,
    )


def payout_record(payout: Payout) -> PayoutRecord:
    payments = tuple(
        PaymentRecord(p.block, p.shares / SHARE, p.assets / USDC, p.fee / USDC, p.round_fee / USDC, p.done) for p in payout.payments
    )
    rounds = tuple(RoundRecord(r.block, r.share, r.closed_notional / USDC, r.done) for r in payout.rounds)
    return PayoutRecord(
        payout.id,
        payout.request.shares / SHARE,
        payout.request.estimate / USDC,
        payout.received / USDC,
        payout.fees / USDC,
        payout.round_fees / USDC,
        payout.request.receipt.block,
        payout.calls,
        payments,
        rounds,
    )


class Scenario:
    """The steps, in order. Each method is one step; `steps()` pairs them with their `Step` and title."""

    def __init__(self, run: Run) -> None:
        self.run = run
        self.markets_a, self.markets_b = moves.split_markets(run.markets.values())
        self.perp = {name: run.markets[name] for name in ("BTC", "ETH", "SOL", "HYPE")}
        self.first_hip3_a = next(m for m in self.markets_a if m.kind is MarketKind.HIP3)

    # ---- who and what

    @property
    def leader(self) -> Participant:
        return self.run.leader

    @property
    def a(self) -> Vault:
        return self.run.vault("A")

    @property
    def b(self) -> Vault:
        return self.run.vault("B")

    def first_spot_a(self) -> Market:
        """The test token of vault A the single-market checks use (prices, gtc, dust, the band edge)."""
        tokens = moves.test_tokens(self.run, self.markets_a)
        if not tokens:
            raise ChainError(f"vault A lists no spot pair whose one lot is worth under {self.run.settings.max_lot_usd} USD")
        return tokens[0]

    def lock_token(self) -> Market:
        """The spot pair of vault B whose token holds the vault's cash: --lock-token, else the first liquid pair that
        passes the dust rule, else the first of vault B's test tokens."""
        spots = {m.name: m for m in self.markets_b if m.is_spot}
        if name := self.run.settings.lock_token:
            if name not in spots:
                raise ChainError(f"--lock-token {name} is not one of vault B's spot pairs: {sorted(spots)}")
            return spots[name]
        tokens = moves.test_tokens(self.run, self.markets_b)
        chosen = next((m for n in LOCK_PREFER for m in tokens if m.name == n), tokens[0] if tokens else None)
        if chosen is None:
            raise ChainError(
                f"vault B has no spot pair whose one lot is worth under {self.run.settings.max_lot_usd} USD to hold its cash in"
            )
        return chosen

    def held_lots(self, vault: Vault) -> dict[str, int]:
        """Every position of vault B in lots (a token's whole lots), by market name."""
        return {p.market.name: p.held_lots for p in vault.positions(self.markets_b)}

    def record_payout(self, name: str, payout: Payout) -> None:
        self.run.vault_record("B").payouts[name] = payout_record(payout)

    def steps(self) -> list[tuple[Step, str, Callable[[], None]]]:
        return [
            (
                Step.FUND,
                "The leader gives D1 100 USDC, D2 40 USDC and each of the three 0.01 HYPE, once it holds the whole budget",
                self.fund,
            ),
            (Step.REFERRAL, "R registers a referral code", self.referral),
            (
                Step.CREATE_A,
                "The leader creates vault A as a draft with R's code and half its list (the HIP-3 perps and spot pairs), lists "
                "the rest in two listMarkets calls and starts it",
                self.create_a,
            ),
            (
                Step.DEPOSITS_A,
                "D1 deposits 30 without a code; D2 deposits with R's code exactly up to the leader's 60% floor",
                self.deposits_a,
            ),
            (Step.FLOOR, "At the floor: an opening order is refused, a reduce-only order pays nothing; D2 then withdraws 16", self.floor),
            (Step.PRICES, "Orders the contract refuses, and the ones it sends but HyperCore cannot fill", self.prices),
            (
                Step.MARKETS_A,
                "Every HIP-3 perp and test token of vault A, one by one: buy about 11 USD, check, sell back",
                self.markets_a_loop,
            ),
            (Step.GTC, "A resting order pays no fee, holds USDC, and is released by cancelOrder only after the floors", self.gtc),
            (Step.DUST, "A token balance under 10 USD is left out of the withdrawal price and does not block D1's full exit", self.dust),
            (
                Step.STOP_A,
                "Vault A is stopped with a HIP-3 position, two tokens and a resting order; distribute pays everyone",
                self.stop_a,
            ),
            (
                Step.CREATE_B,
                "The leader creates vault B without a code: the four perps and the rest of the spot pairs, a 90-second lock-up; "
                "then starts it",
                self.create_b,
            ),
            (
                Step.DEPOSITS_B,
                "D1 deposits 100 and D2 40 into B: the minimum, the lock-up and the wait after a deposit; D2 takes 10 out once unlocked",
                self.deposits_b,
            ),
            (
                Step.POSITION,
                "The leader shorts 120 USD of the HYPE perp, longs 12 USD of BTC and buys a spot token with the free USDC but 15",
                self.position,
            ),
            (
                Step.WITHDRAW_CLOSE,
                "D1 withdraws 30: the shares are locked, the queue is short, a closing round goes out, and the payment comes in parts "
                "as the cash arrives, each at its call's price less the two fees",
                self.withdraw_close,
            ),
            (
                Step.TWO_LEAVERS,
                "D1 (20) and D2 (20) withdraw back to back: both locked at once, paid in request order, each part at its paying call's "
                "price",
                self.two_leavers,
            ),
            (
                Step.ROUND_SIZE,
                "D1 withdraws 15, short of cash: the round's fraction is the need beyond the free cash, plus 0.5%, over what closing "
                "everything would free; no market falls by more",
                self.round_size,
            ),
            (
                Step.LEADER_REDUCE,
                "D1 withdraws 15 and a round goes out; meanwhile the leader's reduce-only order on the HYPE short goes through; D1 is "
                "paid at the price of the moment",
                self.leader_reduce,
            ),
            (
                Step.FREE_CASH,
                "The leader brings 12 USDC to HyperEVM; D1 withdraws 11, paid at once in its own call: the platform's close fee only, "
                "no round, no round fee",
                self.free_cash,
            ),
            (Step.FULL_EXIT, "D1 withdraws everything: paid at the exit price of each paying call less the two fees", self.full_exit),
            (
                Step.MARKETS_B,
                "The lock token sold back first; then every perp and the rest of the test tokens on vault B: open about 12 USD, check, "
                "close",
                self.markets_b_loop,
            ),
            (Step.STOP_B, "Vault B is stopped with the HYPE short, three perps and a resting order; distribute pays everyone", self.stop_b),
            (Step.CLOSEOUT, "R claims its referral balances; D1, D2 and R send everything back to the leader", self.closeout),
        ]

    def play(self) -> None:
        Rules(self.run).install()
        for step, title, block in self.steps():
            self.run.run_step(step, title, block)

    # ---- vault A

    def fund(self) -> None:
        run, leader = self.run, self.leader
        b = budget_of(run)
        have = leader.balances()
        if run.record.meta.start is None:
            run.record.meta.start = Holdings(have.usdc, have.hype)
        held = [(run.participant(role).balances(), given) for role, given in MONEY.give.items()]
        need_usdc = b.need_usdc - sum(min(u, bal.usdc) for bal, (u, _) in held)
        need_hype = b.need_hype - sum(min(h, bal.hype) for bal, (_, h) in held)
        if have.usdc < need_usdc or have.hype < need_hype:
            raise ChainError(
                f"W1 {leader.address} has {Usd(have.usdc)} and {have.hype / 1e18:.4f} HYPE on HyperEVM; it needs "
                f"{Usd(need_usdc)} and {need_hype / 1e18:.3f} HYPE more. Nothing was sent"
            )
        for role, (u, h) in MONEY.give.items():
            leader.fund(run.participant(role), u, h)
        run.balances()

    def referral(self) -> None:
        run, referrer, router = self.run, self.run.referrer, self.run.platform.referrals
        key = referrer.register_code(run.record.meta.code or f"ovrun-{secrets.token_hex(3)}")
        run.record.meta.code, run.record.meta.code_key = router.code_of(referrer.address), key
        run.expect(router.code_owner(key).lower() == referrer.address.lower(), f"R owns the code {run.record.meta.code}")

    def create_a(self) -> None:
        markets, create = self.markets_a, draft_create(len(self.markets_a))
        plan = rules.draft_plan(markets, create, draft_per_batch(len(markets) - create))
        moves.create_test_vault(
            self.run, "A", test_vault("system markets", "SYSMKT", markets, MIN_LEADER_A), SEED, self.run.record.meta.code_key, plan
        )

    def deposits_a(self) -> None:
        run, a, leader, d1, d2 = self.run, self.a, self.leader, self.run.d1, self.run.d2
        router, fee_router, referrer = run.platform.referrals, run.fee_router, run.referrer
        entry_fee = usd(30) * a.platform_entry_fee_ppm() // 10**6
        price, platform_usdc, r_usdc = a.share_price(), fee_router.usdc(), router.usdc_balance(referrer.address)
        d1.deposit(a, usd(30))
        run.expect(a.share_price() == price, "D1's deposit left the share price unchanged", Shares(a.share_price()))
        run.expect(fee_router.usdc() - platform_usdc == entry_fee, "the platform got D1's entry fee", Usd(entry_fee))
        run.expect(router.usdc_balance(referrer.address) == r_usdc, "R got nothing from D1's fee (D1 has no referrer)")
        run.expect(int(router.referrer_of(d1.address), 16) == 0, "D1 has no referrer")
        time.sleep(4)
        platform_usdc = fee_router.usdc()
        amount, shares = a.floor_deposit(leader.address)
        run.say(f"  D2 deposits {Usd(amount)} for {Shares(shares)}: W1 lands on its {MIN_LEADER_A / 100:g}% floor")
        deposited = d2.deposit(a, amount, run.record.meta.code_key)
        # First, while the deposit is still within coreCreditBlocks (5 blocks, a few seconds; the reads below take longer).
        refused, at = d2.withdraw_refused(a, usd(16)), run.platform.chain.block_number()
        run.vault_record("A").deposit_block_d2 = deposited.block
        if at <= deposited.block + run.platform.factory.tunables().core_credit_blocks:
            run.expect("NotReady" in refused, "a withdrawal within coreCreditBlocks of the deposit waits (NotReady)", refused[:60])
        else:
            run.note(f"the NotReady check came {at - deposited.block} blocks after the deposit, past coreCreditBlocks: not checked")
        run.expect(router.referrer_of(d2.address).lower() == referrer.address.lower(), "D2's referrer is R")
        run.expect(
            router.discount_ends(d2.address) > run.platform.chain.time() and fee_router.usdc() == platform_usdc,
            "D2 pays no platform entry fee for the referee discount",
        )
        run.expect(router.usdc_balance(referrer.address) == r_usdc, "R got nothing from D2's deposit (the fee was waived)")
        run.expect(
            a.balance_of(d2.address) == shares, "D2's shares are the deposit at the price, no fee off", Shares(a.balance_of(d2.address))
        )
        run.expect(0 <= a.leader_free_shares(leader.address) < 10**13, "W1 is at its floor", Shares(a.leader_free_shares(leader.address)))

    def floor(self) -> None:
        run, a, leader, m = self.run, self.a, self.leader, self.first_spot_a()
        refused = leader.order_refused(a, leader.order(a, m, Side.BUY, 11))
        run.expect("LeaderStakeTooLow" in refused, "an opening market order at the floor reverts LeaderStakeTooLow", refused[:60])
        holders = a.holders(run.platform.roles)
        attack = leader.trade(a, self.first_hip3_a, Side.SELL, 12, reduce_only=True, wait=False)
        run.expect(
            a.holders(run.platform.roles) == holders, "the reduce-only order with no position left every holder's shares as they were"
        )
        run.expect(not attack.filled and a.position(self.first_hip3_a).lots == 0, "HyperCore opened nothing")
        run.platform.chain.wait_blocks(run.platform.factory.tunables().core_credit_blocks + 1, run.vault_record("A").deposit_block_d2)
        payout = run.d2.withdraw(a, usd(16), settled_by=leader)
        run.expect(
            abs(payout.received - usd(16)) < usd(0.01) and payout.done,
            "D2 received 16 USDC from a vault without positions",
            Usd(payout.received),
        )
        run.expect(
            payout.fees == 0 and payout.round_fees == 0 and not payout.rounds and rules.paid_whole_with_units_late(payout.payments),
            "nothing to close: no close fee, no round fee, no closing round, paid whole (a last payment of a few units allowed)",
            f"{payout.calls} processWithdrawal call(s) until the USDC asked from HyperCore landed",
        )
        run.expect(
            a.leader_share_bps(leader.address) > MIN_LEADER_A + 1,
            "W1 is above its floor again",
            Percent(a.leader_share_bps(leader.address) / 100),
        )

    def prices(self) -> None:
        run, a, leader, m = self.run, self.a, self.leader, self.first_spot_a()
        band = a.price_band_bps() / 100
        refused = leader.order_refused(a, leader.order(a, m, Side.BUY, 11, pct=band + 1))
        run.expect("PriceOutOfBand" in refused, f"a buy {band + 1:g}% above the oracle reverts PriceOutOfBand", refused[:60])
        refused = leader.order_refused(a, leader.order(a, m, Side.BUY, a.nav() / 1e6 * 1.5))
        run.expect("OrderTooLarge" in refused, "an order worth 1.5 NAV reverts OrderTooLarge", refused[:60])
        # The reviewer's attack: a reduce-only market order far above the cap, with no position. HyperCore refuses it;
        # the leader pays their share of one capped fee, nobody else anything.
        holders, most = a.holders(run.platform.roles), a.capped_fee_for(leader.address)
        attack = leader.trade(a, self.first_hip3_a, Side.SELL, a.nav() / 1e6 * ATTACK_SIZE, reduce_only=True, wait=False)
        after = a.holders(run.platform.roles)
        run.expect(
            after[Role.D1] == holders[Role.D1] and after[Role.D2] == holders[Role.D2] and after[Role.R] >= holders[Role.R],
            "the attack cost the depositors nothing",
        )
        run.expect(
            attack.fee_usd <= most + 1, "W1 paid at most its share of one capped fee", f"{Usd(attack.fee_usd)} of at most {Usd(most)}"
        )
        run.expect(a.position(self.first_hip3_a).lots == 0, "HyperCore opened nothing")
        # An IOC inside the band that cannot cross the book: nothing fills, the fee is paid all the same.
        leader.fund_spot(a, usd(12))
        balance, nav = a.position(m).wei, a.nav()
        under = leader.trade(a, m, Side.BUY, 11, pct=-1.5, wait=False)
        run.expect(a.position(m).wei == balance, "the IOC under the bid filled nothing")
        joined = usd(under.joined_usd)
        run.expect(
            abs(a.nav() - nav - joined) <= usd(0.01),
            "the NAV is unchanged" + (" but for the token balance that joined it" if joined else ""),
            Usd(a.nav() - nav),
        )

    def markets_a_loop(self) -> None:
        moves.every_market(self.run, self.a, self.markets_a, band_edge_on=self.first_spot_a())

    def gtc(self) -> None:
        run, a, leader, m = self.run, self.a, self.leader, self.first_spot_a()
        leader.fund_spot(a, usd(12))
        resting = leader.rest(a, m, Side.BUY, 11, run.next_cloid())
        run.expect(m.coin in a.resting(), "the order rests on HyperCore", a.resting())
        run.expect(
            a.position(m).hold >= 0 and a.spot_usdc_on_hold() > 0, "the spot USDC on hold is the resting buy's", Usd(a.spot_usdc_on_hold())
        )
        run.expect(a.active_market(m).resting == 1, "the market counts one resting order")
        leader.cancel(a, m, resting.order.cloid)
        run.expect(a.active_market(m).resting == 1, "a cancel before 30 blocks and 30 s keeps the order counted")
        run.expect(a.wait_until_gone(m), "HyperCore cancelled it all the same", a.resting())
        a.wait_for_cancel_floors(resting.order.cloid)
        leader.cancel(a, m, resting.order.cloid)
        run.expect(a.active_market(m).resting == 0, "the second cancel releases it")
        run.expect(a.spot_usdc_on_hold() == 0, "no USDC on hold")

    def dust(self) -> None:
        run, a, leader, d1, m = self.run, self.a, self.leader, self.run.d1, self.first_spot_a()
        if a.balance_of(d1.address) == 0:
            run.note(f"D1 left vault A in an earlier attempt of this step (see {run.log.path.name} for its checks); nothing to do again")
            return
        if not 0 < a.holding(m).whole_lots_value < usd(10):  # a step run again finds the dust in place
            leader.fund_spot(a, usd(21))
            bought = leader.trade(a, m, Side.BUY, 19)
            run.expect(bought.filled, "bought about 19 USD", bought)
            sold = leader.trade(a, m, Side.SELL, 10.5)
            run.expect(sold.filled, "sold 10.5 USD of it", sold)
        h = a.holding(m)
        run.expect(
            0 < h.whole_lots_value < usd(10),
            "what is left is dust: its whole lots are under 10 USD",
            f"{Usd(h.value)}, whole lots {Usd(h.whole_lots_value)}",
        )
        unsellable = a.unsellable(self.markets_a)
        run.expect(
            abs(a.nav() - unsellable - a.priced_assets()) <= usd(0.05),
            "the withdrawal price leaves the dust out",
            f"NAV {Usd(a.nav())}, priced {Usd(a.priced_assets())}, unsellable {Usd(unsellable)}",
        )
        worth = a.worth(d1.address)
        payout = d1.withdraw(a, shares=a.balance_of(d1.address), settled_by=leader)
        # The close fee is on D1's part of the dust (a few cents); the free USDC covers the withdrawal, so no round goes
        # out for it and no round fee is paid.
        run.expect(
            a.balance_of(d1.address) == 0 and payout.done and abs(payout.received - worth) <= worth // 500 + 1,
            "D1 left whole, paid what the exit price said less the close fee on its part of the dust",
            f"{Usd(payout.received)} of {Usd(worth)}, fee {Usd(payout.fees)}",
        )
        run.expect(
            not payout.rounds and payout.round_fees == 0,
            "no closing round, no round fee: the free USDC covered it",
            f"{payout.calls} call(s)",
        )
        # The dust is bought up to a saleable balance and sold, so the run does not leave it behind.
        moves.sell_back(run, a, m)
        run.expect(a.position(m).lots == 0, "the dust was bought up and sold with the rest", Usd(a.token_value(m)))

    def stop_a(self) -> None:
        run, pricer = self.run, self.run.platform.pricer
        traded = [m for m in moves.test_tokens(run, self.markets_a) if run.record.market_done(m.name)]
        closable = [m for m in traded if rules.stop_closes(pricer.prices(m).book, pricer.prices(m).oracle)]
        if left := [m.name for m in traded if m not in closable]:
            run.note(f"not held at the stop, the book is more than {rules.STOP_TOKEN_OFF_ORACLE_BPS} bps off its oracle: {', '.join(left)}")
        moves.stop_with_positions_and_distribute(run, "A", self.a, [self.first_hip3_a, *closable[:2]])

    # ---- vault B

    def create_b(self) -> None:
        markets = self.markets_b
        plan = rules.draft_plan(markets, len(markets), 1, referral=False)
        moves.create_test_vault(self.run, "B", test_vault("system withdrawals", "SYSWDR", markets, lockup=LOCKUP_B), SEED, None, plan)

    def deposits_b(self) -> None:
        run, b, leader, d1, d2 = self.run, self.b, self.leader, self.run.d1, self.run.d2
        chain, router, fee_router = run.platform.chain, run.platform.referrals, run.fee_router
        leader.fund(d1, usd(100), 0)  # vault A paid D1 and D2 back a little less than they put in (fees, the dust left out)
        leader.fund(d2, usd(40), 0)
        minimum = run.platform.factory.tunables().min_withdrawal
        refused = d1.deposit_refused(b, minimum - 1)
        run.expect("BelowMinimum" in refused, f"a deposit under the minimum withdrawal ({Usd(minimum)}) reverts BelowMinimum", refused[:60])
        platform_usdc = fee_router.usdc()
        d1.deposit(b, usd(100))
        locked = b.locked_until(d1.address) - chain.time()
        run.expect(0 < locked <= LOCKUP_B, f"D1's shares are locked for {LOCKUP_B} s from the deposit", f"{locked} s left")
        run.expect("SharesLocked" in d1.withdraw_refused(b, usd(10)), "a withdrawal within the lock-up reverts SharesLocked")
        run.expect(fee_router.usdc() - platform_usdc == usd(100) * b.platform_entry_fee_ppm() // 10**6, "the platform got D1's entry fee")
        d2.deposit(b, usd(40))
        run.expect(router.referrer_of(d2.address).lower() == run.referrer.address.lower(), "D2 is still referred by R (no code needed)")
        chain.wait_blocks(run.platform.factory.tunables().core_credit_blocks + 1)
        run.expect("SharesLocked" in d2.withdraw_refused(b, usd(10)), "after coreCreditBlocks the lock-up still holds")
        b.wait_for_unlock(d2.address)
        run.expect(d2.withdraw_refused(b, usd(10)) == "", "after the lock-up the withdrawal passes")
        payout = d2.withdraw(b, usd(10), settled_by=run.referrer)
        run.expect(
            abs(payout.received - usd(10)) < usd(0.01)
            and payout.done
            and payout.fees == 0
            and payout.round_fees == 0
            and not payout.rounds,
            "after the lock-up D2 takes 10 USDC out: no close fee, no round fee and no closing round without positions",
            str(payout),
        )

    def position(self) -> None:
        run, b, leader = self.run, self.b, self.leader
        hype_perp, btc = self.perp["HYPE"], self.perp["BTC"]
        fill = leader.trade(b, hype_perp, Side.SELL, SHORT_USD)
        run.expect(fill.filled and b.position(hype_perp).size == -fill.size, "the short filled whole", b.position(hype_perp))
        fill = leader.trade(b, btc, Side.BUY, BTC_LONG_USD)
        run.expect(fill.filled and b.position(btc).size == fill.size, "the BTC long filled whole", b.position(btc))
        lev = {m.name: b.leverage(m) for m in (hype_perp, btc)}
        run.say(
            f"  HyperCore margins the perps at {lev}: locked {Usd(b.locked(self.markets_b))} of a {Usd(b.core_value(self.markets_b))} account, "
            f"free {Usd(b.free_cash())}"
        )
        token = self.lock_token()
        left = moves.lock_free_cash(run, b, token, FREE_KEEP)
        run.expect(
            usd(10) < left < D1_CLOSE - usd(3),
            f"the vault's free cash is under the next withdrawal ({Usd(D1_CLOSE)}): it will need a closing round",
            Usd(left),
        )
        run.vault_record("B").lock_token = token.name

    def _short_of_cash(self, amount: int) -> None:
        left = moves.lock_free_cash(self.run, self.b, self.lock_token(), usd(3))
        self.run.expect(left < amount - usd(3), "the vault's free cash is under the withdrawal: a closing round will be due", Usd(left))

    def withdraw_close(self) -> None:
        run, b, d1 = self.run, self.b, self.run.d1
        pre, before = queue_before(b, self.markets_b), self.held_lots(b)
        free = pre.cash + pre.core_free
        run.expect(
            free < D1_CLOSE - usd(3),
            "the vault's free cash is under the withdrawal: a closing round will be due",
            f"free {Usd(free)}, locked shares {Shares(pre.locked_shares)}",
        )
        request = d1.request_withdrawal(b, D1_CLOSE)
        run.expect(
            request.sent_round and not request.paid_at_once,
            "the request's call sent a closing round (the queue is short) and could not pay it whole",
            f"{request.rounds[0]}" if request.rounds else "no round",
        )
        w = b.withdrawal(request.id)
        run.expect(
            b.locked_shares() == w.unpaid > 0
            and b.queued() == [w]
            and abs(b.need() - shares_value(w.unpaid, b.quote().withdrawal)) <= rules.payment_room(b.need(), False),
            "the shares wait in the queue: need = lockedShares × P_out",
            f"{Shares(b.locked_shares())}, need {Usd(b.need())}",
        )
        payout = d1.settle(b, [request], settled_by=run.referrer)[0]
        later = [p for p in payout.payments if p.block > request.receipt.block]
        run.expect(
            payout.done and len(payout.payments) >= 2 and len(later) >= 1,
            "D1 was paid in parts as the cash came (the USDC asked from HyperCore lands a block later; the round's proceeds the call after)",
            f"{len(payout.payments)} payment(s) in blocks {[p.block for p in payout.payments]}, the request in {request.receipt.block}",
        )
        run.expect(
            rules.round_fee_after_round_only(payout.payments, request.receipt.block, request.payments),
            "every part paid after the round pays the round fee; a part paid in the request's own call (before its round) pays none",
            f"round fees {[str(Usd(p.round_fee)) for p in payout.payments]}",
        )
        round_check(run, b, self.markets_b, payout.rounds, before, expected_round(run, b, self.markets_b, request, pre))
        run.expect(b.locked_shares() == 0 and not b.queued() and b.need() == 0, "nothing waits in the queue any more")
        self.record_payout("withdrawClose", payout)

    def two_leavers(self) -> None:
        run, b, d1, d2 = self.run, self.b, self.run.d1, self.run.d2
        pre = queue_before(b, self.markets_b)
        shares2 = b.shares_for(D2_LEAVE)  # read before D1's request, so that D2's is mined right after it
        first = d1.request_withdrawal(b, D1_LEAVE)
        second = d2.request_withdrawal(b, shares=shares2)
        w1, w2 = b.withdrawal(first.id), b.withdrawal(second.id)
        run.expect(
            second.id == first.id + 1
            and w2.shares == second.shares
            and w2.requested_block == second.receipt.block
            and b.locked_shares() == w1.unpaid + w2.unpaid
            and (w1.paid or b.pay_head() == first.id),
            "D2's request was accepted at once: its shares locked behind D1's, the queue's head still D1's",
            f"locked {Shares(w1.unpaid)} (D1) + {Shares(w2.unpaid)} (D2), head {b.pay_head()}",
        )
        paid_d1 = [p for p in b.payments_of(second.receipt) if p.id == first.id]
        run.note(
            f"D1's call {'sent a closing round' if first.sent_round else 'sent no round'} (free cash before: {Usd(pre.cash + pre.core_free)}); D2's call "
            f"{'sent one too' if second.sent_round else 'sent none: within the credit window of the last one, or nothing short'}"
            + (f"; D2's call paid D1 {Usd(sum(p.assets for p in paid_d1))} from the cash that had landed" if paid_d1 else "")
        )
        if not w1.paid:
            refused = self.leader.order_refused(b, self.leader.order(b, self.perp["HYPE"], Side.SELL, 12))
            run.note(
                "an opening order on HYPE while the queue is owed: "
                + (f"refused ({refused[:40]})" if refused else "accepted (the free USDC covers the queue)")
            )
        p1, p2 = d1.settle(b, [first, second], settled_by=run.referrer)
        run.expect(
            p1.done and p2.done,
            "both paid whole, every part at the exit price of its paying call less the two fees",
            f"D1 {Usd(p1.received)} in {len(p1.payments)} payment(s); D2 {Usd(p2.received)} in {len(p2.payments)}",
        )
        run.expect(
            rules.first_in_first_out(p1.payments, p2.payments),
            "FIFO: D1's last payment came before D2's first (an earlier block, or earlier in the same block)",
            f"blocks {p1.last.block} and {p2.payments[0].block}",
        )
        run.note(f"{len(p2.rounds)} closing round(s) in all: " + "; ".join(f"block {r.block} {r.share * 100:.3f}%" for r in p2.rounds))
        run.expect(b.locked_shares() == 0 and not b.queued(), "nothing waits in the queue any more")
        self.record_payout("twoLeavers.D1", p1)
        self.record_payout("twoLeavers.D2", p2)

    def round_size(self) -> None:
        run, b = self.run, self.b
        self._short_of_cash(D1_ROUND)
        pre, before = queue_before(b, self.markets_b), self.held_lots(b)
        request = run.d1.request_withdrawal(b, D1_ROUND)
        run.expect(request.sent_round, "the request's call sent a closing round", f"{request.rounds[0]}" if request.rounds else "no round")
        payout = run.d1.settle(b, [request], settled_by=run.referrer)[0]
        run.expect(payout.done, "paid whole, every part at its paying call's price", str(payout))
        round_check(run, b, self.markets_b, payout.rounds, before, expected_round(run, b, self.markets_b, request, pre))
        self.record_payout("roundSize", payout)

    def leader_reduce(self) -> None:
        run, b, leader, hype_perp = self.run, self.b, self.leader, self.perp["HYPE"]
        self._short_of_cash(D1_REDUCE)
        short_before = abs(b.position(hype_perp).size)
        request = run.d1.request_withdrawal(b, D1_REDUCE)
        run.expect(request.sent_round, "the request's call sent a closing round", f"{request.rounds[0]}" if request.rounds else "no round")
        # The leader keeps trading while the round's closes land: a closing order is never refused for the queue
        # (QueueOwed is for opening orders), and no market is held for a round.
        cut = leader.order(b, hype_perp, Side.BUY, 12, reduce_only=True)
        refused = leader.order_refused(b, cut)
        run.expect(refused == "", "a reduce-only order on HYPE is accepted while the round is out on it", refused[:60] or "accepted")
        fill = leader.place(b, cut)
        run.expect(fill.filled, "the reduce-only order on HYPE went through and filled", fill)
        refused = leader.order_refused(b, leader.order(b, self.perp["ETH"], Side.BUY, 12))
        run.expect(
            refused == "" or "QueueOwed" in refused,
            "an opening order on another market passes, or is refused QueueOwed while the queue's USDC is on its way",
            refused[:60] or "passes",
        )
        payout = run.d1.settle(b, [request], settled_by=run.referrer)[0]
        run.expect(payout.done, "D1 was paid whole at the price of each paying call, whatever the leader did meanwhile", str(payout))
        closed = short_before - abs(b.position(hype_perp).size)
        run.expect(
            closed >= fill.size - coins(1, hype_perp.sz_decimals) * 1.5,
            "the short fell by the leader's own close at least (plus the round's slice)",
            f"{closed:g} HYPE; the leader closed {fill.size:g}",
        )
        run.expect(b.locked_shares() == 0, "nothing waits in the queue any more")
        self.record_payout("leaderReduce", payout)

    def free_cash(self) -> None:
        run, b, leader = self.run, self.b, self.leader
        token = self.lock_token()
        # Cash for the queue the leader's way: sell a little of the token, move the spot USDC to the perp account and
        # withdrawFromCore it to HyperEVM (a block later each).
        sold = leader.sell_lots(b, token, run.platform.pricer.lots_for(token, 14))
        run.expect(sold.filled, f"{token.name}: sold about 14 USD of it for the cash", sold)
        run.expect(poll(lambda: b.spot_usdc() >= BRING + usd(1)), "the sale's USDC is on the spot account", Usd(b.spot_usdc()))
        leader.spot_to_perp(b, keep=usd(0.5))
        run.expect(poll(lambda: b.withdrawable() >= BRING), "the USDC is free perp margin", Usd(b.withdrawable()))
        cash = leader.bring_cash(b, BRING)
        run.expect(
            cash >= BRING and b.locked_shares() == 0,
            f"the leader brought {Usd(BRING)} to HyperEVM: the vault's cash covers the next withdrawal, nothing is queued",
            Usd(cash),
        )
        request = run.d1.request_withdrawal(b, D1_FREE)
        run.expect(
            request.paid_at_once and not request.sent_round,
            "paid whole in the request's own call from the free cash; no closing round",
            f"{Usd(request.paid_in_call)} in {len(request.payments)} payment(s)",
        )
        payout = run.d1.settle(b, [request], settled_by=run.referrer)[0]
        p = payout.last
        run.expect(payout.calls == 0 and len(payout.payments) == 1 and p.done, "one payment, no processWithdrawal call", str(payout))
        run.expect(
            p.fee > 0 and p.round_fee == 0,
            "the platform's close fee only (positions are open): no round fee, no round went out at or after the request",
            f"fee {Usd(p.fee)}, round fee {Usd(p.round_fee)}",
        )
        run.expect(
            p.assets >= request.min_assets,
            "minAssets respected (it applies to a request paid whole in its own call)",
            f"{Usd(p.assets)} for a floor of {Usd(request.min_assets)}",
        )
        run.expect(b.cash() < BRING, "the payment came out of the cash the leader brought", Usd(b.cash()))
        self.record_payout("freeCash", payout)

    def full_exit(self) -> None:
        run, b, d1 = self.run, self.b, self.run.d1
        if b.balance_of(d1.address) == 0:
            run.note(f"D1 left vault B in an earlier attempt of this step (see {run.log.path.name} for its checks); nothing to do again")
            return
        worth = b.worth(d1.address)
        payout = d1.withdraw(b, shares=b.balance_of(d1.address), settled_by=run.referrer)
        run.expect(b.balance_of(d1.address) == 0, "D1 has no shares left")
        run.expect(
            payout.done and rules.full_exit_paid(payout.received, worth),
            "paid its shares at the exit price of the paying call(s) less the two fees (within 3% of the estimate at the request: the rounds' "
            "costs are everyone's pro rata)",
            f"{Usd(payout.received)} of {Usd(worth)}, fees {Usd(payout.fees)}, round fees {Usd(payout.round_fees)}",
        )
        run.note(f"{len(payout.rounds)} closing round(s): " + ("; ".join(str(r) for r in payout.rounds) or "the free cash covered it"))
        self.record_payout("fullExit", payout)

    def markets_b_loop(self) -> None:
        run, b, leader = self.run, self.b, self.leader
        # The position step parked the vault's free cash in the lock token so the withdrawals needed rounds; sell it back
        # first and move the USDC to the perp account, where the market loop takes its margin and its spot buys from.
        token = self.lock_token()
        lots = self.held_lots(b).get(token.name, 0)
        if lots > 0:
            fills = moves.sell_back(run, b, token)
            run.expect(
                bool(fills) and fills[-1].filled,
                f"{token.name}: the vault's {lots} lots sold back to USDC for the market loop",
                fills[-1] if fills else "",
            )
            run.expect(poll(lambda: b.spot_usdc() > usd(5)), "the sale's USDC is on the spot account", Usd(b.spot_usdc()))
        if b.spot_usdc() > usd(1):
            leader.spot_to_perp(b, keep=usd(0.5))
            run.expect(poll(lambda: b.withdrawable() > usd(20)), "the USDC is free perp margin", Usd(b.withdrawable()))
        moves.every_market(run, b, self.markets_b)

    def stop_b(self) -> None:
        moves.stop_with_positions_and_distribute(self.run, "B", self.b, [self.perp["BTC"], self.perp["ETH"], self.perp["SOL"]])

    def closeout(self) -> None:
        run, leader = self.run, self.leader
        run.referrer.claim_referral_balances()
        helpers = (run.d1, run.d2, run.referrer)
        for p in helpers:
            p.send_everything_to(leader)
        end = leader.balances()
        run.record.meta.end = Holdings(end.usdc, end.hype)
        start = run.record.meta.start or run.record.meta.end
        run.say(
            f"  W1 ends with {Usd(end.usdc)} and {end.hype / 1e18:.6f} HYPE; the run cost {Usd(start.usdc - end.usdc)} and "
            f"{(start.hype - end.hype) / 1e18:.6f} HYPE"
        )
        run.expect(all(p.usdc() == 0 for p in helpers), "D1, D2 and R are empty")


def budget_of(run: Run) -> Budget:
    snapshot = MarketSnapshot.load(run.settings.markets_file)
    factory = run.platform.factory
    b = plan(
        MONEY,
        snapshot,
        factory.creation_fee(),
        factory.min_core_gas(),
        factory.tunables().taker_fee_bps,
        run.settings.skip,
        run.settings.max_lot_usd,
    )
    run.record.meta.budget = b.to_record()
    return b


def print_budget(run: Run) -> None:
    for line in lines(budget_of(run), MONEY):
        run.say(line)
