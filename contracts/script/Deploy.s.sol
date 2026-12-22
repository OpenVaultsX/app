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
import {VaultProfiles} from "../src/VaultProfiles.sol";

/// @notice Deploys FeeRouter, the OpenVault implementation, VaultFactory, VaultAccountFactory and VaultProfiles, then
///         writes the addresses to `deployments/<chainId>.json` for the web app. VaultProfiles comes last, so adding it
///         moved no other address.
/// @dev Config comes from the environment, every value required (no defaults, so nothing is deployed with a value
///      nobody chose): OWNER (multisig), CREATION_FEE (HYPE, 18 decimals, e.g. 1.5e15), MIN_CORE_GAS (HYPE a new
///      vault must get for its HyperCore gas, 18 decimals), PLATFORM_FEE_SHARE_BPS,
///      PLATFORM_ENTRY_FEE_BPS (platform fee on deposits into our vaults), BUILDER (0x0 for none),
///      BUILDER_MAX_FEE_RATE, ACCOUNT_ENTRY_FEE_BPS (platform fee on deposits into native Hyperliquid vaults through us).
///      Run: forge script script/Deploy.s.sol --rpc-url hyperliquid_testnet --broadcast --account <keystore>
contract Deploy is Script {
    function run() external returns (VaultFactory factory) {
        FeeRouter feeRouter;
        OpenVault implementation;
        VaultAccountFactory accountFactory;
        VaultProfiles vaultProfiles;
        // The settings live only in this block, so the stack has room for the addresses written below.
        {
            address owner = vm.envAddress("OWNER");
            uint256 creationFee = vm.envUint("CREATION_FEE");
            uint256 minCoreGas = vm.envUint("MIN_CORE_GAS");
            uint16 platformFeeShareBps = uint16(vm.envUint("PLATFORM_FEE_SHARE_BPS"));
            uint16 platformEntryFeeBps = uint16(vm.envUint("PLATFORM_ENTRY_FEE_BPS"));
            address builder = vm.envAddress("BUILDER");
            uint64 builderMaxFeeRate = uint64(vm.envUint("BUILDER_MAX_FEE_RATE"));
            uint16 accountEntryFeeBps = uint16(vm.envUint("ACCOUNT_ENTRY_FEE_BPS"));

            vm.startBroadcast();
            feeRouter = new FeeRouter(owner);
            implementation =
                new OpenVault(address(new OpenVaultOps()), address(new OpenVaultQueue()), address(new OpenVaultStop()));
            factory = new VaultFactory(
                address(implementation),
                owner,
                payable(address(feeRouter)),
                creationFee,
                minCoreGas,
                platformFeeShareBps,
                platformEntryFeeBps,
                builder,
                builderMaxFeeRate
            );
            accountFactory =
                new VaultAccountFactory(address(new VaultAccount()), owner, address(feeRouter), accountEntryFeeBps);
            vaultProfiles = new VaultProfiles(address(factory));
            vm.stopBroadcast();
        }

        string memory key = "deployment";
        vm.serializeUint(key, "chainId", block.chainid);
        vm.serializeUint(key, "startBlock", block.number);
        vm.serializeAddress(key, "feeRouter", address(feeRouter));
        vm.serializeAddress(key, "implementation", address(implementation));
        vm.serializeAddress(key, "accountFactory", address(accountFactory));
        vm.serializeAddress(key, "vaultProfiles", address(vaultProfiles));
        string memory json = vm.serializeAddress(key, "factory", address(factory));
        string memory path = string.concat(vm.projectRoot(), "/deployments/", vm.toString(block.chainid), ".json");
        vm.writeJson(json, path);

        console.log("VaultFactory", address(factory));
        console.log("FeeRouter", address(feeRouter));
        console.log("VaultAccountFactory", address(accountFactory));
        console.log("VaultProfiles", address(vaultProfiles));
        console.log("Written to", path);
    }
}
