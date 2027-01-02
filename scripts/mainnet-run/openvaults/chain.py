"""HyperEVM through the RPC client and Foundry's `cast`: reads (one call, or many in one Multicall3 call), the one
place that signs a transaction, sends it and checks its receipt, and the waits on the chain's blocks and clock."""

from __future__ import annotations

import os
import subprocess
import tempfile
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import TypeVar

from .abi import Artifacts, address_of
from .rpc import LATEST, BlockTag, ChainError, Receipt, RpcClient
from .units import HYPE

USDC_CONTRACT = "0xb88339CB7199b77E23DB6E890353E22632Ba630f"
MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11"
TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"  # keccak("Transfer(address,address,uint256)")
BALANCE_OF = "70a08231"  # balanceOf(address)
ETH_BALANCE = "4d2301cc"  # Multicall3.getEthBalance(address)
TIP = 2 * 10**8
T = TypeVar("T")


def cast(*args: object, pass_fds: Sequence[int] = (), env: Mapping[str, str] | None = None) -> str:
    """`cast` with the given arguments; its stdout. `pass_fds` are descriptors the child may read (a `Secret`'s);
    `env` adds to its environment (a value cast takes from the environment instead of an argument)."""
    run = subprocess.run(
        ["cast", *map(str, args)],
        capture_output=True,
        text=True,
        pass_fds=tuple(pass_fds),
        env=None if env is None else {**os.environ, **env},
    )
    if run.returncode:
        raise ChainError(f"cast {args[0]}: {run.stderr.strip()[:400]}")
    return run.stdout.strip()


def word(x: int | str) -> str:
    return f"{int(x, 16) if isinstance(x, str) else x:064x}"


def signed(x: int) -> int:
    return x - (1 << 256) if x >> 255 else x


def words(raw: str) -> list[int]:
    data = raw[2:] if raw.startswith("0x") else raw
    return [int(data[i : i + 64], 16) for i in range(0, len(data), 64)]


