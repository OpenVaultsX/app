// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../../src/OpenVault.sol";
import {IOpenVault} from "../../../src/interfaces/IOpenVault.sol";
import {TOKEN_SALE_WAIT, UNTRACKED_PEAK_DECAY_BPS} from "../../../src/types/Constants.sol";
import {TradingMode, VaultParams} from "../../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../../utils/VaultTestBase.sol";

/// @notice Review 19, R19-2 (Medium): after a stop `emergencyClose` sells a tracked token only within the band under
///         its perp oracle, which a depegged or dead book never reaches; `sellUntrackedSpot` a day later sells at the
///         spot price but floored at the highest spot price ever seen (`untrackedPeakPx`), which only rose. Once the
///         price fell more than the band under that peak, no order reached the book, `onlyDust` stayed false and
///         `distribute` reverted `PositionsOpen` for good: a small token locked every holder's USDC. Fixed twice:
///         (1) the floor falls UNTRACKED_PEAK_DECAY_BPS at each sale priced under it, so the sales follow a real fall
///         (or a peak pumped for a block) within a bounded number of steps, while a book pushed down for one step
///         still sells at most that much under the last price seen; (2) the first distribution round waits for the
///         tracked tokens at most TOKEN_SALE_WAIT after the stop, then pays the USDC, and what a later sale fetches is
///         paid in a later round. Perps and HyperCore vaults are still waited for.
contract TokenLeftAtStopRegressionTest is VaultTestBase {
    /// @dev spotPx has 8 - szDecimals = 6 decimals: 25 USD, the HYPE oracle in these tests.
    uint64 internal constant HYPE_SPOT_RAW = 25e6;

    function setUp() public override {
        super.setUp();
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), HYPE_SPOT_RAW);
    }

    function _strictWithHypeSpot() internal returns (OpenVault vault) {
        vm.prank(owner);
        factory.setSpotMarket(HYPE_SPOT, HYPE_PERP, true);
        _nextBlocks(1);
        VaultParams memory params = _params(TradingMode.Strict);
        params.markets = new uint32[](2);
        params.markets[0] = HYPE_PERP;
        params.markets[1] = HYPE_SPOT_ASSET;
        vault = _createVault(params);
    }

    /// @dev A strict vault holding 10 tracked HYPE, stopped while the token's book trades at `spotRaw`.
    function _stoppedWithToken(uint64 spotRaw) internal returns (OpenVault vault) {
        vault = _strictWithHypeSpot();
        _deposit(vault, alice, 5000e6);
        vm.prank(leader);
        vault.trackSpot(HYPE_TOKEN, HYPE_SPOT);
        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, 10e8);
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), spotRaw);
        _stop(vault);
        _nextBlocks(3);
    }

    function _hype(OpenVault vault) internal view returns (uint64) {
        return PrecompileLib.spotBalance(address(vault), HYPE_TOKEN).total;
    }

    /// @dev One `sellUntrackedSpot` step after EMERGENCY_STEP_DELAY; returns whether an order went out.
    function _sellStep(OpenVault vault) internal returns (bool sent) {
        vm.warp(block.timestamp + vault.EMERGENCY_STEP_DELAY());
        _nextBlocks(1);
        try vault.sellUntrackedSpot(HYPE_TOKEN, HYPE_SPOT) {
            sent = true;
        } catch {}
        _nextBlocks(2);
    }

    /// @notice The review's scenario: a first sale at 20 USD sets the peak, the price falls to 18 USD. The floor now
    ///         falls 1% per sale priced under it, so after a few steps the orders reach the book again and the rest
    ///         of the token is sold.
    function test_R19_2_fixed_peakDecaysSalesFollowRealFall() public {
        OpenVault vault = _stoppedWithToken(20e6);
        assertEq(_hype(vault), 10e8, "the stop's oracle-banded sale did not fill");
        vm.warp(block.timestamp + 1 days);
        _sellStep(vault);
        assertEq(_hype(vault), 75e7, "a quarter sold at 20 USD");
        assertEq(vault.untrackedPeakPx(HYPE_TOKEN), 20e8);

        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), 18e6);
        uint256 steps;
        while (_hype(vault) == 75e7 && steps < 20) {
            _sellStep(vault);
            steps++;
        }
        assertLt(_hype(vault), 75e7, "the sales reach the 18 USD book again");
        // 20 × 0.99^k × 0.95 ≤ 18 from k = 6.
        assertLe(steps, 7, "within a bounded number of steps");
        for (uint256 i = 0; i < 20 && _hype(vault) != 0; i++) {
            _sellStep(vault);
        }
        assertLt(_hype(vault), 2e8, "each later step sold its quarter");
    }

    /// @notice A one-block pump of a thin book to 100 USD (the pumper buys a quarter there) sets a fivefold peak on
    ///         an untracked token. The floor comes back down to the 20 USD book in a bounded number of steps
    ///         (100 × 0.99^k × (1 − band) ≤ 20: about 160, under three hours at one a minute) and the sales go on.
    function test_R19_2_fixed_pumpedPeakDecays() public {
        OpenVault vault = _createVault(TradingMode.Agent);
        _deposit(vault, alice, 1000e6);
        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, 10e8);
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), 100e6);
        _stop(vault);
        vault.sellUntrackedSpot(HYPE_TOKEN, HYPE_SPOT);
        _nextBlocks(1);
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), 20e6);
        assertEq(vault.untrackedPeakPx(HYPE_TOKEN), 100e8, "the pump set the peak");
        uint256 left = _hype(vault);
        assertEq(left, 75e7, "the pumper bought a quarter");

        uint256 steps;
        while (_hype(vault) == left && steps < 250) {
            _sellStep(vault);
            steps++;
        }
        assertLt(_hype(vault), left, "sold again once the floor came down");
        assertLe(steps, 170, "bounded");
    }

    /// @notice A token no order can sell (its book never reaches the band under the oracle and nobody calls
    ///         `sellUntrackedSpot`) holds the first round only until TOKEN_SALE_WAIT after the stop. The USDC is then
    ///         paid; a later sale of the token is paid in a later round.
    function test_R19_2_fixed_tokenLeftDoesNotLockDistribution() public {
        OpenVault vault = _stoppedWithToken(15e6);
        uint256 stoppedAt = vault.emergencyAt();
        vm.warp(stoppedAt + TOKEN_SALE_WAIT - 2);
        _nextBlocks(1); // one second short of the wait
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.PositionsOpen.selector);
        vault.distribute(10);

        _nextBlocks(1);
        vm.prank(keeper);
        vault.distribute(10); // asks HyperCore for its free USDC
        _nextBlocks(_creditBlocks() + 1);
        uint256 before = usdc.balanceOf(alice);
        vm.prank(keeper);
        assertGt(vault.distribute(10), 0, "the first round pays");
        assertGt(usdc.balanceOf(alice) - before, 4500e6, "alice gets her USDC with the token still held");
        assertEq(_hype(vault), 10e8, "the token is still there");
        uint256 index = vault.paidPerShare();

        // The token sells later at the 15 USD book: its proceeds go to a later round.
        for (uint256 i = 0; i < 4; i++) {
            _sellStep(vault);
        }
        assertLt(_hype(vault), 4e8, "most of the token sold later");
        for (uint256 i = 0; i < 3; i++) {
            _nextBlocks(_creditBlocks() + 1);
            vm.prank(keeper);
            vault.distribute(10);
        }
        assertGt(vault.paidPerShare(), index, "a later round paid the token's proceeds");
    }

    /// @notice The wait covers tracked tokens only: an open perp position still holds the first round after it (an
    ///         Agent-mode stop that lists no market leaves the position open).
    function test_R19_2_control_openPerpStillHoldsFirstRound() public {
        OpenVault vault = _createVault(TradingMode.Agent);
        _deposit(vault, alice, 1000e6);
        _openHypeLong(vault, 40e8);
        _stop(vault);
        vm.warp(vault.emergencyAt() + TOKEN_SALE_WAIT);
        _nextBlocks(_creditBlocks() + 1);
        assertNotEq(PrecompileLib.position(address(vault), HYPE_PERP).szi, 0, "the long is still open");
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.PositionsOpen.selector);
        vault.distribute(10);
    }

    /// @notice Control, the normal path: a token the oracle band sells is sold by the stop's closes and the
    ///         distribution starts at once, long before TOKEN_SALE_WAIT.
    function test_R19_2_control_soldTokenDistributesAtOnce() public {
        OpenVault vault = _stoppedWithToken(HYPE_SPOT_RAW);
        assertLt(_hype(vault) * 25, 10e8, "the stop's close sold the token");
        _distributeAll(vault, 10);
        assertGt(vault.paidPerShare(), 0, "paid");
        assertLt(block.timestamp, vault.emergencyAt() + 1 days, "without waiting");
    }

    /// @notice The purpose the floor was for still holds: once 20 USD was seen, a book pushed to 10 USD for a
    ///         step sells at most one decay step and the band under 20 USD, not at the pushed price.
    function test_R19_2_control_pushedBookStillFloored() public {
        OpenVault vault = _stoppedWithToken(20e6);
        vm.warp(block.timestamp + 1 days);
        _sellStep(vault);
        uint256 left = _hype(vault);
        assertEq(left, 75e7, "a quarter sold at 20 USD");
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), 10e6);
        _sellStep(vault);
        assertEq(_hype(vault), left, "nothing sold into the pushed book");
        assertEq(vault.untrackedPeakPx(HYPE_TOKEN), 20e8 * (10_000 - UNTRACKED_PEAK_DECAY_BPS) / 10_000);
    }
}
