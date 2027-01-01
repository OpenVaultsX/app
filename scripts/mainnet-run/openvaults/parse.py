"""Reading JSON at the edge: every answer from the RPC, the info API and the files is checked here once and turned
into typed values, so that nothing past this module indexes into raw JSON."""

from __future__ import annotations

from collections.abc import Mapping, Sequence


class ParseError(ValueError):
    """JSON that does not have the shape the harness expects."""


def obj(value: object, what: str = "value") -> Mapping[str, object]:
    if not isinstance(value, Mapping):
        raise ParseError(f"{what}: expected an object, got {type(value).__name__}")
    return value


def items(value: object, what: str = "value") -> Sequence[object]:
    if not isinstance(value, list):
        raise ParseError(f"{what}: expected a list, got {type(value).__name__}")
    return value


def text(m: Mapping[str, object], key: str) -> str:
    value = m.get(key)
    if not isinstance(value, str):
        raise ParseError(f"{key}: expected a string, got {value!r}")
    return value


def text_or(m: Mapping[str, object], key: str, default: str) -> str:
    return text(m, key) if m.get(key) is not None else default


def integer(m: Mapping[str, object], key: str) -> int:
    value = m.get(key)
    if isinstance(value, bool) or not isinstance(value, int):
        raise ParseError(f"{key}: expected an integer, got {value!r}")
    return value


def integer_or(m: Mapping[str, object], key: str, default: int) -> int:
    return integer(m, key) if m.get(key) is not None else default


def number(m: Mapping[str, object], key: str) -> float:
    """A number, or a decimal string (the info API sends prices and sizes as strings)."""
    value = m.get(key)
    if isinstance(value, bool):
        raise ParseError(f"{key}: expected a number, got {value!r}")
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        try:
            return float(value)
        except ValueError:
            pass
    raise ParseError(f"{key}: expected a number, got {value!r}")


def number_or(m: Mapping[str, object], key: str, default: float) -> float:
    return number(m, key) if m.get(key) is not None else default


def optional_number(m: Mapping[str, object], key: str) -> float | None:
    return number(m, key) if m.get(key) is not None else None


def optional_integer(m: Mapping[str, object], key: str) -> int | None:
    return integer(m, key) if m.get(key) is not None else None


def optional_text(m: Mapping[str, object], key: str) -> str | None:
    return text(m, key) if m.get(key) is not None else None


def flag(m: Mapping[str, object], key: str, default: bool = False) -> bool:
    value = m.get(key, default)
    if not isinstance(value, bool):
        raise ParseError(f"{key}: expected true or false, got {value!r}")
    return value


def hex_int(value: object, what: str = "value") -> int:
    """A JSON-RPC quantity (`0x…`)."""
    if not isinstance(value, str) or not value.startswith("0x"):
        raise ParseError(f"{what}: expected a 0x quantity, got {value!r}")
    return int(value, 16)


def hex_text(value: object, what: str = "value") -> str:
    """JSON-RPC data (`0x…`)."""
    if not isinstance(value, str) or not value.startswith("0x"):
        raise ParseError(f"{what}: expected 0x data, got {value!r}")
    return value


def text_map(value: object, what: str = "value") -> dict[str, str]:
    return {k: v for k, v in obj(value, what).items() if isinstance(v, str)}


def number_map(value: object, what: str = "value") -> dict[str, float]:
    m = obj(value, what)
    return {k: number(m, k) for k in m}
