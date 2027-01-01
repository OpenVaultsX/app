"""What W1 needs on HyperEVM and what the run spends for good, from the live factory and the snapshot's prices."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass

from . import dust
from .markets import MarketSnapshot
from .model import HYPE_TOKEN, Role
from .record import BudgetRecord, BudgetRow
from .units import HYPE, to_hype, to_usd

# Orders sent, USD: each test token bought and sold back (11 + 11), the three HIP-3 perps the same, BTC, ETH and SOL
# opened and closed (12 + 12), the dust step's four orders (19 + 10.5 + 11 + 20), vault B's positions (the HYPE short
# 120, the BTC long 12, about 190 of a spot token so that the withdrawals are short of cash), the closing rounds (what
# the queue is short of plus 0.5%, with slices under 10 USD grown to it: about 140), the leader's own reduce-only order
# (12) and the 14 USD sale that brings cash for the freeCash step, the stops (A: a HIP-3 long and two tokens, 34; B:
# three longs, 36, and what is left of B's positions, about 130).
FIXED_TURNOVER = 3 * 22 + 3 * 24 + 60 + 322 + 140 + 12 + 14 + 34 + 34 + 36 + 130


@dataclass(frozen=True)
class Money:
    """What W1 gives the others up front (USDC, HYPE for gas), the seed and the reserve W1 keeps."""

    give: Mapping[Role, tuple[int, int]]
    seed: int
    reserve_usdc: int
    reserve_hype: int
    close_fee_bps: int


@dataclass(frozen=True)
class Budget:
    need_usdc: int
    need_hype: int
    hype_usd: float
    creation_fee: int
    core_gas: int
    spent: tuple[BudgetRow, ...]

    @property
    def total_spent(self) -> float:
        return sum(r.usd for r in self.spent)

    def to_record(self) -> BudgetRecord:
        return BudgetRecord(
            to_usd(self.need_usdc),
            to_hype(self.need_hype),
            self.hype_usd,
            tuple(BudgetRow(r.what, r.how, round(r.usd, 2)) for r in self.spent),
        )


def plan(
    money: Money,
    snapshot: MarketSnapshot,
    creation_fee: int,
    core_gas: int,
    taker_bps: int,
    skip: frozenset[str],
    max_lot_usd: float = dust.MAX_TEST_LOT_USD,
) -> Budget:
    hype_usd = snapshot.hype_usd
    give_usdc, give_hype = sum(u for u, _ in money.give.values()), sum(h for _, h in money.give.values())
    creation, gas = 2 * (creation_fee + core_gas), HYPE // 50
    tokens = [s for s in snapshot.spots if s.pair not in skip and s.token != HYPE_TOKEN and dust.is_test_token(s.lot_usd, max_lot_usd)]
    remainders = sum(s.lot_usd for s in tokens)
    turnover = len(tokens) * 22 + FIXED_TURNOVER
    fee_hype = to_hype(creation_fee)
    rows = (
        BudgetRow("HyperCore's fee for a new account", "two vaults, 1 USD each", 2.0),
        BudgetRow(
            "HYPE that stays on the vaults' HyperCore accounts",
            f"2 × ({to_hype(core_gas):g} HYPE, the factory's minimum, less the account fee)",
            2 * (to_hype(core_gas) * hype_usd - 1),
        ),
        BudgetRow("creation fees", f"2 × {fee_hype:g} HYPE, 75% to the platform (R's 25% comes back)", 2 * fee_hype * hype_usd * 0.75),
        BudgetRow(
            "spot remainders under one lot",
            f"at most one lot of each of {len(tokens)} test tokens (one lot under {max_lot_usd} USD)",
            remainders,
        ),
        BudgetRow(
            "trading fees and spread",
            f"about {turnover:.0f} USD of orders at about 0.2% (the taker fee is 4.5 bps; the spread and the closing bands the rest)",
            turnover * 0.002,
        ),
        BudgetRow(
            "platform close fees",
            f"{money.close_fee_bps} bps of the leavers' part of the positions at each payment, about 150 USD of slices, to the FeeRouter",
            150 * money.close_fee_bps / 10_000,
        ),
        BudgetRow(
            "round fees",
            f"{taker_bps} bps taker on the slices paid after a closing round, times the stayers' part: a few cents, "
            "kept by the vault, so W1 gets them back at the distribution",
            0.0,
        ),
        BudgetRow("platform fees", "entry fees on D1's deposits, the trading fee's platform part", 0.05),
        BudgetRow(
            "gas",
            "about 260 transactions, 0.1 gwei (two or three processWithdrawal calls per withdrawal that needs a closing round)",
            160e6 * 0.1e-9 * hype_usd,
        ),
        BudgetRow(
            "price moves",
            "about 320 USD of positions in vault B open for some ten minutes; the stops' 36 USD for a minute; a leaver's "
            "queued shares bear the moves until paid, as any holder's",
            0.0,
        ),
    )
    return Budget(
        money.seed + give_usdc + money.reserve_usdc, creation + give_hype + gas + money.reserve_hype, hype_usd, creation_fee, core_gas, rows
    )


def lines(b: Budget, money: Money) -> list[str]:
    """The money table as the log prints it."""
    give = money.give
    total = to_usd(b.need_usdc) + to_hype(b.need_hype) * b.hype_usd
    out = [
        f"\nW1 needs on HyperEVM: {to_usd(b.need_usdc):.0f} USDC and {to_hype(b.need_hype):.3f} HYPE (about {total:.0f} USD at HYPE {b.hype_usd:.2f}).",
        f"  seed {to_usd(money.seed):.0f} (twice, the second time with the first one back), D1 {to_usd(give[Role.D1][0]):.0f}, "
        f"D2 {to_usd(give[Role.D2][0]):.0f}, reserve {to_usd(money.reserve_usdc):.0f} USDC;",
        f"  HYPE: creation {to_hype(2 * (b.creation_fee + b.core_gas)):.4f} (fee {to_hype(b.creation_fee):g} + HyperCore gas {to_hype(b.core_gas):g}, "
        f"twice), gas for D1, D2, R {to_hype(sum(h for _, h in give.values())):.2f}, W1's gas 0.02, reserve {to_hype(money.reserve_hype):.2f}",
        f"\nSpent for good, about {b.total_spent:.1f} USD:",
    ]
    out += [f"  {r.usd:6.2f}  {r.what}: {r.how}" for r in b.spent]
    return out + ["  The rest comes back to W1 at the close-out."]
