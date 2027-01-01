"""Every unit and decimal the harness converts, in one place.

USDC has 6 decimals on HyperEVM and 8 on HyperCore's spot account; shares and HYPE have 18; HyperCore prices and
sizes are 1e8 × the human number; a share price times a number of shares is USDC × 1e30. The precompiles give perp
prices with (6 − szDecimals) decimals and spot prices with (8 − szDecimals).
"""

from __future__ import annotations

USDC = 10**6
SHARE = 10**18
HYPE = 10**18
E8 = 10**8
BPS = 10_000
PRICE_SCALE = 10**30  # shares (1e18) × price (1e18 per USDC) / PRICE_SCALE = USDC (1e6)
CORE_USDC_PER_USDC = 100  # HyperCore's spot USDC has 8 decimals


def pow10(n: int) -> int:
    """10^n as an int (a power with a variable exponent is not typed as one)."""
    return int(10**n)


def usd(amount: float) -> int:
    """USDC (6 decimals) from a human amount."""
    return round(amount * USDC)


def to_usd(amount: int) -> float:
    return amount / USDC


def shares(amount: float) -> int:
    return round(amount * SHARE)


def to_shares(amount: int) -> float:
    return amount / SHARE


def hype(amount: float) -> int:
    """HYPE in wei from a human amount."""
    return round(amount * HYPE)


def to_hype(amount: int) -> float:
    return amount / HYPE


def shares_value(amount: int, price: int) -> int:
    """USDC (6 decimals) of `amount` shares at `price` (1e18 per USDC)."""
    return amount * price // PRICE_SCALE


def core_usdc(amount_e8: int) -> int:
    """HyperCore spot USDC (8 decimals) as HyperEVM USDC (6)."""
    return amount_e8 // CORE_USDC_PER_USDC


def perp_price_e8(raw: int, sz_decimals: int) -> int:
    """A perp's precompile price (6 − szDecimals decimals) as 1e8 × the human price."""
    return raw * pow10(2 + sz_decimals)


def spot_price_e8(raw: int, sz_decimals: int) -> int:
    """A spot pair's precompile price (8 − szDecimals decimals) as 1e8 × the human price."""
    return raw * pow10(sz_decimals)


def lots_value(lots: int, price_e8: int, sz_decimals: int) -> int:
    """USDC (6 decimals) of `lots` lots (10^-szDecimals of the coin each) at `price_e8`."""
    return lots * price_e8 // pow10(sz_decimals + 2)


def wei_value(wei: int, price_e8: int, wei_decimals: int) -> int:
    """USDC (6 decimals) of a spot balance in the token's wei units at `price_e8`."""
    return wei * price_e8 // pow10(wei_decimals + 2)


def wei_worth(usdc: int, price_e8: int, wei_decimals: int) -> int:
    """The least spot balance (wei units) worth `usdc` at `price_e8`, rounded up."""
    return ceil_div(usdc * pow10(wei_decimals + 2), price_e8)


def lots_worth(usdc: int, price_e8: int, sz_decimals: int) -> int:
    """The fewest lots worth `usdc` at `price_e8`, rounded up."""
    return ceil_div(usdc * pow10(sz_decimals + 2), price_e8)


def coins(lots: int, sz_decimals: int) -> float:
    """Lots as a number of coins."""
    return lots / pow10(sz_decimals)


def raw_price(price: float, decimals: int) -> int:
    """A human price with `decimals` decimals, as the precompiles give it (perps: 6 − szDecimals, spot: 8 − szDecimals)."""
    return round(price * pow10(decimals))


def notional(size_e8: int, price_e8: int) -> int:
    """USDC (6 decimals) of an order of `size_e8` at `price_e8`."""
    return size_e8 * price_e8 // 10**10


def ceil_div(a: int, b: int) -> int:
    return -(-a // b)


class Usd(int):
    """USDC with 6 decimals that prints as money."""

    def __str__(self) -> str:
        return f"{to_usd(self):.6f} USDC"


class Shares(int):
    def __str__(self) -> str:
        return f"{to_shares(self):.9f} shares"


class Hype(int):
    def __str__(self) -> str:
        return f"{to_hype(self):.6f} HYPE"


class Percent(float):
    def __str__(self) -> str:
        return f"{float(self):.3f}%"
