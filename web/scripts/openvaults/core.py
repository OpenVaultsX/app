"""HyperCore as HyperEVM sees it: the read precompiles (positions, balances, prices, margin) and the public info API
(open orders, fills)."""

from __future__ import annotations

import json
import urllib.request
from typing import Any

from .chain import Chain, ChainError, signed, word
from .types import ApiFill

MAINNET_INFO = "https://api.hyperliquid.xyz/info"
HYPE_TOKEN = 150
USDC_TOKEN = 0
_POSITION, _SPOT_BALANCE, _WITHDRAWABLE, _MARK, _ORACLE, _SPOT_PX, _MARGIN = 0x800, 0x801, 0x803, 0x806, 0x807, 0x808, 0x80F


def precompile(number: int, *args: int | str) -> tuple[str, str]:
    """(address, calldata) of a precompile read, for `Chain.read`."""
    return f"0x{number:040x}", "".join(word(a) for a in args)


class Core:
    """HyperCore reads for one chain. Prices come raw as the precompiles give them: perps with (6 - szDecimals)
    decimals, spot pairs with (8 - szDecimals)."""

    def __init__(self, chain: Chain, info_url: str = MAINNET_INFO) -> None:
        self.chain, self.info_url = chain, info_url

    def _one(self, number: int, *args: int | str, block: str = "latest") -> list[int]:
        got = self.chain.read([precompile(number, *args)], block)[0]
        if got is None:
            raise ChainError(f"precompile {number:#x} failed for {args}")
        return got

    def mark_px(self, perp: int, block: str = "latest") -> int:
        return self._one(_MARK, perp, block=block)[0]

    def oracle_px(self, perp: int, block: str = "latest") -> int:
        return self._one(_ORACLE, perp, block=block)[0]

    def spot_px(self, pair: int, block: str = "latest") -> int:
        return self._one(_SPOT_PX, pair, block=block)[0]

    def position(self, user: str, perp: int, block: str = "latest") -> int:
        """Signed size in lots."""
        return signed(self._one(_POSITION, user, perp, block=block)[0])

    def leverage(self, user: str, perp: int, block: str = "latest") -> int:
        """The leverage HyperCore margins `user`'s position on `perp` at (the position precompile's fourth word)."""
        return self._one(_POSITION, user, perp, block=block)[3]

    def spot_balance(self, user: str, token: int, block: str = "latest") -> tuple[int, int]:
        """(total, hold) in the token's wei units (USDC: 1e8)."""
        got = self._one(_SPOT_BALANCE, user, token, block=block)
        return got[0], got[1]

    def spot_usdc(self, user: str) -> int:
        """Spot USDC with 6 decimals."""
        return self.spot_balance(user, USDC_TOKEN)[0] // 100

    def withdrawable(self, user: str, block: str = "latest") -> int:
        """USDC (6 decimals) the perp account can send away now."""
        return self._one(_WITHDRAWABLE, user, block=block)[0]

    def margin_summary(self, dex: int, user: str, block: str = "latest") -> tuple[int, int, int]:
        """(account value, margin used, notional) of a perp dex, 6 decimals."""
        got = self._one(_MARGIN, dex, user, block=block)
        return signed(got[0]), got[1], got[2]

    # ---- the info API

    def info(self, **body: object) -> Any:
        request = urllib.request.Request(self.info_url, json.dumps(body).encode(), {"Content-Type": "application/json", "User-Agent": "curl/8"})
        with urllib.request.urlopen(request, timeout=20) as r:
            return json.load(r)

    def open_orders(self, user: str) -> dict[str, int]:
        """Resting orders by coin: HyperCore order id."""
        return {o["coin"]: o["oid"] for o in self.info(type="openOrders", user=user)}

    def best_prices(self, coin: str) -> tuple[float, float] | None:
        """(best bid, best ask) of `coin`'s book from the info API (`l2Book`), human prices; None when it cannot be
        read."""
        try:
            levels = self.info(type="l2Book", coin=coin)["levels"]
            return float(levels[0][0]["px"]), float(levels[1][0]["px"])
        except (OSError, ValueError, KeyError, TypeError, IndexError):
            return None

    def fills(self, user: str, coin: str | None = None, n: int = 2) -> list[ApiFill]:
        """The latest fills (on `coin` if given); empty where the API has none (the local model)."""
        try:
            got = self.info(type="userFills", user=user)
            rows = [f for f in got if coin is None or f["coin"] == coin][:n]
            return [ApiFill(f["coin"], f["side"], float(f["px"]), float(f["sz"]), float(f.get("fee", 0))) for f in rows]
        except (OSError, ValueError, KeyError, TypeError):
            return []
