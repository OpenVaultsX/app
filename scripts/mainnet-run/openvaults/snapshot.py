"""`markets.json` from the public info API: the allowlist's spot pairs with their tokens' decimals and oracle perps, the
four main perps, and the most traded perp of each allowed HIP-3 dex. Public data only, no keys."""

from __future__ import annotations

import json
import time
from pathlib import Path

from . import parse
from .hypercore import InfoClient
from .markets import MarketSnapshot, SnapshotHip3, SnapshotPerp, SnapshotSpot
from .model import HIP3_ASSET_OFFSET

MAIN_PERPS = ("BTC", "ETH", "SOL", "HYPE")


def take(info: InfoClient, allowlist: Path) -> MarketSnapshot:
    with open(allowlist) as f:
        allow = parse.obj(json.load(f), "allowlist")
    spot_meta, perps, mids = info.spot_meta(), info.perps(), info.mids()
    by_name = {p.name: p for p in perps}
    main = tuple(SnapshotPerp(c, by_name[c].index, by_name[c].sz_decimals, mids[c]) for c in MAIN_PERPS)
    spots = []
    for s in (parse.obj(x) for x in parse.items(allow.get("spots"), "spots")):
        pair = spot_meta.pairs[parse.integer(s, "spotIndex")]
        token, oracle = spot_meta.tokens[pair.tokens[0]], perps[parse.integer(s, "oraclePerp")]
        mid = mids.get(pair.name) or mids.get(token.name)
        spots.append(
            SnapshotSpot(
                parse.text(s, "pair"),
                pair.index,
                token.index,
                token.sz_decimals,
                token.wei_decimals,
                oracle.index,
                oracle.name,
                oracle.sz_decimals,
                mid,
                mids[oracle.name],
            )
        )
    dexes = info.dex_names()
    hip3 = []
    for d in (parse.obj(x) for x in parse.items(allow.get("hip3Dexes"), "hip3Dexes")):
        dex = parse.integer(d, "dex")
        listed = [p for p in info.dex_perps(dexes[dex]) if not p.delisted]
        top = max(listed, key=lambda p: (p.day_volume_usd, p.index))
        hip3.append(
            SnapshotHip3(
                dex,
                dexes[dex],
                top.index,
                HIP3_ASSET_OFFSET + dex * 10_000 + top.index,
                top.name,
                top.sz_decimals,
                top.max_leverage,
                top.mark,
                top.oracle,
                round(top.day_volume_usd),
            )
        )
    return MarketSnapshot(time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime()), mids["HYPE"], main, tuple(spots), tuple(hip3))


def write(snapshot: MarketSnapshot, path: Path) -> None:
    with open(path, "w") as f:
        json.dump(snapshot.to_json(), f, indent=1)
