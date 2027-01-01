"""The platform's contracts other than the vaults: the VaultFactory, the ReferralRouter and the VaultProfileRegistry."""

from __future__ import annotations

from collections.abc import Mapping

from .abi import address_of
from .chain import Account, Chain
from .model import ReferralShares, Tunables, VaultParams
from .rpc import Receipt

NO_CODE = "0x" + "0" * 64


class Contract:
    """A deployed contract by name and address; `_get` and `_send` find the function's signature in its ABI."""

    NAME = ""

    def __init__(self, chain: Chain, address: str) -> None:
        self.chain, self.address = chain, address

    def _sig(self, name: str, nargs: int | None) -> str:
        return self.chain.abi.signature(self.NAME, name, nargs)

    def _words(self, name: str, *args: object) -> list[int]:
        return self.chain.call(self.address, self._sig(name, len(args)), *args)

    def _get(self, name: str, *args: object) -> int:
        return self._words(name, *args)[0]

    def _send(self, by: Account, name: str, *args: object, value: int = 0) -> Receipt:
        return self.chain.send(by, self.address, self._sig(name, len(args)), *args, value=value)


class Factory(Contract):
    NAME = "VaultFactory"

    def creation_fee(self) -> int:
        """HYPE (wei) a creation costs, kept by the platform."""
        return self._get("creationFee")

    def min_core_gas(self) -> int:
        """HYPE (wei) a new vault must get for its HyperCore gas: the run sends exactly this, no more."""
        return self._get("minCoreGas")

    def creation_cost(self) -> int:
        return self.creation_fee() + self.min_core_gas()

    def creation_paused(self) -> bool:
        return bool(self._get("creationPaused"))

    def tunables(self) -> Tunables:
        return Tunables(*self._words("tunables")[:6])

    def tunables_width(self) -> int:
        return len(self._words("tunables"))

    def close_bps(self, asset: int) -> int:
        """The closing band of a market (`closeBps(asset)`)."""
        return self._get("closeBps", asset)

    def referral_shares(self) -> ReferralShares:
        return ReferralShares(*self._words("referralShares")[:4])

    def create_vault(self, by: Account, params: VaultParams, seed: int, code: str | None) -> tuple[str, Receipt]:
        """Approves the seed and creates the vault (with a referral code key if given). Returns (vault, receipt)."""
        self.chain.approve_usdc(by, self.address, seed)
        receipt = self._send(by, "createVault", params.as_tuple(), seed, code or NO_CODE, value=self.creation_cost())
        created = self.chain.abi.events(receipt.logs, self.NAME, "VaultCreated", self.address)[0]
        return address_of(created["vault"]), receipt


def code_key(code: str) -> str:
    """The bytes32 key of a referral code: its lower-case ASCII, left-aligned."""
    return "0x" + code.lower().encode().hex().ljust(64, "0")


def code_of_key(key: str) -> str:
    return bytes.fromhex(key[2:]).rstrip(b"\0").decode()


class ReferralRouter(Contract):
    NAME = "ReferralRouter"

    def register(self, by: Account, code: str) -> str:
        """Registers `code` for `by`; returns its key."""
        self._send(by, "register", code)
        return code_key(code)

    def code_of(self, owner: str) -> str | None:
        k = self._get("codeOf", owner)
        return code_of_key(f"0x{k:064x}") if k else None

    def code_owner(self, key: str) -> str:
        return address_of(self._get("codeOwner", key))

    def referrer_of(self, user: str) -> str:
        """The user's active referrer (the zero address for none)."""
        return address_of(self._get("referrerOf", user))

    def binding_ends(self, user: str) -> int:
        return self._words("referralOf", user)[1]

    def discount_ends(self, user: str) -> int:
        return self._words("referralOf", user)[2]

    def usdc_balance(self, owner: str) -> int:
        return self._get("usdcBalance", owner)

    def hype_balance(self, owner: str) -> int:
        return self._get("hypeBalance", owner)

    def is_factory(self, factory: str) -> bool:
        return bool(self._get("isFactory", factory))

    def claim(self, by: Account) -> Receipt:
        return self._send(by, "claim", by.address)


def profile_key(name: str) -> str:
    """The bytes32 key of a profile field (`name`, `headline`, …)."""
    return "0x" + name.encode().hex().ljust(64, "0")


class ProfileRegistry(Contract):
    NAME = "VaultProfileRegistry"

    def is_factory(self, factory: str) -> bool:
        return bool(self._get("isFactory", factory))

    def set(self, by: Account, vault: str, fields: Mapping[str, str]) -> Receipt:
        """Sets the given fields of `vault`'s profile (the leader only)."""
        entries = "[" + ",".join(f"({profile_key(k)},0x{v.encode().hex() or '00'})" for k, v in fields.items()) + "]"
        return self._send(by, "set", vault, entries)

    def get(self, vault: str, field: str) -> str:
        """The value of one field ("" when unset): an ABI-encoded string."""
        w = self._words("get", vault, profile_key(field))
        size = w[1]
        data = b"".join(x.to_bytes(32, "big") for x in w[2:])
        return data[:size].decode(errors="replace")
