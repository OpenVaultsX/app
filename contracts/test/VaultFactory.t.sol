// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {FeeRouter} from "../src/FeeRouter.sol";
import {OpenVault} from "../src/OpenVault.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {IOpenVault} from "../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

contract VaultFactoryTest is VaultTestBase {
    function test_createVault_takesHypeFeeAndSeedsLeader() public {
        uint256 usdcBefore = usdc.balanceOf(leader);
        uint256 hypeBefore = leader.balance;

        vm.prank(leader);
        OpenVault vault = OpenVault(payable(factory.createVault{value: CREATION_FEE}(_params(TradingMode.Agent), SEED)));

        assertEq(usdc.balanceOf(leader), usdcBefore - SEED, "leader paid the seed");
        assertEq(leader.balance, hypeBefore - CREATION_FEE, "leader paid the HYPE fee");
        assertEq(address(feeRouter).balance, CREATION_FEE, "fee kept in the router");
        assertEq(vault.balanceOf(leader), 1000e18 - vault.DEAD_SHARES(), "seed shares");
        assertEq(vault.balanceOf(vault.DEAD_ADDRESS()), vault.DEAD_SHARES(), "dead shares");
        assertEq(vault.leader(), leader);
        assertEq(vault.name(), "Alpha Vault");
        assertTrue(factory.isVault(address(vault)));
    }

    function test_createVault_requiresTheFee() public {
        VaultParams memory params = _params(TradingMode.Agent);
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InsufficientFee.selector, CREATION_FEE));
        factory.createVault{value: CREATION_FEE - 1}(params, SEED);
    }

    function test_createVault_extraHypeGoesToCoreGas() public {
        vm.prank(leader);
        OpenVault vault =
            OpenVault(payable(factory.createVault{value: CREATION_FEE + 1e18}(_params(TradingMode.Agent), SEED)));
        assertEq(address(feeRouter).balance, CREATION_FEE);
        _nextBlocks(1);
        assertEq(hyperCore.readSpotBalance(address(vault), 150).total, 1e8, "1 HYPE on the vault's Core spot");
    }

    function test_createVault_requiresMinCoreGas() public {
        vm.prank(leader);
        vm.expectRevert();
        factory.setMinCoreGas(0.05e18);
        vm.prank(owner);
        factory.setMinCoreGas(0.05e18);
        assertEq(factory.minCoreGas(), 0.05e18);

        VaultParams memory params = _params(TradingMode.Agent);
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InsufficientCoreGas.selector, CREATION_FEE + 0.05e18));
        factory.createVault{value: CREATION_FEE + 0.05e18 - 1}(params, SEED);

        vm.prank(leader);
        OpenVault vault = OpenVault(payable(factory.createVault{value: CREATION_FEE + 0.05e18}(params, SEED)));
        _nextBlocks(1);
        assertEq(hyperCore.readSpotBalance(address(vault), 150).total, 0.05e8, "0.05 HYPE on the vault's Core spot");
    }

    function test_createVault_activatesCoreAccount() public {
        vm.prank(leader);
        OpenVault vault = OpenVault(payable(factory.createVault{value: CREATION_FEE}(_params(TradingMode.Agent), SEED)));

        // The whole seed is bridged. Within the creation block it is on its way and counted as such; from the next
        // block it is margin, less the 1 USDC HyperCore keeps for the new account.
        assertEq(usdc.balanceOf(address(vault)), 0, "seed went to HyperCore");
        assertEq(vault.netAssets(), int256(SEED), "in flight");
        vm.expectRevert(IOpenVault.CoreAccountMissing.selector);
        vault.activate();
        _nextBlocks(1);
        assertEq(hyperCore.readPerpBalance(address(vault), HLConstants.DEFAULT_PERP_DEX), SEED - 1e6);
        assertEq(vault.netAssets(), int256(SEED - 1e6));
    }

    function test_activate_approvesBuilderAndRegistersAgent() public {
        VaultParams memory params = _params(TradingMode.Agent);
        vm.prank(leader);
        OpenVault vault = OpenVault(payable(factory.createVault{value: CREATION_FEE}(params, SEED)));
        _nextBlocks(1);

        vm.expectEmit(true, false, false, true, CORE_WRITER);
        emit RawAction(
            address(vault), _action(HLConstants.APPROVE_BUILDER_FEE_ACTION, abi.encode(BUILDER_MAX_FEE, builder))
        );
        vm.expectEmit(true, false, false, true, CORE_WRITER);
        emit RawAction(
            address(vault), _action(HLConstants.ADD_API_WALLET_ACTION, abi.encode(params.initialAgent, "leader"))
        );
        vault.activate();

        assertTrue(vault.activated());
        assertEq(vault.agent(), params.initialAgent);
        assertTrue(vault.usedAgent(params.initialAgent));
        vm.expectRevert(IOpenVault.AlreadyActivated.selector);
        vault.activate();
    }

    function test_createVault_rejectsBadParams() public {
        VaultParams memory params = _params(TradingMode.Agent);
        vm.startPrank(leader);

        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "seed"));
        factory.createVault{value: CREATION_FEE}(params, 10e6);

        params.performanceFeeBps = 6000;
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "performanceFeeBps"));
        factory.createVault{value: CREATION_FEE}(params, SEED);

        params = _params(TradingMode.Agent);
        params.entryFeeBps = 200;
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "entryFeeBps"));
        factory.createVault{value: CREATION_FEE}(params, SEED);

        params = _params(TradingMode.Agent);
        params.closeSlippageBps = 0;
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "closeSlippageBps"));
        factory.createVault{value: CREATION_FEE}(params, SEED);

        params = _params(TradingMode.Strict);
        params.markets = new uint32[](0);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "markets"));
        factory.createVault{value: CREATION_FEE}(params, SEED);
    }

    function test_implementationCannotBeUsed() public {
        OpenVault implementation = OpenVault(payable(factory.implementation()));
        vm.expectRevert();
        implementation.activate();
        assertEq(implementation.leader(), address(0));
    }

    function test_ownerSetters() public {
        vm.startPrank(owner);
        factory.setCreationFee(5e18);
        factory.setPlatformFeeShare(1000);
        factory.setBuilder(address(0), 0);
        vm.stopPrank();

        assertEq(factory.creationFee(), 5e18);
        assertEq(factory.platformFeeShareBps(), 1000);
        assertEq(factory.builder(), address(0));

        vm.prank(alice);
        vm.expectRevert();
        factory.setCreationFee(0);
    }
}

