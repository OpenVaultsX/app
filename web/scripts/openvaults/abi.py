"""The contracts' ABIs from the forge artifacts (`contracts/out`, after `forge build`): function signatures for
`cast calldata`, event topics, event decoding and error names. Nothing here is copied by hand."""

from __future__ import annotations

import functools
import json
import os
import subprocess

CONTRACTS = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../../contracts"))
OUT = os.path.join(CONTRACTS, "out")
# Every contract whose errors a call may surface.
KNOWN = ("OpenVault", "OpenVaultOps", "OpenVaultQueue", "OpenVaultStop", "OpenVaultHolders", "ReferralRouter", "VaultFactory",
         "VaultProfileRegistry", "FeeRouter", "CoreOrders", "CoreValuation")


def _check_built() -> None:
    if not os.path.isdir(os.path.join(OUT, "OpenVault.sol")):
        raise RuntimeError(f"no forge artifacts in {OUT}: run `forge build` in {CONTRACTS}")


@functools.lru_cache(maxsize=None)
def load(contract: str) -> tuple:
    """The ABI of `contract` as a tuple of items."""
    _check_built()
    with open(os.path.join(OUT, f"{contract}.sol", f"{contract}.json")) as f:
        return tuple(json.load(f)["abi"])


def _type(item: dict) -> str:
    t = item["type"]
    if t.startswith("tuple"):
        return "(" + ",".join(_type(c) for c in item["components"]) + ")" + t[5:]
    return t


def signature(contract: str, name: str, nargs: int | None = None) -> str:
    """`name(type,...)` of a function; `nargs` picks an overload by its number of arguments."""
    for item in load(contract):
        if item["type"] == "function" and item["name"] == name and (nargs is None or len(item["inputs"]) == nargs):
            return f"{name}({','.join(_type(i) for i in item['inputs'])})"
    raise KeyError(f"{contract}.{name} with {nargs} arguments")


def outputs(contract: str, name: str) -> list[str]:
    """The output types of a function."""
    for item in load(contract):
        if item["type"] == "function" and item["name"] == name:
            return [_type(o) for o in item["outputs"]]
    raise KeyError(f"{contract}.{name}")


def _event(contract: str, name: str) -> dict:
    for item in load(contract):
        if item["type"] == "event" and item["name"] == name:
            return item
    raise KeyError(f"{contract}.{name}")


@functools.lru_cache(maxsize=None)
def topic(contract: str, event: str) -> str:
    """The topic (keccak of the signature) of an event."""
    item = _event(contract, event)
    text = f"{event}({','.join(_type(i) for i in item['inputs'])})"
    return subprocess.run(["cast", "keccak", text], capture_output=True, text=True, check=True).stdout.strip()


def decode_event(contract: str, event: str, log: dict) -> dict:
    """The event's fields by name (static types only: the vaults' events are). Addresses come back as `0x…`."""
    item = _event(contract, event)
    topics, data = log["topics"][1:], log["data"][2:]
    words = [int(data[i:i + 64], 16) for i in range(0, len(data), 64)]
    out: dict = {}
    for i in item["inputs"]:
        raw = int(topics.pop(0), 16) if i["indexed"] else words.pop(0)
        out[i["name"]] = f"0x{raw:040x}" if i["type"] == "address" else raw
    return out


@functools.lru_cache(maxsize=None)
def _errors() -> dict[str, str]:
    names: dict[str, str] = {}
    for contract in KNOWN:
        if os.path.exists(os.path.join(OUT, f"{contract}.sol", f"{contract}.json")):
            for item in load(contract):
                if item["type"] == "error":
                    text = f"{item['name']}({','.join(_type(i) for i in item['inputs'])})"
                    selector = subprocess.run(["cast", "sig", text], capture_output=True, text=True, check=True).stdout.strip()
                    names[selector] = text
    return names


def error_name(data: str) -> str | None:
    """`Name(types) arg arg` for a contract's own revert data, None for anything else."""
    if len(data) < 10:
        return None
    name = _errors().get(data[:10])
    if not name:
        return None
    args = [int(data[i:i + 64], 16) for i in range(10, len(data), 64)]
    return " ".join([name, *(str(x) if x < 2**64 else hex(x) for x in args)])
