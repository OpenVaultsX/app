"""The VaultProfileRegistry: a vault's public profile, written by its leader."""

from __future__ import annotations

from . import abi
from .chain import Account, Chain, Receipt, cast

C = "VaultProfileRegistry"


def profile_key(name: str) -> str:
    """The bytes32 key of a profile field (`name`, `headline`, `pitch`, `link.x`, …)."""
    return "0x" + name.encode().hex().ljust(64, "0")


class ProfileRegistry:
    def __init__(self, chain: Chain, address: str) -> None:
        self.chain, self.address = chain, address

    def is_factory(self, factory: str) -> bool:
        return bool(self.chain.get(self.address, abi.signature(C, "isFactory"), factory))

    def set(self, by: Account, vault: str, fields: dict[str, str]) -> Receipt:
        """Sets the given fields of `vault`'s profile (the leader only); an empty value removes a field."""
        entries = "[" + ",".join(f"({profile_key(k)},0x{v.encode().hex() or '00'})" for k, v in fields.items()) + "]"
        return self.chain.send(by, self.address, abi.signature(C, "set"), vault, entries)

    def get(self, vault: str, field: str) -> str:
        """The value of one field ("" when unset)."""
        data = cast("calldata", abi.signature(C, "get"), vault, profile_key(field))
        raw = str(self.chain.rpc("eth_call", {"to": self.address, "data": data}, "latest"))[2:]
        size = int(raw[64:128], 16)
        return bytes.fromhex(raw[128:128 + 2 * size]).decode(errors="replace")
