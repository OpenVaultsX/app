"""HyperEVM through its JSON-RPC and Foundry's `cast`: reads (one call, or many in one Multicall3 call), transactions
signed by a Foundry keystore the user unlocks, receipts and events. No library beyond the standard one."""

from __future__ import annotations

import collections
import http.client
import json
import subprocess
import threading
import time
import urllib.request
from dataclasses import dataclass
from typing import Callable, Deque, Sequence

from . import abi
from .types import Receipt

USDC = "0xb88339CB7199b77E23DB6E890353E22632Ba630f"
MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11"
ZERO_ADDRESS = "0x" + "0" * 40
MAINNET_RPC = "https://rpc.hyperliquid.xyz/evm"


class ChainError(Exception):
    """A read or a send that did not go through; a contract's own error is named."""


def cast(*args: object) -> str:
    """`cast` with the given arguments; its stdout."""
    run = subprocess.run(["cast", *map(str, args)], capture_output=True, text=True)
    if run.returncode:
        raise ChainError(f"cast {args[0]}: {run.stderr.strip()[:400]}")
    return run.stdout.strip()


def word(x: int | str) -> str:
    return f"{int(x, 16) if isinstance(x, str) else x:064x}"


def signed(x: int) -> int:
    return x - (1 << 256) if x >> 255 else x


@dataclass(frozen=True)
class Account:
    """Who signs: a Foundry keystore (by path, or by name in ~/.foundry/keystores) or a private key (local chains)."""

    address: str
    flags: tuple[str, ...]

    @classmethod
    def keystore(cls, path: str, password_file: str) -> "Account":
        flags = ("--keystore", path, "--password-file", password_file)
        return cls(cast("wallet", "address", *flags), flags)

    @classmethod
    def named(cls, name: str, password: str | None = None, password_file: str | None = None) -> "Account":
        """A keystore of ~/.foundry/keystores by its file name, unlocked with a password or a password file."""
        flags = ("--account", name) + (("--password-file", password_file) if password_file else ("--password", password or ""))
        return cls(cast("wallet", "address", *flags), flags)

    @classmethod
    def private_key(cls, key: str) -> "Account":
        return cls(cast("wallet", "address", "--private-key", key), ("--private-key", key))


