// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode, VaultParams, Withdrawal} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 12, R12-3: the R11-5 band check (`CoreOrders.filled` → `_inBand`) reads a perp slice as unfilled
///         whenever the market's reference now sits outside the leaver's band from the reference at the send,
///         "whatever the position shows". A close that filled honestly in the send block, followed by an ordinary move
///         against the position within the ten-block window (10 bps for the narrowest band), is cancelled: the
///         leaver's shares come back uncharged, the position stays reduced, the vault paid HyperCore's taker fee on
///         the execution, and the leaver re-requests at once against the smaller position and pays a fraction of the
///         charge. The stayers pay the execution and lose the charge; the leader's leverage was cut without a leaver.
///         Setup as R11_FillReadFromPositions: leader 1,000 + Bob 1,000 + Mallory 18,000, long 2,240 HYPE at 25.
contract R12_BandCancelsHonestFillTest is VaultTestBase {
    uint64 internal constant PX = 25e8;
    address internal mallory = makeAddr("mallory");
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        VaultParams memory p = _params(TradingMode.Strict);
        p.performanceFeeBps = 0;
        vault = _createVault(p);
        _deposit(vault, bob, 1000e6);
        _fund(mallory, 100_000e6);
        _approveVault(vault, mallory);
        _deposit(vault, mallory, 18_000e6);
        _setPx(HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 20);
        for (uint256 i = 0; i < 7; i++) {
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, true, PX, 320e8, false, 3, 0);
            _nextBlocks(1);
        }
        _nextBlocks(_creditBlocks() + 1);
        assertEq(_szi(), 224_000, "2,240 HYPE long");
        // HyperCore's taker fee on the vault's own closes (4.5 bps, in millionths for the simulator).
        CoreSimulatorLib.setPerpMakerFee(450);
    }

    function _szi() internal view returns (int64) {
        return PrecompileLib.position(address(vault), HYPE_PERP).szi;
    }

    function _setPx(uint64 raw) internal {
        _mockOraclePx(HYPE_PERP, raw);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, raw);
    }

    /// FIXED (review 12): a strict vault's slice the leader left alone is read from the position alone, with no band
    /// check: the honest fill followed by a 20 bps move is paid as quoted and charged.
    function test_fixed_R12_3_filledCloseThenA20bpsMove_paidAsQuoted() public {
        uint256 shares = vault.balanceOf(mallory);
        vm.prank(mallory);
        uint256 id = vault.withdraw(shares, 0, 10, new uint32[](0));
        Withdrawal memory w = vault.withdrawal(id);
        uint256 owed = w.assets;
        _nextBlocks(1);
        uint64 part = uint64(uint256(224_000) * w.closeNum / w.closeDen);
        assertEq(uint64(_szi()), 224_000 - part, "her close filled in full");
        _setPx(249_500); // 20 bps under, within the window
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        w = vault.withdrawal(id);
        assertTrue(w.resolved, "resolved");
        assertEq(w.assets, owed, "read as filled: paid as quoted, the charge kept");
        assertEq(vault.balanceOf(mallory), 0, "no shares back");
        _nextBlocks(1);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        assertTrue(vault.withdrawal(id).paid);
    }
}
