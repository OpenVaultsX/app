"""The one JSON-RPC client: HyperEVM's public RPC within its rate limit, with its retry rules, and its answers parsed
into typed values (blocks, receipts, logs)."""

from __future__ import annotations

import collections
import http.client
import json
import threading
import time
import urllib.request
from collections.abc import Callable, Mapping
from dataclasses import dataclass

from . import parse

BlockTag = str  # "latest", "pending" or a 0x block number
LATEST: BlockTag = "latest"
# The public RPC answers "rate limited" (-32005) past its per-minute budget: wait it out, then ask again. Behind a
# balancer a node may not have the newest block yet ("invalid block height"): ask again too.
RATE_LIMITED = -32005
STALE_NODE = "invalid block height"
RETRY_WAITS = (5, 10, 20, 40, 60)
TRANSPORT_WAITS = (1, 3, 10, 20, 30)
HEADERS = {"Content-Type": "application/json", "User-Agent": "curl/8"}


class ChainError(Exception):
    """A read or a send that did not go through; a contract's own error is named."""


def at_block(number: int) -> BlockTag:
    return hex(number)


def post_json(url: str, body: Mapping[str, object], timeout: int = 20) -> object:
    """One HTTP POST of JSON, its JSON answer."""
    request = urllib.request.Request(url, json.dumps(body).encode(), HEADERS)
    with urllib.request.urlopen(request, timeout=timeout) as answer:
        result: object = json.load(answer)
        return result


@dataclass(frozen=True)
class Log:
    address: str
    topics: tuple[str, ...]
    data: str
    index: int

    @classmethod
    def parse(cls, value: object) -> Log:
        m = parse.obj(value, "log")
        topics = tuple(parse.hex_text(t, "topic") for t in parse.items(m.get("topics"), "topics"))
        return cls(parse.text(m, "address"), topics, parse.text(m, "data"), parse.hex_int(m.get("logIndex", "0x0"), "logIndex"))

    @property
    def words(self) -> list[int]:
        raw = self.data[2:]
        return [int(raw[i : i + 64], 16) for i in range(0, len(raw), 64)]

    def is_from(self, address: str) -> bool:
        return self.address.lower() == address.lower()


@dataclass(frozen=True)
class Receipt:
    """A mined transaction: its hash, block, gas, status and logs."""

    tx: str
    block: int
    gas_used: int
    success: bool
    logs: tuple[Log, ...] = ()

    @classmethod
    def parse(cls, tx: str, value: object) -> Receipt:
        m = parse.obj(value, "receipt")
        return cls(
            tx,
            parse.hex_int(m.get("blockNumber"), "blockNumber"),
            parse.hex_int(m.get("gasUsed"), "gasUsed"),
            m.get("status") == "0x1",
            tuple(Log.parse(x) for x in parse.items(m.get("logs", []), "logs")),
        )


@dataclass(frozen=True)
class RpcFailure:
    code: int
    message: str
    data: str

    @classmethod
    def parse(cls, value: object) -> RpcFailure:
        m = parse.obj(value, "error")
        code = m.get("code")
        data = m.get("data")
        return cls(code if isinstance(code, int) else 0, str(m.get("message", "")), data if isinstance(data, str) else "")

    @property
    def retryable(self) -> bool:
        return self.code == RATE_LIMITED or STALE_NODE in self.message


class RateLimit:
    """At most `per_minute` requests in any 60 seconds."""

    def __init__(self, per_minute: int, clock: Callable[[], float] = time.time, sleep: Callable[[float], None] = time.sleep) -> None:
        self._per_minute, self._clock, self._sleep = per_minute, clock, sleep
        self._sent: collections.deque[float] = collections.deque()
        self._lock = threading.Lock()

    def _has_room(self) -> bool:
        with self._lock:
            now = self._clock()
            while self._sent and self._sent[0] < now - 60:
                self._sent.popleft()
            return len(self._sent) < self._per_minute

    def take(self) -> None:
        while not self._has_room():
            self._sleep(0.3)
        with self._lock:
            self._sent.append(self._clock())


