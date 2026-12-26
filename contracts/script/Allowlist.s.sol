// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Script, console} from "forge-std/Script.sol";

import {VaultFactory} from "../src/VaultFactory.sol";

/// @notice Allows the spot pairs and HIP-3 dexes in an allowlist file (made by scripts/allowlist.py, reviewed by
///         hand) for strict vaults created from then on. On HyperEVM run it with DRY_RUN=1, which only prints the
///         calls, and send them from the factory owner: setSpotMarket and setHip3Dex read HyperCore's precompiles,
///         which forge's own copy of the chain lacks, so --broadcast fails there before sending anything.
///         FACTORY=0x… ALLOWLIST=script/allowlist/mainnet.json DRY_RUN=1 forge script script/Allowlist.s.sol
///         For a Safe owner use script/SafeBatch.s.sol (Transaction Builder file).
contract Allowlist is Script {
    function run() external {
        VaultFactory factory = VaultFactory(vm.envAddress("FACTORY"));
        string memory json = vm.readFile(vm.envString("ALLOWLIST"));
        uint256[] memory spotIndexes = vm.parseJsonUintArray(json, ".spotIndexes");
        uint256[] memory oraclePerps = vm.parseJsonUintArray(json, ".oraclePerps");
        uint256[] memory dexes = vm.parseJsonUintArray(json, ".hip3DexIndexes");
        require(spotIndexes.length == oraclePerps.length, "spot lists differ");
        bool dryRun = vm.envOr("DRY_RUN", false);

        if (!dryRun) vm.startBroadcast();
        for (uint256 i = 0; i < spotIndexes.length; i++) {
            bytes memory call =
                abi.encodeCall(VaultFactory.setSpotMarket, (uint64(spotIndexes[i]), uint32(oraclePerps[i]), true));
            if (dryRun) console.logBytes(call);
            else factory.setSpotMarket(uint64(spotIndexes[i]), uint32(oraclePerps[i]), true);
        }
        for (uint256 i = 0; i < dexes.length; i++) {
            bytes memory call = abi.encodeCall(VaultFactory.setHip3Dex, (uint32(dexes[i]), true));
            if (dryRun) console.logBytes(call);
            else factory.setHip3Dex(uint32(dexes[i]), true);
        }
        if (!dryRun) vm.stopBroadcast();
        console.log("spot pairs allowed:", spotIndexes.length);
        console.log("HIP-3 dexes allowed:", dexes.length);
    }
}
