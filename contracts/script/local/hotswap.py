"""DEV ONLY. Swaps the simulated HyperCore's code in a running devnet, keeping its storage.

forge's deployedBytecode leaves immutables zeroed; LocalCore's only immutable is `admin` (the devnet deployer), so
every immutable slot is filled with it before anvil_setCode.
Usage: python3 hotswap.py <rpc> <localCore address> <admin address>  (run from contracts/, after forge build)
"""
import json
import subprocess
import sys

rpc, core, admin = sys.argv[1:4]
artifact = json.load(open("out/LocalCore.sol/LocalCore.json"))
code = bytearray.fromhex(artifact["deployedBytecode"]["object"].removeprefix("0x"))
value = bytes.fromhex(admin.removeprefix("0x").rjust(64, "0"))
for refs in artifact["deployedBytecode"].get("immutableReferences", {}).values():
    for ref in refs:
        code[ref["start"] : ref["start"] + ref["length"]] = value
subprocess.run(["cast", "rpc", "anvil_setCode", core, "0x" + code.hex(), "--rpc-url", rpc], check=True, capture_output=True)
print(f"LocalCore code swapped at {core}")
