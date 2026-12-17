// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Script} from "forge-std/Script.sol";

import {LocalCore} from "./LocalCore.sol";
import {DevUSDC, LocalCoreWriter, LocalDepositWallet, LocalHypeSink, PrecompileForwarder} from "./LocalSystem.sol";

/// @notice DEV ONLY. Deploys the local HyperCore stand-ins. `scripts/devnet.sh` then copies their code onto the fixed
///         Hyperliquid addresses and deploys the real platform contracts on top.
contract LocalDevnet is Script {
    /// @dev Precompiles the platform reads (low byte of 0x…0800 + kind).
    uint8[12] internal KINDS = [0x00, 0x01, 0x02, 0x03, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0f];

    function run() external {
        vm.startBroadcast();
        LocalCore core = new LocalCore(msg.sender);
        LocalDepositWallet wallet = new LocalDepositWallet(core);
        LocalCoreWriter writer = new LocalCoreWriter(core);
        LocalHypeSink sink = new LocalHypeSink(core);
        DevUSDC usdc = new DevUSDC();

        string memory forwarders = "forwarders";
        string memory list;
        for (uint256 i = 0; i < KINDS.length; i++) {
            PrecompileForwarder forwarder = new PrecompileForwarder(core, KINDS[i]);
            list = vm.serializeAddress(forwarders, vm.toString(uint256(KINDS[i])), address(forwarder));
        }
        list = vm.serializeAddress(forwarders, "16", address(new PrecompileForwarder(core, 0x10)));
        list = vm.serializeAddress(forwarders, "19", address(new PrecompileForwarder(core, 0x13)));
        vm.stopBroadcast();

        string memory key = "local";
        vm.serializeAddress(key, "localCore", address(core));
        vm.serializeAddress(key, "wallet", address(wallet));
        vm.serializeAddress(key, "writer", address(writer));
        vm.serializeAddress(key, "sink", address(sink));
        vm.serializeAddress(key, "usdc", address(usdc));
        string memory json = vm.serializeString(key, "forwarders", list);
        vm.writeJson(json, string.concat(vm.projectRoot(), "/deployments/local-mocks.json"));
    }
}
