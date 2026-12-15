// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {VaultFactory} from "../src/VaultFactory.sol";
import {FactoryLimits, TradingMode, VaultParams} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

/// @notice Bounds the factory puts on new vaults' closing band, order cap and the leader's minimum share.
contract FactoryBoundsTest is VaultTestBase {
    function _refused(VaultParams memory p, string memory field) internal {
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, field));
        factory.createVault{value: CREATION_FEE}(p, SEED);
    }

    function test_closeSlippage_hasAFloor() public {
        VaultParams memory p = _params(TradingMode.Agent);
        p.closeSlippageBps = factory.MIN_CLOSE_SLIPPAGE_BPS() - 1;
        _refused(p, "closeSlippageBps");
        p.closeSlippageBps = factory.MIN_CLOSE_SLIPPAGE_BPS();
        _createVault(p);
    }

    function test_setLimits_keepsTheFloors() public {
        FactoryLimits memory limits = factory.limits();
        limits.maxCloseSlippageBps = factory.MIN_CLOSE_SLIPPAGE_BPS() - 1;
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "maxCloseSlippageBps"));
        factory.setLimits(limits);

        limits = factory.limits();
        limits.minLeaderShareBps = 5001;
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "minLeaderShareBps"));
        factory.setLimits(limits);
    }

    function test_maxOrderNotional_followsTheMinimumSeed() public {
        VaultParams memory p = _params(TradingMode.Strict);
        // 10 USD of a 100 USDC minimum seed: 10%.
        p.maxOrderNotionalBps = 999;
        _refused(p, "maxOrderNotionalBps");
        p.maxOrderNotionalBps = 1000;
        _createVault(p);

        // A higher minimum seed lowers the floor: 10 USD of 1,000 USDC is 1%.
        FactoryLimits memory limits = factory.limits();
        limits.minSeed = 1000e6;
        vm.prank(owner);
        factory.setLimits(limits);
        p.maxOrderNotionalBps = 100;
        _createVault(p);
    }

    function test_minLeaderShare_cappedAt90Percent() public {
        VaultParams memory p = _params(TradingMode.Agent);
        p.minLeaderShareBps = 9001;
        _refused(p, "minLeaderShareBps");
        p.minLeaderShareBps = 9000;
        _createVault(p);
    }
}
