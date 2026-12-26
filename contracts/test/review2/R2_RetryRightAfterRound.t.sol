// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Second review, MEDIUM 1: a retry round waited `closeRetryDelay` after `withdrawal.roundAt`, which for round
///         1 was the withdrawal's own time. A round 1 that waited (more than CLOSES_PER_CALL active assets, another
///         withdrawal's measurement, a busy account, or no call for 30 s) could be followed by a retry in the same
///         block it went out: `_freeCash()` reads HyperCore as of the block's start, so the round-1 closes just sent
///         were not counted, and the retry closed `missing` + 10% again at a doubled band and voided round 1's
///         measurement (the leaver forfeited the whole hold).
///
///         Fixed: `roundAt` is set when a round's last call goes out, and a new round is refused while this
///         withdrawal's measurement runs or within `coreCreditBlocks` of the last close.
contract R2RetryRightAfterRoundTest is VaultTestBase {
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

    /// @dev Strict vault, 9 listed perps: leader seed 1,000, Bob 20,000, Alice 20,000. The leader is long 2,560 HYPE
    ///      (64,000 USD) at 2x leverage, so most of the account is margin (withdrawable ~9,000); eight other markets are
    ///      active and flat (opening IOCs that did not fill), so the vault holds 9 active assets.
    function _vault() internal returns (OpenVault vault) {
        VaultParams memory p = _params(TradingMode.Strict);
        p.markets = new uint32[](COUNT);
        for (uint32 i = 0; i < COUNT; i++) {
            p.markets[i] = HYPE_PERP + i;
        }
        p.performanceFeeBps = 0;
        p.maxDrawdownBps = 10_000;
        vault = _createVault(p);
        _deposit(vault, bob, 20_000e6);
        _deposit(vault, alice, 20_000e6);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 2);
        for (uint256 i = 0; i < 4; i++) {
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, true, 25.2e8, 640e8, false, IOC, 0);
            _nextBlocks(1);
        }
        for (uint32 i = 1; i < COUNT; i++) {
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP + i, true, 24.8e8, 1e8, false, IOC, 0);
        }
        _nextBlocks(_creditBlocks() + 2);
        vm.warp((block.timestamp / 1 hours + 1) * 1 hours + 600);
        (uint32[] memory active,) = vault.activeMarkets(0);
        assertEq(active.length, COUNT, "9 active, 1 holding");
    }

    function _position(OpenVault vault) internal view returns (int64) {
        return PrecompileLib.position(address(vault), HYPE_PERP).szi;
    }

    /// @notice Alice withdraws (~49%); her round is PENDING (9 active assets). Nobody calls for 35 s (past the
    ///         withdrawal's own funds request, which a measured round waits out). Then a caller sends round 1
    ///         (`processWithdrawal`) and, in the same block, tries a retry (`closeFor`): refused (`NotReady`). Round 1 is
    ///         measured and refunded, and only Alice's share is closed, as in the control. A retry also waits
    ///         `closeRetryDelay` after the round went out, and `coreCreditBlocks` after the last close.
    function test_fixed_retryInTheBlockRoundOneGoesOut_refused() public {
        OpenVault vault = _vault();
        int64 start = _position(vault);
        uint256 shares = vault.balanceOf(alice);
        uint256 supply = vault.totalSupply();
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        uint256 held = vault.totalHeld();
        assertGt(held, 0, "PENDING: held until measured");
        (, bool done) = vault.closedInRound(id, HYPE_PERP);
        assertFalse(done, "not sent with the withdrawal (9 active assets)");
        _nextBlocks(_creditBlocks() + 1);
        vm.warp(block.timestamp + 35);
        assertFalse(_paid(vault, id), "unpaid: the vault is mostly margin");
        int64 keep = start - int64(int256(uint256(uint64(start)) * shares / supply));
        uint256 snap = vm.snapshotState();

        // Control: round 1 goes out and is measured; the hold comes back.
        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));
        assertEq(vault.withdrawal(id).roundAt, block.timestamp, "roundAt: when the round went out");
        _nextBlocks(1);
        uint256 next = vault.nextWithdrawalId();
        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));
        assertEq(vault.nextWithdrawalId(), next + 1, "control: measured, refund record");
        int64 controlLeft = _position(vault);
        assertApproxEqAbs(controlLeft, keep, 2, "control: only Alice's share closed");
        vm.revertToState(snap);

        // Was the attack: round 1 and, in the same block, a retry.
        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));
        assertEq(_round(vault, id), 1);
        vm.prank(makeAddr("anyone"));
        vm.expectPartialRevert(IOpenVault.NotReady.selector);
        vault.closeFor(id, new uint32[](0));
        assertEq(_round(vault, id), 1, "no retry in the block round 1 went out");
        _nextBlocks(1);
        next = vault.nextWithdrawalId();
        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));
        assertEq(vault.totalHeld(), 0, "settled");
        assertEq(vault.nextWithdrawalId(), next + 1, "measured: the hold comes back");
        assertApproxEqAbs(_position(vault), keep, 2, "only Alice's share closed");

        // Settled: no retry within `coreCreditBlocks` of the closes nor `closeRetryDelay` of the round (or none needed:
        // the closes freed enough USDC).
        vm.prank(makeAddr("anyone"));
        try vault.closeFor(id, new uint32[](0)) {
            revert("no retry right after the round");
        } catch (bytes memory reason) {
            bytes4 sel = bytes4(reason);
            assertTrue(sel == IOpenVault.NotReady.selector || sel == IOpenVault.NothingToClose.selector, "refused");
        }
        assertEq(_round(vault, id), 1);
    }

    /// @notice The retry guard while this withdrawal's own measurement runs: a strict round whose closes are out and
    ///         not yet settled refuses a new round even after `closeRetryDelay`, until the measurement settles.
    function test_fixed_noRetryWhileOwnMeasurementRuns() public {
        OpenVault vault = _vault();
        uint256 shares = vault.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(keeper);
        vault.closeFor(id, new uint32[](0));
        (, bool done) = vault.closedInRound(id, HYPE_PERP);
        assertTrue(done, "round 1 out");
        assertEq(vault.measuring(), id + 1, "its measurement runs");
        // The closes never land (as if the book were empty): the measurement waits out its window.
        vm.warp(block.timestamp + _retryDelay());
        vm.prank(keeper);
        vm.expectPartialRevert(IOpenVault.NotReady.selector);
        vault.closeFor(id, new uint32[](0));
        assertEq(_round(vault, id), 1);
    }
}
