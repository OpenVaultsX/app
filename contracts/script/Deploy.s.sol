// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";

import {FeeRouter} from "../src/FeeRouter.sol";
import {OpenVault} from "../src/OpenVault.sol";
import {OpenVaultOps} from "../src/OpenVaultOps.sol";
import {OpenVaultQueue} from "../src/OpenVaultQueue.sol";
import {OpenVaultStop} from "../src/OpenVaultStop.sol";
import {VaultAccount} from "../src/VaultAccount.sol";
import {VaultAccountFactory} from "../src/VaultAccountFactory.sol";
import {VaultFactory} from "../src/VaultFactory.sol";

/// @notice Deploys FeeRouter, the OpenVault implementation and VaultFactory, then writes the addresses to
///         `deployments/<chainId>.json` for the web app.
/// @dev Config comes from the environment (this script is the settings bootstrap):
///      OWNER (multisig), CREATION_FEE (HYPE, 18 decimals, e.g. 1.5e15), PLATFORM_FEE_SHARE_BPS,
///      PLATFORM_ENTRY_FEE_BPS (platform fee on deposits into our vaults, default 5), BUILDER, BUILDER_MAX_FEE_RATE,
///      ACCOUNT_ENTRY_FEE_BPS (platform fee on deposits into native Hyperliquid vaults through us, default 0).
///      Run: forge script script/Deploy.s.sol --rpc-url hyperliquid_testnet --broadcast --account <keystore>
contract Deploy is Script {
    function run() external returns (VaultFactory factory) {
        address owner = vm.envAddress("OWNER");
        uint256 creationFee = vm.envUint("CREATION_FEE");
        uint16 platformFeeShareBps = uint16(vm.envUint("PLATFORM_FEE_SHARE_BPS"));
        uint16 platformEntryFeeBps = uint16(vm.envOr("PLATFORM_ENTRY_FEE_BPS", uint256(5)));
        address builder = vm.envOr("BUILDER", address(0));
        uint64 builderMaxFeeRate = uint64(vm.envOr("BUILDER_MAX_FEE_RATE", uint256(0)));
        uint16 accountEntryFeeBps = uint16(vm.envOr("ACCOUNT_ENTRY_FEE_BPS", uint256(0)));

        vm.startBroadcast();
        FeeRouter feeRouter = new FeeRouter(owner);
        OpenVault implementation =
            new OpenVault(address(new OpenVaultOps()), address(new OpenVaultQueue()), address(new OpenVaultStop()));
        factory = new VaultFactory(
            address(implementation),
            owner,
            payable(address(feeRouter)),
            creationFee,
            platformFeeShareBps,
            platformEntryFeeBps,
            builder,
            builderMaxFeeRate
        );
        VaultAccountFactory accountFactory =
            new VaultAccountFactory(address(new VaultAccount()), owner, address(feeRouter), accountEntryFeeBps);
        vm.stopBroadcast();

        string memory key = "deployment";
        vm.serializeUint(key, "chainId", block.chainid);
        vm.serializeUint(key, "startBlock", block.number);
        vm.serializeAddress(key, "feeRouter", address(feeRouter));
        vm.serializeAddress(key, "implementation", address(implementation));
        vm.serializeAddress(key, "accountFactory", address(accountFactory));
        string memory json = vm.serializeAddress(key, "factory", address(factory));
        string memory path = string.concat(vm.projectRoot(), "/deployments/", vm.toString(block.chainid), ".json");
        vm.writeJson(json, path);

        console.log("VaultFactory", address(factory));
        console.log("FeeRouter", address(feeRouter));
        console.log("VaultAccountFactory", address(accountFactory));
        console.log("Written to", path);
    }
}
