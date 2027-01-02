"""The signer: a keystore password never shows in a process's arguments, in a repr or on disk."""

from __future__ import annotations

import os
import unittest

from openvaults.chain import Account, Secret


class Secrets(unittest.TestCase):
    def test_secret_is_read_from_the_start_each_time(self) -> None:
        secret = Secret("hunter2")
        fd = secret.descriptor()
        self.assertEqual(os.read(fd, 100), b"hunter2")
        # cast opens the descriptor's path once per call: each call starts from the beginning.
        self.assertEqual(os.read(secret.descriptor(), 100), b"hunter2")
        self.assertTrue(os.get_inheritable(fd))
        self.assertNotIn("hunter2", repr(secret))
        self.assertNotIn("hunter2", str(secret))
        secret.close()
        with self.assertRaises(OSError):
            os.read(fd, 1)

    def test_account_keeps_the_password_out_of_its_flags_and_repr(self) -> None:
        account = Account("0x" + "ab" * 20, ("--account", "w1"), Secret("hunter2"))
        self.assertNotIn("hunter2", " ".join(account.flags))
        self.assertNotIn("hunter2", repr(account))
        flags, fds = account.signing()
        self.assertEqual(flags[:3], ("--account", "w1", "--password-file"))
        self.assertTrue(flags[3].startswith("/dev/fd/"))
        self.assertEqual(len(fds), 1)
        self.assertEqual(f"/dev/fd/{fds[0]}", flags[3])
        account.close()

    def test_account_without_a_secret_signs_with_its_flags_alone(self) -> None:
        account = Account("0x" + "ab" * 20, ("--keystore", "/k", "--password-file", "/p"))
        self.assertEqual(account.signing(), (("--keystore", "/k", "--password-file", "/p"), ()))
        account.close()
