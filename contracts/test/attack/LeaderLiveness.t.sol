// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {OpenVault} from "../../src/OpenVault.sol";
import {VaultFactory} from "../../src/VaultFactory.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Liveness: settings that trapped the leader or depositors, kept as regression tests: each passes when the
///         trap is gone.
contract LeaderLivenessTest is VaultTestBase {
    /// @notice L1 fixed: maxOrderNotionalBps must let one order reach HyperCore's 10 USD minimum at the minimum seed
    ///         (100 USDC: 10%). 1 bp is refused; 10% trades a 10 USD order on a 1,000 USDC vault.
    function test_fixed_maxOrderNotionalTooSmallToTrade() public {
        VaultParams memory p = _params(TradingMode.Strict);
        p.maxOrderNotionalBps = 1;
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "maxOrderNotionalBps"));
        factory.createVault{value: CREATION_FEE}(p, SEED);
        p.maxOrderNotionalBps = 10_001;
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "maxOrderNotionalBps"));
        factory.createVault{value: CREATION_FEE}(p, SEED);

        p.maxOrderNotionalBps = 1000;
        OpenVault vault = _createVault(p);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, 25e8, 0.4e8, false, 3, 0); // 10 USD, the exchange minimum
    }

    /// @notice L2 fixed: minLeaderShareBps is capped at 90%, and activation's burn of HyperCore's account fee skips
    ///         the minimum-share check, so a vault at the cap activates and its leader can stop it.
    function test_fixed_minLeaderShare100Percent_seedNotBricked() public {
        VaultParams memory p = _params(TradingMode.Strict);
        p.minLeaderShareBps = 10_000;
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "minLeaderShareBps"));
        factory.createVault{value: CREATION_FEE}(p, SEED);

        p.minLeaderShareBps = 9000;
        vm.prank(leader);
        OpenVault vault = OpenVault(payable(factory.createVault{value: CREATION_FEE}(p, SEED)));
        _nextBlocks(3);
        vault.activate();
        assertTrue(vault.activated());
        _stop(vault);
        uint256 before = usdc.balanceOf(leader);
        _distributeAll(vault, 10);
        assertGt(usdc.balanceOf(leader) - before, 990e6, "the seed came back");
    }

    /// @notice L3 fixed: the lock-up does not outlive a stop. A depositor who deposited just before the stop is paid
    ///         by the distribution like everyone else.
    function test_fixed_lockupOutlivesEmergencyStop() public {
        VaultParams memory p = _params(TradingMode.Strict);
        p.lockupSeconds = 7 days;
        OpenVault vault = _createVault(p);
        _deposit(vault, alice, 1000e6);

        _stop(vault);
        uint256 before = usdc.balanceOf(alice);
        _distributeAll(vault, 10);
        assertGt(vault.lockedUntil(alice), block.timestamp, "still within her lock-up");
        assertApproxEqAbs(usdc.balanceOf(alice) - before, 1000e6, 1e6, "paid anyway");
    }
}
