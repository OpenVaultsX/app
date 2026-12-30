"""The platform's addresses from `contracts/deployments/<chain>.json` and `modules/<chain>.json`."""

from __future__ import annotations

import json
import os
from dataclasses import dataclass

from .abi import CONTRACTS


@dataclass(frozen=True)
class Deployments:
    """The deployed platform: factory, implementation, routers, registry, start block; the modules by name."""

    chain_id: int
    factory: str
    implementation: str
    fee_router: str
    referral_router: str
    profile_registry: str
    account_factory: str
    start_block: int
    modules: dict[str, str]

    @classmethod
    def load(cls, path: str | None = None, chain_id: int = 999) -> "Deployments":
        """`contracts/deployments/<chain_id>.json` (or `path`, or the file OPENVAULTS_DEPLOYMENT names: a deploy not
        committed yet), with `modules/<chain_id>.json` beside it if present."""
        path = path or os.environ.get("OPENVAULTS_DEPLOYMENT") or os.path.join(CONTRACTS, "deployments", f"{chain_id}.json")
        if not os.path.exists(path):
            raise FileNotFoundError(f"no deployments file at {path}: run the deploy (docs/DEPLOY.md) or point OPENVAULTS_DEPLOYMENT at it")
        with open(path) as f:
            d = json.load(f)
        modules_path = os.path.join(os.path.dirname(path), "modules", os.path.basename(path))
        modules: dict[str, str] = {}
        if os.path.exists(modules_path):
            with open(modules_path) as f:
                modules = json.load(f).get("modules", {})
        return cls(d["chainId"], d["factory"], d["implementation"], d["feeRouter"], d["referralRouter"], d["profileRegistry"],
                   d.get("accountFactory", ""), d.get("startBlock", 0), modules)
