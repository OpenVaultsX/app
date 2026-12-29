// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";

import {VaultFactory} from "../src/VaultFactory.sol";
import {VaultProfileRegistry} from "../src/VaultProfileRegistry.sol";
import {VaultProfiles} from "../src/VaultProfiles.sol";

/// @notice Copies every profile of the earlier platforms' VaultProfiles stores into the VaultProfileRegistry, one
///         `importLegacy(store, vault)` per vault that has a profile there and none in the registry yet. Anyone may
///         send these (the registry reads the store itself), so any funded key broadcasts; run it once after the
///         owner-calls batch named the stores (`setLegacy`). Safe to re-run: a vault already imported is skipped.
/// @dev REGISTRY: the VaultProfileRegistry (default: `profileRegistry` of deployments/<chainId>.json).
///      LEGACY_PROFILES: the stores, separated by commas (default: `vaultProfiles` of every file in
///      deployments/previous/ for this chain). DRY_RUN=true lists what would be imported and sends nothing.
///      DEPLOYMENTS_DIR (default "deployments"). Runbook: docs/DEPLOY.md, "New factory on mainnet", 6.9.
contract ImportProfiles is Script {
    function run() external {
        string memory root = string.concat(vm.projectRoot(), "/", vm.envOr("DEPLOYMENTS_DIR", string("deployments")));
        string memory chain = vm.toString(block.chainid);
        bool dryRun = vm.envOr("DRY_RUN", false);

        address registryAddress = vm.envOr("REGISTRY", address(0));
        if (registryAddress == address(0)) {
            registryAddress =
                vm.parseJsonAddress(vm.readFile(string.concat(root, "/", chain, ".json")), ".profileRegistry");
        }
        VaultProfileRegistry registry = VaultProfileRegistry(registryAddress);
        address[] memory stores = vm.envOr("LEGACY_PROFILES", ",", new address[](0));
        if (stores.length == 0) stores = _previousStores(string.concat(root, "/previous"));
        require(stores.length > 0, "no legacy store: set LEGACY_PROFILES or keep deployments/previous");
        console.log("VaultProfileRegistry", registryAddress);

        uint256 imported;
        uint256 skipped;
        for (uint256 s; s < stores.length; s++) {
            VaultProfiles store = VaultProfiles(stores[s]);
            require(registry.isLegacy(address(store)), "store not named by setLegacy yet");
            address[] memory vaults = VaultFactory(address(store.factory())).vaults();
            console.log("Store", address(store), "vaults of its factory", vaults.length);
            for (uint256 i; i < vaults.length; i++) {
                if (!store.hasProfile(vaults[i])) continue;
                if (registry.hasProfile(vaults[i])) {
                    skipped++;
                    continue;
                }
                console.log(dryRun ? "  would import" : "  importing", vaults[i], store.profile(vaults[i]).name);
                if (!dryRun) {
                    vm.broadcast();
                    registry.importLegacy(address(store), vaults[i]);
                }
                imported++;
            }
        }
        console.log(dryRun ? "Would import" : "Imported", imported);
        console.log("Already in the registry (skipped)", skipped);
    }

    /// @dev The `vaultProfiles` of every earlier deployment file of this chain, when the folder exists.
    function _previousStores(string memory dir) internal view returns (address[] memory stores) {
        if (!vm.isDir(dir)) return stores;
        VmSafe.DirEntry[] memory entries = vm.readDir(dir);
        address[] memory found = new address[](entries.length);
        uint256 n;
        for (uint256 i; i < entries.length; i++) {
            if (!vm.isFile(entries[i].path)) continue;
            string memory json = vm.readFile(entries[i].path);
            if (!vm.keyExistsJson(json, ".vaultProfiles") || vm.parseJsonUint(json, ".chainId") != block.chainid) {
                continue;
            }
            found[n++] = vm.parseJsonAddress(json, ".vaultProfiles");
        }
        stores = new address[](n);
        for (uint256 i; i < n; i++) {
            stores[i] = found[i];
        }
    }
}