Transport = Callable[[str, Mapping[str, object]], object]
ErrorNamer = Callable[[str], str | None]


class RpcClient:
    """One HyperEVM RPC. `past_blocks` says whether it answers an `eth_call` at a past block with that block's state:
    the public RPC answers with the latest state whatever block is named, so reads at a past block raise ChainError
    instead and the callers fall back to their tolerant reading (`probe_past_blocks` finds out)."""

    def __init__(
        self,
        url: str,
        requests_per_minute: int = 60,
        transport: Transport = post_json,
        sleep: Callable[[float], None] = time.sleep,
        name_error: ErrorNamer = lambda _data: None,
    ) -> None:
        self.url = url
        self.past_blocks = True
        self._limit = RateLimit(requests_per_minute, sleep=sleep)
        self._transport, self._sleep, self._name_error = transport, sleep, name_error

    def _post(self, body: Mapping[str, object]) -> Mapping[str, object]:
        error: Exception | None = None
        for wait in (*TRANSPORT_WAITS, 0):
            try:
                return parse.obj(self._transport(self.url, body), "JSON-RPC answer")
            except (OSError, ValueError, http.client.HTTPException) as e:
                error = e
            self._sleep(wait)
        raise ChainError(f"{self.url}: {error}")

    def call(self, method: str, *params: object) -> object:
        """One JSON-RPC call; a contract's revert comes back as ChainError with the error's name."""
        if method == "eth_call" and not self.past_blocks and len(params) > 1 and params[1] not in (LATEST, "pending"):
            raise ChainError(f"eth_call at block {params[1]}: this RPC serves the latest state only")
        self._limit.take()
        body = {"jsonrpc": "2.0", "id": 1, "method": method, "params": list(params)}
        answer = self._post(body)
        for wait in RETRY_WAITS:
            if "error" not in answer or not RpcFailure.parse(answer["error"]).retryable:
                break
            self._sleep(wait)
            answer = self._post(body)
        if "error" in answer:
            failure = RpcFailure.parse(answer["error"])
            raise ChainError(f"{method}: {self._name_error(failure.data) or f'{failure.code} {failure.message} {failure.data}'.strip()}")
        return answer.get("result")

    # ---- typed answers

    def quantity(self, method: str, *params: object) -> int:
        return parse.hex_int(self.call(method, *params), method)

    def chain_id(self) -> int:
        return self.quantity("eth_chainId")

    def block_number(self) -> int:
        return self.quantity("eth_blockNumber")

    def block_time(self, block: BlockTag = LATEST) -> int:
        return parse.hex_int(parse.obj(self.call("eth_getBlockByNumber", block, False), "block").get("timestamp"), "timestamp")

    def gas_price(self) -> int:
        return self.quantity("eth_gasPrice")

    def balance(self, address: str) -> int:
        return self.quantity("eth_getBalance", address, LATEST)

    def nonce(self, address: str) -> int:
        return self.quantity("eth_getTransactionCount", address, LATEST)

    def code(self, address: str, block: BlockTag = LATEST) -> str:
        return str(self.call("eth_getCode", address, block))

    def eth_call(self, tx: Mapping[str, str], block: BlockTag = LATEST) -> str:
        return parse.hex_text(self.call("eth_call", dict(tx), block), "eth_call")

    def estimate_gas(self, tx: Mapping[str, str]) -> int:
        return self.quantity("eth_estimateGas", dict(tx))

    def send_raw(self, raw: str) -> None:
        self.call("eth_sendRawTransaction", raw)

    def receipt(self, tx: str) -> Receipt | None:
        got = self.call("eth_getTransactionReceipt", tx)
        return Receipt.parse(tx, got) if got else None

    def probe_past_blocks(self, contract: str, deployed_block: int) -> bool:
        """Sets `past_blocks`: a contract deployed at `deployed_block` must have no code at the block before it."""
        self.past_blocks = self.code(contract, at_block(max(deployed_block - 1, 0))) in ("0x", "0x0", "")
        return self.past_blocks
