"""The VaultFactory: creating a vault, and the platform's settings every vault reads."""

from __future__ import annotations

from . import abi
from .chain import USDC, Account, Chain, Receipt, events
from .types import ReferralShares, Tunables, VaultParams

C = "VaultFactory"
NO_CODE = "0x" + "0" * 64


class Factory:
    def __init__(self, chain: Chain, address: str) -> None:
        self.chain, self.address = chain, address

    def _get(self, name: str, *args: object) -> int:
        return self.chain.get(self.address, abi.signature(C, name, len(args)), *args)

    def creation_fee(self) -> int:
        """HYPE (wei) a creation costs, kept by the platform."""
        return self._get("creationFee")

    def min_core_gas(self) -> int:
        """HYPE (wei) a new vault must get for its HyperCore gas."""
        return self._get("minCoreGas")

    def creation_cost(self) -> int:
        """HYPE to send with `createVault`: the fee plus the minimum HyperCore gas."""
        return self.creation_fee() + self.min_core_gas()

    def creation_paused(self) -> bool:
        return bool(self._get("creationPaused"))

    def is_vault(self, address: str) -> bool:
        return bool(self._get("isVault", address))

    def vault_count(self) -> int:
        return self._get("vaultCount")

    def tunables(self) -> Tunables:
        w = self.chain.call(self.address, abi.signature(C, "tunables"))
        return Tunables(*w[:6])

    def close_bps(self, asset: int) -> int:
        """The closing band of a market (`closeBps(asset)`): the owner's setting for it, else `tunables().close_bps`."""
        return self._get("closeBps", asset)

    def referral_shares(self) -> ReferralShares:
        w = self.chain.call(self.address, abi.signature(C, "referralShares"))
        return ReferralShares(*w[:4])

    def spot_markets(self) -> list[int]:
        """Every spot index ever allowed."""
        w = self.chain.call(self.address, abi.signature(C, "spotMarkets"))
        return w[2:2 + w[1]]

    def hip3_dexes(self) -> list[int]:
        w = self.chain.call(self.address, abi.signature(C, "hip3Dexes"))
        return w[2:2 + w[1]]

    def spot_allowed(self, spot_index: int) -> bool:
        return self._get("spotOracle", spot_index) != 0

    def hip3_allowed(self, dex: int) -> bool:
        return bool(self._get("hip3Dex", dex))

    def create_vault(self, by: Account, params: VaultParams, seed: int, code: str | None = None) -> tuple[str, Receipt]:
        """Approves the seed and creates the vault (with a referral code key if given). Returns (vault, receipt)."""
        self.chain.send(by, USDC, "approve(address,uint256)", self.address, seed)
        receipt = self.chain.send(by, self.address, abi.signature(C, "createVault", 3), params.as_tuple(), seed, code or NO_CODE,
                                  value=self.creation_cost())
        vault = events(receipt, C, "VaultCreated", self.address)[0]["vault"]
        return str(vault), receipt
