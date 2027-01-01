"""`status` and `export` from the record alone; the export names wallets by role."""

from __future__ import annotations

import re
import unittest
from typing import ClassVar

from openvaults import report
from openvaults.record import RunRecord, Step
from tests import RUN_RECORD


class Report(unittest.TestCase):
    record: ClassVar[RunRecord]

    @classmethod
    def setUpClass(cls) -> None:
        cls.record = RunRecord.load(RUN_RECORD)

    def test_status_shows_every_step(self) -> None:
        lines = report.status_lines(self.record)
        self.assertEqual([line.split()[0] for line in lines[: len(Step)]], [s.value for s in Step])
        self.assertIn("22 of 22 steps passed", lines[len(Step)])

    def test_the_export_names_wallets_by_role_and_keeps_the_vaults(self) -> None:
        text = report.export_markdown(self.record, local=False)
        addresses = set(re.findall(r"0x[0-9a-fA-F]{40}(?![0-9a-fA-F])", text))
        public = {v.address for v in self.record.vaults.values()} | {self.record.meta.factory}
        self.assertTrue(addresses <= public, addresses - public)
        for role, address in self.record.wallets.items():
            self.assertNotIn(address, text, role)

    def test_an_unknown_address_is_hidden(self) -> None:
        clean = report.Redactor({"W1": "0x" + "11" * 20}, ["0x" + "aa" * 20])
        self.assertEqual(
            clean(f"{'0x' + '11' * 20} {'0x' + 'aa' * 20} {'0x' + 'bb' * 20} 0x{'cc' * 32}"), f"W1 {'0x' + 'aa' * 20} 0x… 0x{'cc' * 32}"
        )


if __name__ == "__main__":
    unittest.main()
