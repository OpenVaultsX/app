"""The contracts' ABIs from the forge artifacts (`contracts/out`, after `forge build`): function signatures for
`cast calldata`, event topics, event decoding and error names. Nothing here is copied by hand."""

from __future__ import annotations

import functools
import json
import subprocess
from dataclasses import dataclass
from pathlib import Path

from . import parse
from .rpc import Log

# Every contract whose errors a call may surface.
KNOWN = (
    "OpenVault",
    "OpenVaultOps",
    "OpenVaultQueue",
    "OpenVaultStop",
    "OpenVaultHolders",
    "ReferralRouter",
    "VaultFactory",
    "VaultProfileRegistry",
    "FeeRouter",
    "CoreOrders",
    "CoreValuation",
)


def cast_output(*args: str) -> str:
    return subprocess.run(["cast", *args], capture_output=True, text=True, check=True).stdout.strip()


def address_of(word: int) -> str:
    return f"0x{word:040x}"


@dataclass(frozen=True)
class Param:
    name: str
    type: str
    indexed: bool

    @classmethod
    def parse(cls, value: object) -> Param:
        m = parse.obj(value, "ABI parameter")
        return cls(parse.text_or(m, "name", ""), _canonical(m), parse.flag(m, "indexed"))


def _canonical(m: object) -> str:
    """A parameter's type as a signature spells it (tuples expanded)."""
    p = parse.obj(m)
    kind = parse.text(p, "type")
    if kind.startswith("tuple"):
        inner = ",".join(_canonical(c) for c in parse.items(p.get("components"), "components"))
        return f"({inner}){kind[5:]}"
    return kind


@dataclass(frozen=True)
class Item:
    """A function, event or error of an ABI."""

    kind: str
    name: str
    inputs: tuple[Param, ...]
    outputs: tuple[Param, ...]

    @classmethod
    def parse(cls, value: object) -> Item:
        m = parse.obj(value, "ABI item")
        return cls(
            parse.text(m, "type"),
            parse.text_or(m, "name", ""),
            tuple(Param.parse(p) for p in parse.items(m.get("inputs", []))),
            tuple(Param.parse(p) for p in parse.items(m.get("outputs", []))),
        )

    @property
    def signature(self) -> str:
        return f"{self.name}({','.join(p.type for p in self.inputs)})"


EventFields = dict[str, int]


class Artifacts:
    """The forge artifacts of one build."""

    def __init__(self, out_dir: Path) -> None:
        self.out_dir = out_dir

    def _path(self, contract: str) -> Path:
        return self.out_dir / f"{contract}.sol" / f"{contract}.json"

    @functools.cache
    def items(self, contract: str) -> tuple[Item, ...]:
        if not (self.out_dir / "OpenVault.sol").is_dir():
            raise RuntimeError(f"no forge artifacts in {self.out_dir}: run `forge build` in {self.out_dir.parent}")
        with open(self._path(contract)) as f:
            return tuple(Item.parse(x) for x in parse.items(parse.obj(json.load(f)).get("abi"), "abi"))

    def _find(self, contract: str, kind: str, name: str, nargs: int | None = None) -> Item:
        for item in self.items(contract):
            if item.kind == kind and item.name == name and (nargs is None or len(item.inputs) == nargs):
                return item
        raise KeyError(f"{contract}.{name} ({kind}{'' if nargs is None else f', {nargs} arguments'})")

    def signature(self, contract: str, name: str, nargs: int | None = None) -> str:
        """`name(type,...)` of a function; `nargs` picks an overload by its number of arguments."""
        return self._find(contract, "function", name, nargs).signature

    def outputs(self, contract: str, name: str) -> list[str]:
        return [p.type for p in self._find(contract, "function", name).outputs]

    def event_fields(self, contract: str, event: str) -> list[str]:
        return [p.name for p in self._find(contract, "event", event).inputs]

    @functools.cache
    def topic(self, contract: str, event: str) -> str:
        """The topic (keccak of the signature) of an event."""
        return cast_output("keccak", self._find(contract, "event", event).signature)

    def decode(self, contract: str, event: str, log: Log) -> EventFields:
        """The event's fields by name as words (a dynamic field gives its offset word: no event the harness reads
        uses one)."""
        topics, words = list(log.topics[1:]), log.words
        out: EventFields = {}
        for p in self._find(contract, "event", event).inputs:
            out[p.name] = int(topics.pop(0), 16) if p.indexed else words.pop(0)
        return out

    def events(self, logs: tuple[Log, ...], contract: str, event: str, address: str | None = None) -> list[EventFields]:
        """The decoded `event`s among `logs`, from `address` only when given."""
        topic = self.topic(contract, event)
        return [
            self.decode(contract, event, log)
            for log in logs
            if log.topics and log.topics[0] == topic and (address is None or log.is_from(address))
        ]

    def logs_of(self, logs: tuple[Log, ...], contract: str, event: str, address: str) -> list[tuple[Log, EventFields]]:
        topic = self.topic(contract, event)
        return [(log, self.decode(contract, event, log)) for log in logs if log.topics and log.topics[0] == topic and log.is_from(address)]

    @functools.cache
    def _errors(self) -> dict[str, str]:
        names: dict[str, str] = {}
        for contract in KNOWN:
            if self._path(contract).exists():
                for item in self.items(contract):
                    if item.kind == "error":
                        names[cast_output("sig", item.signature)] = item.signature
        return names

    def error_name(self, data: str) -> str | None:
        """`Name(types) arg arg` for a contract's own revert data, None for anything else."""
        if len(data) < 10 or not self.out_dir.is_dir():
            return None
        name = self._errors().get(data[:10])
        if not name:
            return None
        args = [int(data[i : i + 64], 16) for i in range(10, len(data), 64)]
        return " ".join([name, *(str(x) if x < 2**64 else hex(x) for x in args)])
