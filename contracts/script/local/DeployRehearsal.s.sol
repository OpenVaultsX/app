// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {console} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";

import {FeeRouter} from "../../src/FeeRouter.sol";
import {ReferralRouter} from "../../src/ReferralRouter.sol";
import {VaultAccount} from "../../src/VaultAccount.sol";
import {VaultAccountFactory} from "../../src/VaultAccountFactory.sol";
import {VaultProfileRegistry} from "../../src/VaultProfileRegistry.sol";
import {Deploy} from "../Deploy.s.sol";

/// @dev An earlier factory's VaultProfiles store as the deploy script reads it: the factory it is bound to.
contract LegacyStoreStandIn {
    address public immutable factory;

    constructor(address factory_) {
        factory = factory_;
    }
}

/// @notice DEV ONLY. Runs the mainnet path of Deploy.s.sol on a fresh local chain that calls itself 999, in the reuse
///         configuration: stand-ins for the live FeeRouter, VaultAccountFactory, ReferralRouter and
///         VaultProfileRegistry (owned by OWNER) are deployed first and passed as FEE_ROUTER, ACCOUNT_FACTORY,
///         REFERRAL_ROUTER and PROFILE_REGISTRY. OWNER and every OLD_FACTORY get placeholder code so the mainnet
///         guards pass (such an old factory reads as open, its owner as OWNER); every LEGACY_PROFILES store gets a
///         stand-in bound to the factory `deployments/previous/` names for it. The registry stand-in already allows
///         every OLD_FACTORY and names every LEGACY_PROFILES store, as the live registry does after the last deploy's
///         batch, so the owner calls hold only what a new factory adds. Then Deploy runs with the caller's
///         environment (deploy.env.example). Nothing here touches a real chain.
///
///         anvil --chain-id 999 --port 8599 &
///         set -a; . ./deploy.env.example; set +a   # then a test OWNER and BUILDER, see the runbook
///         forge script script/local/DeployRehearsal.s.sol --sig "rehearse()" --rpc-url http://127.0.0.1:8599 \
///           --sender 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
///
///         Without --broadcast nothing is sent even to anvil; forge prints each transaction's gas. Outputs go to
///         deployments/rehearsal/ (delete it afterwards).
contract DeployRehearsal is Deploy {
    function rehearse() external {
        require(block.chainid == 999, "start anvil with --chain-id 999");
        address owner = vm.envAddress("OWNER");
        // The live Safe and the old factories are contracts; on a fresh chain they get a stand-in byte of code.
        if (owner.code.length == 0) vm.etch(owner, hex"00");
        address[] memory olds = _addresses("OLD_FACTORY");
        for (uint256 i = 0; i < olds.length; i++) {
            if (olds[i].code.length == 0) vm.etch(olds[i], hex"00");
        }
        address[] memory legacies = _addresses("LEGACY_PROFILES");
        for (uint256 i = 0; i < legacies.length; i++) {
            if (legacies[i].code.length == 0) {
                vm.etch(legacies[i], address(new LegacyStoreStandIn(_boundFactory(legacies[i]))).code);
            }
        }

        vm.startBroadcast();
        FeeRouter feeRouter = new FeeRouter(owner);
        VaultAccountFactory accounts =
            new VaultAccountFactory(address(new VaultAccount()), owner, address(feeRouter), 1);
        ReferralRouter referralRouter = new ReferralRouter(owner, 365 days, 30 days);
        VaultProfileRegistry registry = new VaultProfileRegistry(owner);
        vm.stopBroadcast();
        // What the live registry holds already (read-only state for the script; not a transaction of the deploy).
        vm.startPrank(owner);
        for (uint256 i = 0; i < olds.length; i++) {
            registry.setFactory(olds[i], true);
        }
        for (uint256 i = 0; i < legacies.length; i++) {
            registry.setLegacy(legacies[i], true);
        }
        vm.stopPrank();
        console.log("Stand-in FeeRouter", address(feeRouter));
        console.log("Stand-in VaultAccountFactory", address(accounts));
        console.log("Stand-in ReferralRouter", address(referralRouter));
        console.log("Stand-in VaultProfileRegistry (allows every OLD_FACTORY)", address(registry));

        vm.setEnv("FEE_ROUTER", vm.toString(address(feeRouter)));
        vm.setEnv("ACCOUNT_FACTORY", vm.toString(address(accounts)));
        vm.setEnv("REFERRAL_ROUTER", vm.toString(address(referralRouter)));
        vm.setEnv("PROFILE_REGISTRY", vm.toString(address(registry)));
        if (!vm.envExists("DEPLOYMENTS_DIR")) vm.setEnv("DEPLOYMENTS_DIR", "deployments/rehearsal");
        _run();
    }

    /// @dev The factory of the deployment in `deployments/previous/` whose `vaultProfiles` is `store`.
    function _boundFactory(address store) internal view returns (address) {
        VmSafe.DirEntry[] memory files = vm.readDir(string.concat(vm.projectRoot(), "/deployments/previous"));
        for (uint256 i = 0; i < files.length; i++) {
            string memory json = vm.readFile(files[i].path);
            if (vm.keyExistsJson(json, ".vaultProfiles") && vm.parseJsonAddress(json, ".vaultProfiles") == store) {
                return vm.parseJsonAddress(json, ".factory");
            }
        }
        revert(string.concat("LEGACY_PROFILES ", vm.toString(store), " is in no deployments/previous/ file"));
    }
}
