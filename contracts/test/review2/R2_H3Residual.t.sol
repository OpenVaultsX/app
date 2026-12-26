// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Second review, H-3 residual. The fix made "fits one call" count only perp slices of 10 USD or more, so a
///         flat 9th market no longer forced the unmeasured path. But the count was still the leader's to set: eight
///         dust-sized positions (100 USD each, a 0.25% exposure) in other listed markets, opened more than
///         `coreCreditBlocks` before an exit, made every large exit count 9 slices, so it was `UNMEASURED` and its
///         whole hold was kept at once; and the leader's own second address, leaving right after one no-fill order of
///         the leader, got its whole hold back (the leader exception).
///
///         Fixed: a round is measured over all its calls (baseline before the first, expected USD and the positions
///         hash summed over the calls, settled after the last), whatever the number of slices; a round waits for a
///         quiet account before its baseline, so the leader's order before an exit only delays it; and a window that
///         cannot be measured keeps one fixed estimate from every withdrawer alike, leader or not.
contract R2H3ResidualTest is VaultTestBase {
    uint8 internal constant IOC = 3;
    uint32 internal constant COUNT = 9;

    function setUp() public override {
        super.setUp();
        PrecompileLib.PerpAssetInfo memory info = PrecompileLib.PerpAssetInfo({
            coin: "TEST", marginTableId: 52, szDecimals: 2, maxLeverage: 10, onlyIsolated: false
        });
        for (uint32 i = 0; i < COUNT; i++) {
            if (i > 0) hyperCore.registerPerpAssetInfo(HYPE_PERP + i, info);
            _mockOraclePx(HYPE_PERP + i, HYPE_ORACLE_RAW);
            CoreSimulatorLib.setMarkPx(HYPE_PERP + i, HYPE_ORACLE_RAW);
        }
    }

    /// @dev Strict vault listing 9 perps (site defaults: 2% close band, 0.1% close fee), no performance fee. The leader
    ///      holds ~20,000 of shares and Alice 20,000; the leader is long 3,160 HYPE (79,000 USD, ~2x) through the
    ///      vault's own IOCs.
    function _vault() internal returns (OpenVault vault) {
        VaultParams memory p = _params(TradingMode.Strict);
        p.markets = new uint32[](COUNT);
        for (uint32 i = 0; i < COUNT; i++) {
            p.markets[i] = HYPE_PERP + i;
        }
        p.performanceFeeBps = 0;
        p.maxDrawdownBps = 10_000;
        vault = _createVault(p);
        _deposit(vault, leader, 19_000e6);
        _deposit(vault, alice, 20_000e6);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 5);
        for (uint256 i = 0; i < 4; i++) {
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, true, 25.2e8, 790e8, false, IOC, 0);
            _nextBlocks(1);
        }
        assertEq(PrecompileLib.position(address(vault), HYPE_PERP).szi, 316_000, "3,160 HYPE long");
    }

    /// @dev The leader's eight dust positions: 4 units (100 USD) on each other listed perp.
    function _dust(OpenVault vault) internal {
        for (uint32 i = 1; i < COUNT; i++) {
            CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP + i, 5);
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP + i, true, 25.2e8, 4e8, false, IOC, 0);
        }
        _nextBlocks(1);
        for (uint32 i = 1; i < COUNT; i++) {
            assertEq(PrecompileLib.position(address(vault), HYPE_PERP + i).szi, 400, "100 USD");
        }
    }

    /// @dev Past the leader-activity window, ten minutes into the next hour (no funding boundary in the test).
    function _quiet() internal {
        _nextBlocks(_creditBlocks() + 2);
        vm.warp((block.timestamp / 1 hours + 1) * 1 hours + 600);
    }

    function _value(OpenVault vault, address who) internal view returns (uint256) {
        return vault.balanceOf(who) * vault.sharePrice() / 1e30;
    }

    /// @dev Pays every record the way the site does, until nothing is owed; returns what `who` received.
    function _drive(OpenVault vault, address who, uint256 before) internal returns (uint256) {
        for (uint256 i = 0; i < 30 && vault.totalOwed() > 0; i++) {
            for (uint256 id = 0; id < vault.nextWithdrawalId(); id++) {
                vm.prank(keeper);
                try vault.processWithdrawal(id, new uint32[](0)) {} catch {}
            }
            _nextBlocks(2);
        }
        assertEq(vault.totalOwed(), 0, "all paid");
        return usdc.balanceOf(who) - before;
    }

    /// @notice Same vault, same exit (all of Alice's shares, ~half the vault), with and without the leader's eight
    ///         dust positions. Was: with them the exit counted 9 slices, was `UNMEASURED` and its whole hold (~4% of
    ///         the exit) was kept at once, for the leader. Fixed: the round goes out over two calls and is measured as
    ///         one; Alice gets the hold back in both cases (the simulator fills at the mark), the dust costing her only
    ///         the close fee on its slices.
    function test_fixed_H3residual_dustPositions_roundMeasuredOverTwoCalls() public {
        OpenVault vault = _vault();
        uint256 snap = vm.snapshotState();

        // A: no dust. One call, measured; the hold comes back as a refund record.
        _quiet();
        uint256 leaderBefore = _value(vault, leader);
        uint256 shares = vault.balanceOf(alice);
        uint256 before = usdc.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        uint256 heldA = vault.totalHeld();
        assertGt(heldA, 0, "A: held until measured");
        uint256 receivedA = _drive(vault, alice, before);
        assertEq(vault.nextWithdrawalId(), id + 2, "A: measured, a refund record");
        uint256 leaderGainA = _value(vault, leader) - leaderBefore;
        vm.revertToState(snap);

        // B: the leader's eight dust positions, opened well before the exit.
        _dust(vault);
        _quiet();
        leaderBefore = _value(vault, leader);
        shares = vault.balanceOf(alice);
        before = usdc.balanceOf(alice);
        vm.prank(alice);
        id = vault.withdraw(shares, 0, new uint32[](0));
        assertGt(vault.totalHeld(), heldA, "B: held until measured (not kept at once)");
        assertEq(vault.closeCost(id).sentBlock, type(uint64).max - 1, "B: waits to go out");
        uint256 receivedB = _drive(vault, alice, before);
        assertEq(vault.nextWithdrawalId(), id + 2, "B: measured over its calls, a refund record");
        uint256 leaderGainB = _value(vault, leader) - leaderBefore;

        emit log_named_decimal_uint("hold on Alice's exit, no dust        ", heldA, 6);
        emit log_named_decimal_uint("Alice received, no dust (measured)    ", receivedA, 6);
        emit log_named_decimal_uint("Alice received, 8 dust positions      ", receivedB, 6);
        emit log_named_decimal_uint("leader gain, no dust                  ", leaderGainA, 6);
        emit log_named_decimal_uint("leader gain, 8 dust positions         ", leaderGainB, 6);
        // The dust's close fee (0.1% of 8 x 50 USD) and its measured taker fee: under 2 USDC.
        assertApproxEqAbs(receivedB, receivedA, 2e6, "nothing forfeited");
        assertApproxEqAbs(leaderGainB, leaderGainA, 2e6, "the leader gains nothing from the dust");
    }

    /// @notice Was: the dust let the leader choose who pays. Alice, leaving while the leader was quiet, forfeited
    ///         ~2.7%; the leader's second address (Bob), leaving right after one no-fill order of the leader, got the
    ///         whole hold back. Fixed: the order only delays Bob's round by `coreCreditBlocks`; both rounds are
    ///         measured and both pay the same.
    function test_fixed_H3residual_leaderAltPaysTheSame() public {
        OpenVault vault = _vault();
        _deposit(vault, bob, 20_000e6);
        _dust(vault);
        _quiet();
        uint256 snap = vm.snapshotState();

        // Alice leaves while the leader is quiet.
        uint256 shares = vault.balanceOf(alice);
        uint256 worth = _value(vault, alice);
        uint256 before = usdc.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        uint256 aliceLost = worth - _drive(vault, alice, before);
        assertEq(vault.nextWithdrawalId(), id + 2, "Alice: measured");
        vm.revertToState(snap);

        // The leader's alt (Bob, same size) leaves right after a no-fill order of the leader.
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, 24.8e8, 1e6, false, IOC, 0);
        shares = vault.balanceOf(bob);
        worth = _value(vault, bob);
        before = usdc.balanceOf(bob);
        vm.prank(bob);
        id = vault.withdraw(shares, 0, new uint32[](0));
        assertGt(vault.totalHeld(), 0, "the alt: held like anyone's");
        uint256 bobLost = worth - _drive(vault, bob, before);
        assertEq(vault.nextWithdrawalId(), id + 2, "the alt: measured");

        emit log_named_decimal_uint("Alice (quiet leader) lost  ", aliceLost, 6);
        emit log_named_decimal_uint("leader's alt lost          ", bobLost, 6);
        assertLt(aliceLost, 100e6, "Alice pays the close fee and the measured cost, not the hold");
        assertApproxEqAbs(bobLost, aliceLost, 2e6, "the alt pays the same");
    }

    /// @notice The leader trades in the middle of a round (between its two calls): the window cannot be measured.
    ///         Every withdrawer then keeps the same fixed estimate (half the worst case, at most 5% of the exit),
    ///         Alice and the leader's alt alike; neither the whole hold nor nothing.
    function test_fixed_H3residual_leaderTradesInTheWindow_sameEstimateForAnyone() public {
        OpenVault vault = _vault();
        _deposit(vault, bob, 20_000e6);
        _dust(vault);
        _quiet();
        uint256 snap = vm.snapshotState();

        uint256[2] memory kept;
        address[2] memory who = [alice, bob];
        for (uint256 k = 0; k < 2; k++) {
            uint256 shares = vault.balanceOf(who[k]);
            vm.prank(who[k]);
            uint256 id = vault.withdraw(shares, 0, new uint32[](0));
            uint256 held = vault.closeCost(id).held;
            _nextBlocks(_creditBlocks() + 1);
            vm.prank(keeper);
            vault.closeFor(id, new uint32[](0));
            assertEq(vault.closeCost(id).sentBlock, type(uint64).max - 2, "first call out, more to come");
            // The leader's order between the round's two calls.
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, true, 24.8e8, 1e6, false, IOC, 0);
            vm.prank(keeper);
            vault.closeFor(id, new uint32[](0));
            uint256 keep = vault.closeCost(id).keep;
            assertEq(keep, held / 2, "half the worst case");
            uint256 next = vault.nextWithdrawalId();
            for (uint256 i = 0; i < 3 * _creditBlocks() && vault.closeCost(id).held != 0; i++) {
                _nextBlocks(1);
                vm.prank(keeper);
                vault.processWithdrawal(id, new uint32[](0));
            }
            assertEq(vault.closeCost(id).held, 0, "settled");
            assertEq(vault.withdrawal(next).assets, held - keep, "the refund: all but the fixed estimate");
            kept[k] = keep;
            vm.revertToState(snap);
        }
        assertApproxEqRel(kept[0], kept[1], 0.001e18, "the same estimate for Alice and the leader's alt");
    }
}
