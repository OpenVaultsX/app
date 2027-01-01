"""The settings: read once from the command line, the environment and the deployments file."""

from __future__ import annotations

import contextlib
import dataclasses
import io
import json
import tempfile
import unittest
from pathlib import Path

from openvaults.record import Step
from openvaults.settings import HARNESS, MAINNET_RPC, Command, LocalAction, load_settings

DEPLOYMENT = {
    "chainId": 999,
    "factory": "0x" + "f1" * 20,
    "implementation": "0x" + "a1" * 20,
    "feeRouter": "0x" + "fe" * 20,
    "referralRouter": "0x" + "4e" * 20,
    "profileRegistry": "0x" + "9e" * 20,
    "startBlock": 79,
}


class Settings(unittest.TestCase):
    def setUp(self) -> None:
        self.folder = tempfile.TemporaryDirectory()
        self.deployment = Path(self.folder.name) / "999.json"
        self.deployment.write_text(json.dumps(DEPLOYMENT))
        self.env = {"OPENVAULTS_DEPLOYMENT": str(self.deployment)}

    def tearDown(self) -> None:
        self.folder.cleanup()

    def test_the_defaults(self) -> None:
        s = load_settings(["run"], self.env)
        self.assertEqual(
            (s.command, s.local, s.retry, s.rpc_url, s.chain_id, s.gas_cap), (Command.RUN, False, False, MAINNET_RPC, 999, 2_900_000)
        )
        self.assertEqual(s.max_lot_usd, 0.05)
        self.assertEqual(s.log_file, HARNESS / "run.log")
        self.assertEqual(s.run_file.parent, HARNESS / "runs")

    def test_the_deployments_file_is_read_into_the_settings(self) -> None:
        s = load_settings(["status"], self.env)
        assert s.deployments is not None
        self.assertEqual((s.deployments.factory, s.deployments.start_block, s.deployments.account_factory), (DEPLOYMENT["factory"], 79, ""))
        self.assertIsNone(load_settings(["status", "--deployment", str(Path(self.folder.name) / "none.json")], {}).deployments)

    def test_the_command_line_wins_over_the_environment(self) -> None:
        env = {**self.env, "LEADER_KEYSTORE": "from-env"}
        self.assertEqual(load_settings(["run"], env).leader_keystore, "from-env")
        self.assertEqual(load_settings(["run", "--leader", "from-flag"], env).leader_keystore, "from-flag")

    def test_the_options(self) -> None:
        s = load_settings(
            ["run", "--retry", "--skip", "XMR2/USDC,HTAO/USDC", "--rpc", "https://other", "--lock-token", "UMON/USDC"], self.env
        )
        self.assertTrue(s.retry)
        self.assertEqual(s.skip, frozenset({"XMR2/USDC", "HTAO/USDC"}))
        self.assertEqual((s.rpc_url, s.lock_token), ("https://other", "UMON/USDC"))

    def test_steps_by_name(self) -> None:
        s = load_settings(["step", "dust", "stopA"], self.env)
        self.assertEqual((s.command, s.steps), (Command.STEP, (Step.DUST, Step.STOP_A)))
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            load_settings(["step", "nosuchstep"], self.env)

    def test_export_takes_a_path(self) -> None:
        s = load_settings(["export", "~/records/run.md"], self.env)
        self.assertEqual(s.export_path, Path("~/records/run.md").expanduser())

    def test_the_run_file_and_the_keystores(self) -> None:
        s = load_settings(["status", "--run", "/tmp/some-run.json"], {**self.env, "OPENVAULTS_RUN_HOME": "/tmp/keys"})
        self.assertEqual((s.run_file, s.run_home), (Path("/tmp/some-run.json"), Path("/tmp/keys")))
        self.assertEqual(load_settings(["status", "--run", "run-x.json"], self.env).run_file, HARNESS / "runs" / "run-x.json")

    def test_the_local_chain_commands(self) -> None:
        s = load_settings(["local", "depth", "159", "3"], self.env)
        self.assertEqual((s.command, s.local_action, s.local_args, s.local), (Command.LOCAL, LocalAction.DEPTH, (159, 3), False))

    def test_the_settings_are_frozen(self) -> None:
        s = load_settings(["run"], self.env)
        with self.assertRaises(dataclasses.FrozenInstanceError):
            s.retry = True  # type: ignore[misc]


if __name__ == "__main__":
    unittest.main()
