"""Keystores for the extra participants of a run (made by `cast wallet new`, worthless until funded), funding them
and sweeping them back."""

from __future__ import annotations

import os
import secrets

from .chain import USDC, Account, Chain, cast
from .types import Balances


def new_keystore(folder: str, name: str) -> Account:
    """A keystore `name` in `folder` (0700) with a random password in `folder/password` (0600), or the existing one."""
    os.makedirs(folder, mode=0o700, exist_ok=True)
    password = os.path.join(folder, "password")
    if not os.path.exists(password):
        with open(os.open(password, os.O_WRONLY | os.O_CREAT, 0o600), "w") as f:
            f.write(secrets.token_hex(16))
    path = os.path.join(folder, name)
    if not os.path.exists(path):
        with open(password) as f:
            cast("wallet", "new", folder, name, "--unsafe-password", f.read())
    return Account.keystore(path, password)


def balances(chain: Chain, who: str) -> Balances:
    return Balances(chain.usdc(who), chain.hype(who))


def fund(chain: Chain, sender: Account, to: str, usdc: int, hype: int) -> None:
    """Brings `to` up to `usdc` USDC and `hype` HYPE from `sender` (sends only what is missing)."""
    if (short := usdc - chain.usdc(to)) > 0:
        chain.send(sender, USDC, "transfer(address,uint256)", to, short)
    if (short := hype - chain.hype(to)) > 0:
        chain.send(sender, to, value=short)


def sweep(chain: Chain, account: Account, to: str) -> None:
    """Everything `account` holds on HyperEVM to `to`: the USDC, and the HYPE less what the transfer may cost."""
    if amount := chain.usdc(account.address):
        chain.send(account, USDC, "transfer(address,uint256)", to, amount)
    rest = chain.hype(account.address) - 500_000 * (3 * chain.gas_price() + 2 * 10**8)
    if rest > 0:
        chain.send(account, to, value=rest)