contract FeeRouterTest is VaultTestBase {
    function test_ownerWithdrawsCollectedHype() public {
        _createVault(TradingMode.Agent);
        _createVault(TradingMode.Strict);
        assertEq(address(feeRouter).balance, 2 * CREATION_FEE);

        address payable treasury = payable(makeAddr("treasury"));
        vm.prank(owner);
        feeRouter.withdrawHype(treasury, 15e18);

        assertEq(treasury.balance, 15e18);
        assertEq(address(feeRouter).balance, 5e18);
    }

    function test_onlyOwnerWithdraws() public {
        _createVault(TradingMode.Agent);
        vm.prank(alice);
        vm.expectRevert();
        feeRouter.withdrawHype(payable(alice), 1e18);

        vm.prank(alice);
        vm.expectRevert();
        feeRouter.withdraw(usdc, alice, 1);
    }

    function test_ownerWithdrawsTokens() public {
        deal(address(usdc), address(feeRouter), 50e6);
        vm.prank(owner);
        feeRouter.withdraw(usdc, owner, 50e6);
        assertEq(usdc.balanceOf(owner), 50e6);
    }

    function test_withdrawHype_revertsIfRecipientRejects() public {
        _createVault(TradingMode.Agent);
        vm.prank(owner);
        vm.expectRevert(FeeRouter.TransferFailed.selector);
        feeRouter.withdrawHype(payable(address(usdc)), 1e18);
    }
}
