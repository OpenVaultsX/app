"""The harness's unit tests, run in scripts/mainnet-run: `python3 -m unittest discover -s tests`. No network, no chain."""

from __future__ import annotations

import json
from pathlib import Path

HERE = Path(__file__).resolve().parent

FIXTURES = HERE / "fixtures"
# The 31 Dec 2026 mainnet run (22 of 22 steps passed) with every address, hash and block number replaced.
RUN_RECORD = FIXTURES / "run-redacted.json"
MARKETS = HERE.parent / "markets.json"


def load_json(path: Path) -> object:
    with open(path) as f:
        return json.load(f)
