// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {console} from "forge-std/Script.sol";

import {FeeRouter} from "../../src/FeeRouter.sol";
import {VaultAccount} from "../../src/VaultAccount.sol";
import {VaultAccountFactory} from "../../src/VaultAccountFactory.sol";
import {Deploy} from "../Deploy.s.sol";

/// @notice DEV ONLY. Runs the mainnet path of Deploy.s.sol on a fresh local chain that calls itself 999: stand-ins for
///         the live FeeRouter and VaultAccountFactory (owned by OWNER) are deployed first and passed as FEE_ROUTER and
///         ACCOUNT_FACTORY, OWNER and OLD_FACTORY get placeholder code so the mainnet guards pass, then Deploy runs
///         with the caller's environment (deploy/mainnet.env.example). Nothing here touches a real chain.
///
///         anvil --chain-id 999 --port 8599 &
///         set -a; . ../deploy/mainnet.env.example; set +a   # then a test BUILDER, see the runbook
///         forge script script/local/DeployRehearsal.s.sol --sig "rehearse()" --rpc-url http://127.0.0.1:8599 \
///           --sender 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
///
///         Without --broadcast nothing is sent even to anvil; forge prints each transaction's gas. Outputs go to
///         deployments/rehearsal/ (delete it afterwards).
contract DeployRehearsal is Deploy {
    function rehearse() external {
        require(block.chainid == 999, "start anvil with --chain-id 999");
        address owner = vm.envAddress("OWNER");
        // The live Safe and the old factory are contracts; on a fresh chain they get a stand-in byte of code.
        if (owner.code.length == 0) vm.etch(owner, hex"00");
        if (vm.envExists("OLD_FACTORY")) {
            address[] memory olds = vm.envAddress("OLD_FACTORY", ",");
            for (uint256 i = 0; i < olds.length; i++) {
                if (olds[i].code.length == 0) vm.etch(olds[i], hex"00");
            }
        }

        vm.startBroadcast();
        FeeRouter feeRouter = new FeeRouter(owner);
        VaultAccountFactory accounts =
            new VaultAccountFactory(address(new VaultAccount()), owner, address(feeRouter), 1);
        vm.stopBroadcast();
        console.log("Stand-in FeeRouter", address(feeRouter));
        console.log("Stand-in VaultAccountFactory", address(accounts));

        vm.setEnv("FEE_ROUTER", vm.toString(address(feeRouter)));
        vm.setEnv("ACCOUNT_FACTORY", vm.toString(address(accounts)));
        if (!vm.envExists("DEPLOYMENTS_DIR")) vm.setEnv("DEPLOYMENTS_DIR", "deployments/rehearsal");
        _run();
    }
}
