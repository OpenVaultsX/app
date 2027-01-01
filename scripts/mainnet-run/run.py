#!/usr/bin/env python3
"""The OpenVaults mainnet test run (docs/MAINNET_RUN.md): `python3 run.py --help` lists the commands."""

import os
import sys

from openvaults.cli import main

if __name__ == "__main__":
    main(sys.argv[1:], os.environ)