class Chain:
    """One HyperEVM RPC. Reads are plain `eth_call`s; `send` signs with `cast mktx` and waits for the receipt."""

    def __init__(self, rpc: str = MAINNET_RPC, chain_id: int = 999, gas_cap: int = 2_900_000, requests_per_minute: int = 90) -> None:
        self.rpc_url, self.chain_id, self.gas_cap = rpc, chain_id, gas_cap
        self._limit, self._lock = requests_per_minute, threading.Lock()
        self._requests: Deque[float] = collections.deque()
        self.on_send: Callable[[Receipt, Account, str], None] | None = None

    # ---- raw

    def _post(self, body: dict) -> dict:
        request = urllib.request.Request(self.rpc_url, json.dumps(body).encode(), {"Content-Type": "application/json", "User-Agent": "curl/8"})
        error: Exception | None = None
        for wait in (1, 3, 10, 20, 30, 0):
            try:
                with urllib.request.urlopen(request, timeout=20) as r:
                    return json.load(r)
            except (OSError, ValueError, http.client.HTTPException) as e:
                error = e
            time.sleep(wait)
        raise ChainError(f"{self.rpc_url}: {error}")

    def _room(self) -> bool:
        with self._lock:
            while self._requests and self._requests[0] < time.time() - 60:
                self._requests.popleft()
            return len(self._requests) < self._limit

    def rpc(self, method: str, *params: object) -> object:
        """One JSON-RPC call, within the public RPC's rate limit; a contract's revert is named."""
        while not self._room():
            time.sleep(0.3)
        self._requests.append(time.time())
        answer = self._post({"jsonrpc": "2.0", "id": 1, "method": method, "params": list(params)})
        if "error" in answer:
            error = answer["error"]
            raise ChainError(f"{method}: {abi.error_name(str(error.get('data') or '')) or error}")
        return answer["result"]

    # ---- reads

    def call(self, to: str, signature: str, *args: object, block: str = "latest", sender: str | None = None) -> list[int]:
        """A view's return data as 32-byte words."""
        tx: dict = {"to": to, "data": cast("calldata", signature, *args)}
        if sender:
            tx["from"] = sender
        raw = str(self.rpc("eth_call", tx, block))[2:]
        return [int(raw[i:i + 64], 16) for i in range(0, len(raw), 64)]

    def get(self, to: str, signature: str, *args: object, block: str = "latest") -> int:
        """A view that returns one word."""
        return self.call(to, signature, *args, block=block)[0]

    def read(self, calls: Sequence[tuple[str, str]], block: str = "latest") -> list[list[int] | None]:
        """Many calls (address, calldata hex without 0x) in one Multicall3 call: all read in the same block. A failed
        call gives None."""
        items = []
        for to, data in calls:
            size = len(data) // 2
            items.append(word(to) + word(1) + word(96) + word(size) + data.ljust((size + 31) // 32 * 64, "0"))
        heads, at = "", 32 * len(items)
        for item in items:
            heads, at = heads + word(at), at + len(item) // 2
        data = "0x82ad56cb" + word(32) + word(len(items)) + heads + "".join(items)
        raw = str(self.rpc("eth_call", {"to": MULTICALL3, "data": data}, block))[2:]
        w = [int(raw[i:i + 64], 16) for i in range(0, len(raw), 64)]
        out: list[list[int] | None] = []
        for i in range(w[1]):
            p = 2 + w[2 + i] // 32
            good, size = w[p], w[p + 2]
            out.append(w[p + 3:p + 3 + size // 32] if good and size else None)
        return out

    def refusal(self, sender: str, to: str, signature: str, *args: object, value: int = 0) -> str:
        """What a call from `sender` would revert with, without sending it: the error's name, or "" if it would pass."""
        try:
            self.rpc("eth_call", {"from": sender, "to": to, "data": cast("calldata", signature, *args), "value": hex(value)}, "latest")
            return ""
        except ChainError as e:
            return str(e)

    def usdc(self, who: str) -> int:
        return self.get(USDC, "balanceOf(address)", who)

    def hype(self, who: str) -> int:
        return int(str(self.rpc("eth_getBalance", who, "latest")), 16)

    def block_number(self) -> int:
        return int(str(self.rpc("eth_blockNumber")), 16)

    def time(self) -> int:
        """The latest block's timestamp."""
        return int(self.rpc("eth_getBlockByNumber", "latest", False)["timestamp"], 16)  # type: ignore[index]

    def gas_price(self) -> int:
        return int(str(self.rpc("eth_gasPrice")), 16)

    def wait_blocks(self, n: int, since: int | None = None, patience: int = 120) -> None:
        """Waits until the chain is `n` blocks past `since` (the latest block by default); gives up (ChainError) when
        the chain has not got there `patience` seconds after it should have, at a block a second."""
        target = (since if since is not None else self.block_number()) + n
        deadline = time.time() + max(n, 0) + patience
        while self.block_number() < target:
            if time.time() > deadline:
                raise ChainError(f"the chain is at block {self.block_number()}, not {target}, after {n + patience} s: is it mining?")
            time.sleep(1)

    # ---- writes

    def send(self, account: Account, to: str, signature: str = "", *args: object, value: int = 0) -> Receipt:
        """One transaction, signed with cast, mined and successful (else ChainError). The contracts' `NotReady` (the
        next block, a closing round's wait) is tried again for up to 40 s."""
        data = cast("calldata", signature, *args) if signature else "0x"
        tx = {"from": account.address, "to": to, "data": data, "value": hex(value)}
        name = signature.split("(")[0] or f"{value / 1e18:g} HYPE"
        gas = 0
        for wait in [4] * 10 + [0]:
            try:
                gas = int(str(self.rpc("eth_estimateGas", tx)), 16)
                break
            except ChainError as e:
                if "NotReady" not in str(e) or not wait:
                    raise ChainError(f"{name}: {e}") from None
                time.sleep(wait)
        if gas > self.gas_cap:
            raise ChainError(f"{name}: {gas} gas does not fit a small block")
        # More gas than estimated (a block later the same call can take a longer path); the fee: a block takes a
        # transaction by its gas price, so three times the base fee plus a tip.
        limit, price, tip = min(gas + max(gas // 4, 400_000), self.gas_cap), self.gas_price(), 2 * 10**8
        nonce = int(str(self.rpc("eth_getTransactionCount", account.address, "latest")), 16)
        raw = cast("mktx", "--chain", self.chain_id, "--nonce", nonce, "--value", value, "--gas-limit", limit, "--gas-price", 3 * price + tip,
                   "--priority-gas-price", tip, *account.flags, to, *([data] if signature else []))
        tx_hash = cast("keccak", raw)
        try:
            self.rpc("eth_sendRawTransaction", raw)
        except ChainError as e:
            if "known" not in str(e):
                raise
        receipt = self._receipt(tx_hash, name)
        if self.on_send:
            self.on_send(receipt, account, name)
        if not receipt.status:
            raise ChainError(f"{name} reverted: {tx_hash}")
        return receipt

    def receipt(self, tx_hash: str) -> Receipt:
        """A mined transaction's receipt by hash (ChainError when it is not in a block)."""
        got = self.rpc("eth_getTransactionReceipt", tx_hash)
        if not got:
            raise ChainError(f"{tx_hash} is not in a block")
        r: dict = got  # type: ignore[assignment]
        return Receipt(tx_hash, int(r["blockNumber"], 16), int(r["gasUsed"], 16), r["status"] == "0x1", r["logs"])

    def _receipt(self, tx_hash: str, name: str) -> Receipt:
        for _ in range(90):
            time.sleep(1)
            got = self.rpc("eth_getTransactionReceipt", tx_hash)
            if got:
                r: dict = got  # type: ignore[assignment]
                return Receipt(tx_hash, int(r["blockNumber"], 16), int(r["gasUsed"], 16), r["status"] == "0x1", r["logs"])
        raise ChainError(f"{name}: {tx_hash} is not in a block after 90 s")


TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"  # keccak("Transfer(address,address,uint256)")


def transfers(receipt: Receipt, token: str = USDC) -> list[tuple[str, str, int]]:
    """The ERC-20 `Transfer`s of `token` in a receipt, in order: (from, to, amount)."""
    out = []
    for log in receipt.logs:
        if log["address"].lower() == token.lower() and log["topics"][0] == TRANSFER_TOPIC and len(log["topics"]) == 3:
            out.append((f"0x{int(log['topics'][1], 16):040x}", f"0x{int(log['topics'][2], 16):040x}", int(log["data"], 16)))
    return out


def events(receipt: Receipt, contract: str, event: str, address: str | None = None) -> list[dict]:
    """The decoded `event`s of `contract` in a receipt, from `address` only when given."""
    topic = abi.topic(contract, event)
    return [abi.decode_event(contract, event, log) for log in receipt.logs
            if log["topics"][0] == topic and (address is None or log["address"].lower() == address.lower())]
