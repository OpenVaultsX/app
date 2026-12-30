"""The ReferralRouter: codes, who referred whom, and what referrers are owed."""

from __future__ import annotations

from . import abi
from .chain import Account, Chain, Receipt

C = "ReferralRouter"


def key(code: str) -> str:
    """The bytes32 key of a code: its lower-case ASCII, left-aligned."""
    return "0x" + code.lower().encode().hex().ljust(64, "0")


def code_of_key(key_: str) -> str:
    return bytes.fromhex(key_[2:]).rstrip(b"\0").decode()


class ReferralRouter:
    def __init__(self, chain: Chain, address: str) -> None:
        self.chain, self.address = chain, address

    def _get(self, name: str, *args: object) -> int:
        return self.chain.get(self.address, abi.signature(C, name, len(args)), *args)

    def register(self, by: Account, code: str) -> str:
        """Registers `code` for `by`; returns its key."""
        self.chain.send(by, self.address, abi.signature(C, "register"), code)
        return key(code)

    def code_of(self, owner: str) -> str | None:
        """The code `owner` registered, or None."""
        k = self._get("codeOf", owner)
        return code_of_key(f"0x{k:064x}") if k else None

    def code_owner(self, key_: str) -> str:
        return f"0x{self._get('codeOwner', key_):040x}"

    def referrer_of(self, user: str) -> str:
        """The user's active referrer (the zero address for none)."""
        return f"0x{self._get('referrerOf', user):040x}"

    def referral_of(self, user: str) -> tuple[str, int, int]:
        """(referrer, binding ends, referee discount ends)."""
        w = self.chain.call(self.address, abi.signature(C, "referralOf"), user)
        return f"0x{w[0]:040x}", w[1], w[2]

    def usdc_balance(self, owner: str) -> int:
        return self._get("usdcBalance", owner)

    def hype_balance(self, owner: str) -> int:
        return self._get("hypeBalance", owner)

    def is_factory(self, factory: str) -> bool:
        return bool(self._get("isFactory", factory))

    def claim(self, by: Account, to: str | None = None) -> Receipt:
        """Sends everything `by` is owed to `to` (itself by default)."""
        return self.chain.send(by, self.address, abi.signature(C, "claim"), to or by.address)
