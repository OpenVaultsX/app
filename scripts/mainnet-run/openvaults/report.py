"""What the record says, for people: `status` in the terminal, `export` as Markdown without wallet addresses (the
records are kept in a private repository; the repository of the harness is public)."""

from __future__ import annotations

import re
from collections.abc import Iterable
from pathlib import Path

from .record import RunRecord, Step, StepStatus
from .units import to_hype, to_usd

ADDRESS = re.compile(r"0x[0-9a-fA-F]{40}(?![0-9a-fA-F])")


def status_lines(record: RunRecord) -> list[str]:
    """A line per step (status, failed checks, transactions) and per vault."""
    out = []
    for step in Step:
        s = record.steps.get(step)
        out.append(f"  {step.value:14} {s.status.value:8} {len(s.failed)} failed checks, {len(s.txs)} txs" if s else f"  {step.value:14} -")
    passed = sum(1 for s in record.steps.values() if s.status is StepStatus.PASSED)
    out.append(f"  {passed} of {len(Step)} steps passed")
    for part, v in record.vaults.items():
        out.append(
            f"  vault {part} {v.name}: {len(v.markets)} markets"
            + (f", listMarkets gas {', '.join(f'{g:,}' for g in v.list_gas)}" if v.list_gas else "")
            + (", started" if v.start_tx else "")
            + (f", stopped (reason {v.stop_reason})" if v.stop_tx else "")
            + (f", dust left {v.dust_left_usd:.4f} USD" if v.dust_left_usd is not None else "")
        )
    return out


class Redactor:
    """Replaces wallet addresses by their role; any other address but the public ones (the vaults, the factory) by a
    placeholder."""

    def __init__(self, wallets: dict[str, str], public: Iterable[str]) -> None:
        self.names = {a.lower(): role for role, a in wallets.items() if a}
        self.public = {a.lower() for a in public}

    def _one(self, match: re.Match[str]) -> str:
        a = match.group(0).lower()
        if a in self.names:
            return self.names[a]
        return match.group(0) if a in self.public else "0x…"

    def __call__(self, text: object) -> str:
        return ADDRESS.sub(self._one, str(text))


def export_markdown(record: RunRecord, local: bool) -> str:
    """The run's record for the site's test-runs tab, with no wallet address in it."""
    date = (record.meta.started_at or "")[:10]
    public = [v.address for v in record.vaults.values()] + ([record.meta.factory] if record.meta.factory else [])
    clean = Redactor(record.wallets, public)
    out = [
        f"# Run on the deployed factory, {date}",
        "",
        f"Factory `{record.meta.factory or ''}` on HyperEVM {'(local model)' if local else 'mainnet'}; script `scripts/mainnet-run/run.py`; "
        "markets of `markets.json`. Wallets are named by role (W1 leader, D1 and D2 depositors, R referrer).",
        "",
        "## Vaults",
        "",
        "| Vault | Name | Address | Markets | Created | Stopped | Dust left (USD) |",
        "| --- | --- | --- | --- | --- | --- | --- |",
    ]
    for part, v in record.vaults.items():
        dust = "" if v.dust_left_usd is None else v.dust_left_usd
        out.append(
            f"| {part} | `{v.name}` | `{v.address}` | {len(v.markets)}: {', '.join(v.markets)} | `{v.tx}` | `{v.stop_tx or ''}` | {dust} |"
        )
    out += ["", "## Steps", "", "| Step | Result | Checks | Transactions |", "| --- | --- | --- | --- |"]
    for step in Step:
        s = record.steps.get(step)
        if s:
            checks = "; ".join(f"{c.result.value} {c.what}" + (f" ({c.got})" if c.got else "") for c in s.checks)
            out.append(f"| {step.value} | {s.status.value} | {checks} | {', '.join(f'`{t.tx}`' for t in s.txs)} |")
    out += [
        "",
        "## Markets",
        "",
        "| Market | Kind | Filled | Sold or closed | Round-trip cost (USD) | Fill prices and slippage (bps) | Dust left (USD) | Trading fee (USD) and shares to FeeRouter / R |",
        "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for name, m in record.markets.items():
        fees = "; ".join(f"{o.fee:.6f}: {o.shares_to_fee_router:.9f} / {o.shares_to_referrer:.9f}" for o in m.orders)
        slip = ", ".join(f"{f.px} ({s} bps)" for f, s in zip(m.fills, m.slippage_bps or [], strict=False)) or "-"
        cost = "" if m.nav_change is None else f"{-m.nav_change:.4f}"
        dust_left = "" if m.dust_left is None else m.dust_left
        out.append(
            f"| {name} | {m.kind} | {'yes' if m.filled else 'no'} | {'yes' if m.closed else 'no'} | {cost} | {slip} | {dust_left} | {fees} |"
        )
    if b := record.meta.budget:
        out += [
            "",
            "## Money",
            "",
            f"W1 needed {b.need_usdc:.0f} USDC and {b.need_hype:.3f} HYPE (HYPE at {b.hype_usd:.2f} USD).",
            "",
            "| Spent for good | How | USD |",
            "| --- | --- | --- |",
        ] + [f"| {x.what} | {x.how} | {x.usd:.2f} |" for x in b.spent]
        if (s0 := record.meta.start) and (s1 := record.meta.end):
            out += [
                "",
                f"Measured: {to_usd(s0.usdc - s1.usdc):.4f} USDC and {to_hype(s0.hype - s1.hype):.6f} HYPE from W1's balances before and after.",
            ]
    return clean("\n".join(out)) + "\n"


def write_export(record: RunRecord, local: bool, path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(export_markdown(record, local))
    return path