def poll(test: Callable[[], T], seconds: int = 24, every: int = 2) -> T:
    """Reads until `test()` is truthy, up to `seconds`; returns its last value."""
    for _ in range(max(1, seconds // every)):
        value = test()
        if value:
            return value
        time.sleep(every)
    return test()


class Secret:
    """A password typed at the prompt, kept where no other process reads it: in an unlinked temporary file (no path
    on disk, gone when the descriptor closes), never in a `cast` argument (the arguments of a process are visible
    to every user of the machine) and never in the log. `cast` reads it through `/dev/fd/N` of the inherited
    descriptor; the file's offset is shared with the child, so it is rewound before each call."""

    def __init__(self, value: str) -> None:
        fd, path = tempfile.mkstemp()
        os.unlink(path)
        os.write(fd, value.encode())
        os.set_inheritable(fd, True)
        self._fd = fd

    def descriptor(self) -> int:
        """The descriptor, rewound to the start, for the next `cast` call."""
        os.lseek(self._fd, 0, os.SEEK_SET)
        return self._fd

    def close(self) -> None:
        if self._fd >= 0:
            os.close(self._fd)
            self._fd = -1

    def __repr__(self) -> str:
        return "Secret(…)"


@dataclass(frozen=True)
class Account:
    """Who signs: a Foundry keystore (by path, or by name in ~/.foundry/keystores) or a private key (local chains).
    `flags` name the keystore; a password typed at the prompt is a `Secret`, added to the flags as a descriptor by
    `signing` and never shown (`repr=False`)."""

    address: str
    flags: tuple[str, ...]
    secret: Secret | None = field(default=None, repr=False)

    @classmethod
    def keystore(cls, path: str, password_file: str) -> Account:
        flags = ("--keystore", path, "--password-file", password_file)
        return cls(cast("wallet", "address", *flags), flags)

    @classmethod
    def named(cls, name: str, *, password: str | None = None, password_file: str | None = None) -> Account:
        """A keystore of ~/.foundry/keystores by its file name, unlocked with a password file or a password typed
        at the prompt (kept as a `Secret`)."""
        if password_file:
            flags: tuple[str, ...] = ("--account", name, "--password-file", password_file)
            return cls(cast("wallet", "address", *flags), flags)
        account = cls("", ("--account", name), Secret(password or ""))
        flags, fds = account.signing()
        return cls(cast("wallet", "address", *flags, pass_fds=fds), account.flags, account.secret)

    def signing(self) -> tuple[tuple[str, ...], tuple[int, ...]]:
        """The flags a `cast` call signs with and the descriptors it needs."""
        if self.secret is None:
            return self.flags, ()
        fd = self.secret.descriptor()
        return (*self.flags, "--password-file", f"/dev/fd/{fd}"), (fd,)

    def close(self) -> None:
        if self.secret is not None:
            self.secret.close()

    @classmethod
    def private_key(cls, key: str) -> Account:
        return cls(cast("wallet", "address", "--private-key", key), ("--private-key", key))


@dataclass(frozen=True)
class Transfer:
    sender: str
    to: str
    amount: int


SendHook = Callable[[Receipt, Account, str], None]


class Chain:
    """One HyperEVM chain: reads are plain `eth_call`s; `send` signs with `cast mktx` and waits for the receipt."""

    def __init__(self, rpc: RpcClient, abi: Artifacts, chain_id: int = 999, gas_cap: int = 2_900_000) -> None:
        self.rpc, self.abi, self.chain_id, self.gas_cap = rpc, abi, chain_id, gas_cap
        self.on_send: SendHook | None = None

    # ---- reads

    def call(self, to: str, signature: str, *args: object, block: BlockTag = LATEST) -> list[int]:
        """A view's return data as 32-byte words."""
        return words(self.rpc.eth_call({"to": to, "data": cast("calldata", signature, *args)}, block))

    def get(self, to: str, signature: str, *args: object, block: BlockTag = LATEST) -> int:
        """A view that returns one word."""
        return self.call(to, signature, *args, block=block)[0]

    def read(self, calls: Sequence[tuple[str, str]], block: BlockTag = LATEST) -> list[list[int] | None]:
        """Many calls (address, calldata hex without 0x) in one Multicall3 `aggregate3`, all read in the same block. A
        failed call gives None."""
        encoded = []
        for to, data in calls:
            size = len(data) // 2
            encoded.append(word(to) + word(1) + word(96) + word(size) + data.ljust((size + 31) // 32 * 64, "0"))
        heads, at = "", 32 * len(encoded)
        for item in encoded:
            heads, at = heads + word(at), at + len(item) // 2
        data = "0x82ad56cb" + word(32) + word(len(encoded)) + heads + "".join(encoded)
        w = words(self.rpc.eth_call({"to": MULTICALL3, "data": data}, block))
        out: list[list[int] | None] = []
        for i in range(w[1]):
            p = 2 + w[2 + i] // 32
            good, size = w[p], w[p + 2]
            out.append(w[p + 3 : p + 3 + size // 32] if good and size else None)
        return out

    def refusal(self, sender: str, to: str, signature: str, *args: object, value: int = 0) -> str:
        """What a call from `sender` would revert with, without sending it: the error's name, or "" if it would pass."""
        try:
            self.rpc.eth_call({"from": sender, "to": to, "data": cast("calldata", signature, *args), "value": hex(value)})
            return ""
        except ChainError as e:
            return str(e)

    def usdc(self, who: str, block: BlockTag = LATEST) -> int:
        return self.get(USDC_CONTRACT, "balanceOf(address)", who, block=block)

    def hype(self, who: str) -> int:
        return self.rpc.balance(who)

    def balances(self, who: Sequence[str]) -> list[tuple[int, int]]:
        """(USDC, HYPE) of each address, read in one block."""
        got = self.read([c for a in who for c in ((USDC_CONTRACT, BALANCE_OF + word(a)), (MULTICALL3, ETH_BALANCE + word(a)))])
        return [((got[2 * i] or [0])[0], (got[2 * i + 1] or [0])[0]) for i in range(len(who))]

    def time(self) -> int:
        """The latest block's timestamp."""
        return self.rpc.block_time()

    def block_number(self) -> int:
        return self.rpc.block_number()

    def receipt(self, tx: str) -> Receipt:
        """A mined transaction's receipt by hash (ChainError when it is not in a block)."""
        got = self.rpc.receipt(tx)
        if got is None:
            raise ChainError(f"{tx} is not in a block")
        return got

    # ---- waits

    def _wait_until(self, now: Callable[[], int], target: int, what: str, seconds: int, every: float) -> None:
        """Waits until `now()` reaches `target`; ChainError `seconds` after it should have."""
        deadline = time.time() + seconds
        while now() < target:
            if time.time() > deadline:
                raise ChainError(f"{what} is at {now()}, not {target}, after {seconds} s: is the chain mining?")
            time.sleep(every)

    def wait_blocks(self, n: int, since: int | None = None, patience: int = 120) -> None:
        """Waits until the chain is `n` blocks past `since` (the latest block by default), at a block a second."""
        start = since if since is not None else self.block_number()
        self._wait_until(self.block_number, start + n, "the chain", max(n, 0) + patience, 1)

    def wait_for_time(self, at: int, patience: int = 120) -> None:
        """Waits until the chain's clock reaches `at`."""
        self._wait_until(self.time, at, "the chain's clock", max(at - self.time(), 0) + patience, 2)

    # ---- the one place a transaction is sent

    def _estimate(self, tx: dict[str, str], name: str) -> int:
        """The gas estimate; the contracts' `NotReady` (the next block, a closing round's wait) is tried again for up to
        40 s."""
        for wait in [4] * 10 + [0]:
            try:
                return self.rpc.estimate_gas(tx)
            except ChainError as e:
                if "NotReady" not in str(e) or not wait:
                    raise ChainError(f"{name}: {e}") from None
                time.sleep(wait)
        raise ChainError(f"{name}: no gas estimate")

    def send(self, account: Account, to: str, signature: str = "", *args: object, value: int = 0) -> Receipt:
        """One transaction, signed with cast, mined and successful (else ChainError)."""
        data = cast("calldata", signature, *args) if signature else "0x"
        name = signature.split("(")[0] or f"{value / HYPE:g} HYPE"
        gas = self._estimate({"from": account.address, "to": to, "data": data, "value": hex(value)}, name)
        if gas > self.gas_cap:
            raise ChainError(f"{name}: {gas} gas does not fit a small block")
        # More gas than estimated (a block later the same call can take a longer path); the fee: a block takes a
        # transaction by its gas price, so three times the base fee plus a tip.
        limit, price = min(gas + max(gas // 4, 400_000), self.gas_cap), self.rpc.gas_price()
        flags, fds = account.signing()
        raw = cast(
            "mktx",
            "--chain",
            self.chain_id,
            "--nonce",
            self.rpc.nonce(account.address),
            "--value",
            value,
            "--gas-limit",
            limit,
            "--gas-price",
            3 * price + TIP,
            "--priority-gas-price",
            TIP,
            *flags,
            to,
            *([data] if signature else []),
            pass_fds=fds,
        )
        tx_hash = cast("keccak", raw)
        try:
            self.rpc.send_raw(raw)
        except ChainError as e:
            if "known" not in str(e):
                raise
        receipt = self._mined(tx_hash, name)
        if self.on_send:
            self.on_send(receipt, account, name)
        if not receipt.success:
            raise ChainError(f"{name} reverted: {tx_hash}")
        return receipt

    def _mined(self, tx_hash: str, name: str, seconds: int = 90) -> Receipt:
        for _ in range(seconds):
            time.sleep(1)
            if (got := self.rpc.receipt(tx_hash)) is not None:
                return got
        raise ChainError(f"{name}: {tx_hash} is not in a block after {seconds} s")

    def transfer_usdc(self, account: Account, to: str, amount: int) -> Receipt:
        return self.send(account, USDC_CONTRACT, "transfer(address,uint256)", to, amount)

    def approve_usdc(self, account: Account, spender: str, amount: int) -> Receipt:
        return self.send(account, USDC_CONTRACT, "approve(address,uint256)", spender, amount)


def usdc_transfers(receipt: Receipt) -> list[Transfer]:
    """The USDC `Transfer`s in a receipt, in order."""
    return [
        Transfer(address_of(int(log.topics[1], 16)), address_of(int(log.topics[2], 16)), int(log.data, 16))
        for log in receipt.logs
        if log.is_from(USDC_CONTRACT) and len(log.topics) == 3 and log.topics[0] == TRANSFER_TOPIC
    ]
