"""Units of the contracts, converted in one place: USDC has 6 decimals, shares and HYPE 18, HyperCore prices and
sizes 8 (1e8 × the human number). `usd(12.5)` is the integer the contracts take, `to_usd(x)` the number people read."""

from __future__ import annotations

U = 10**6
SHARE = 10**18
HYPE = 10**18
PX = 10**8
BPS = 10_000
PPM = 1_000_000


def usd(amount: float) -> int:
    """USDC with 6 decimals from a human amount."""
    return round(amount * U)


def to_usd(amount: int) -> float:
    return amount / U


def shares(amount: float) -> int:
    """Vault shares (18 decimals) from a human amount."""
    return round(amount * SHARE)


def to_shares(amount: int) -> float:
    return amount / SHARE


def hype(amount: float) -> int:
    """HYPE in wei from a human amount."""
    return round(amount * HYPE)


def to_hype(amount: int) -> float:
    return amount / HYPE


def px(price: float) -> int:
    """A HyperCore price (1e8 × human)."""
    return round(price * PX)


def to_px(price: int) -> float:
    return price / PX


class Usd(int):
    """USDC with 6 decimals that prints as money."""

    def __str__(self) -> str:
        return f"{to_usd(self):.6f} USDC"


class Shares(int):
    """Vault shares (18 decimals) that print as a number of shares."""

    def __str__(self) -> str:
        return f"{to_shares(self):.9f} shares"


class Hype(int):
    def __str__(self) -> str:
        return f"{to_hype(self):.6f} HYPE"


class Percent(float):
    def __str__(self) -> str:
        return f"{float(self):.3f}%"
