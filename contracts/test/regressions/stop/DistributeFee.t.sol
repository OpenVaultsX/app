// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";

import {OpenVault} from "../../../src/OpenVault.sol";
import {IOpenVault} from "../../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../../utils/VaultTestBase.sol";

/// @notice Review 10, finding 1: after a stop, `OpenVaultHolders.distribute` charged each holder the performance fee
///         on their own gain as `_gainFee(index) - _gainFee(last)`, two values rounded down, against a `gross` of
///         `shares * (index - last) / PRICE_SCALE`, also rounded down. For a holding whose share of a later round is
///         under one unit of USDC (`gross == 0`) the fee difference could still round to 1, `gross - fee` underflowed,
///         the call reverted and the cursor never moved past that holder. Fixed by construction: the fee is one
///         formula on the payout (`VaultMath.distributionPayout`), never above the gross.
///
///         Setup: a strict vault, leader 1,000 + Alice 100,000 + Bob 30,000 and forty small holders (10 USDC each,
///         the platform's minimum deposit, in one block). The account gains 30%; the leader keeps all but 40 USDC on
///         HyperEVM, so the first distribution round pays the bulk (past every entry price) and the second, from the
///         40 USDC HyperCore sends over, is small.
///
///         Also finding 22 (the distribution's fee has its own event in USDC, `DistributionFeePaid`) and finding 23
///         (a deposit below the platform's minimum is refused, so dust holders cannot lengthen the rounds).
contract DistributeFeeRegressionTest is VaultTestBase {
    uint256 internal constant SMALL_HOLDERS = 40;

    OpenVault internal vault;
    address[] internal small;

    function setUp() public override {
        super.setUp();
        VaultParams memory params = _params(TradingMode.Strict);
        params.performanceFeeBps = 2000;
        vault = _createVault(params);
        _deposit(vault, alice, 100_000e6);
        _deposit(vault, bob, 30_000e6);
        for (uint256 i = 0; i < SMALL_HOLDERS; i++) {
            address holder = address(uint160(0xD057 + i));
            _fund(holder, 10e6);
            _approveVault(vault, holder);
            vm.prank(holder);
            vault.deposit(10e6, type(uint256).max);
            small.push(holder);
        }
        _nextBlocks(_creditBlocks() + 1);
    }

    /// @dev The holder list as the vault keeps it: the leader (seed), then each depositor in order.
    function _holderAt(uint256 i) internal view returns (address) {
        if (i == 0) return leader;
        if (i == 1) return alice;
        if (i == 2) return bob;
        return small[i - 3];
    }

    /// @dev The account gains 30%, then the leader brings everything but `leaveOnCore` to HyperEVM.
    function _gainAndPark(uint64 leaveOnCore) internal {
        uint64 perp = hyperCore.readPerpBalance(address(vault), 0);
        _setPerpBalance(vault, perp + perp * 30 / 100);
        _nextBlocks(1);
        uint64 now_ = hyperCore.readPerpBalance(address(vault), 0);
        _keepOnEvm(vault, now_ - leaveOnCore);
    }

    /// @dev Drives `distribute(1)` holder by holder; returns the cursor it stuck at (holders.length if it never did)
    ///      and whether a call reverted with an arithmetic panic.
    function _driveOneByOne() internal returns (uint256 stuckAt, bool panicked) {
        uint256 holders = vault.holderCount();
        for (uint256 i = 0; i < holders + 2; i++) {
            vm.prank(keeper);
            try vault.distribute(1) {}
            catch (bytes memory err) {
                if (err.length >= 4 && bytes4(err) == bytes4(0x4e487b71)) {
                    return (vault.distributeCursor(), true);
                }
            }
        }
        return (vault.distributeCursor(), false);
    }

    /// Every holder is paid every round; the fee on each payout is one formula, never above the payout.
    function test_fixed_finding1_feeOnEachPayoutNeverAboveIt_everyHolderPaid() public {
        _gainAndPark(40e6);
        _stop(vault);
        _nextBlocks(1);

        // Round 1: the HyperEVM cash, over every holder; HyperCore's 40 USDC is asked for in the same call.
        vm.prank(keeper);
        uint256 paid = vault.distribute(100);
        assertEq(paid, vault.holderCount(), "round 1 paid everyone");
        uint256 round1 = vault.paidPerShare();
        assertGt(round1, vault.entryPrice(alice), "round 1 is past every entry price: the fee applies from here");
        _nextBlocks(2);

        // Round 2: about 40 USDC over 131,000 shares, 0.0003 USDC per share.
        (uint256 stuckAt, bool panicked) = _driveOneByOne();
        uint256 round2 = vault.paidPerShare();
        assertGt(round2, round1, "round 2 started");
        assertFalse(panicked, "no underflow");
        assertEq(stuckAt, vault.holderCount(), "the cursor went through every holder");
        for (uint256 i = 0; i < vault.holderCount(); i++) {
            assertEq(vault.holderPaidPerShare(_holderAt(i)), round2, "paid round 2");
        }
        // Left set aside: the dead shares' part of each round and one unit of rounding per holder at most.
        assertLe(vault.distributionOwed(), 2000, "set aside and sent, to the dead shares' part and the rounding");

        // Money that arrives later is distributed in a later round.
        _setPerpBalance(vault, 10_000e6);
        _nextBlocks(2);
        vm.prank(keeper);
        vault.distribute(100);
        _nextBlocks(2);
        vm.prank(keeper);
        assertEq(vault.distribute(100), vault.holderCount(), "round 3 paid everyone");
        assertLt(hyperCore.readPerpBalance(address(vault), 0), 1e6, "nothing left on HyperCore");
    }

    /// Finding 22, fixed: the distribution's fee has its own event, in USDC (`DistributionFeePaid`); the shares event
    /// `PerformanceFeeTaken` is a withdrawal's alone.
    function test_fixed_finding22_distributionFeeHasItsOwnEventInUsdc() public {
        _gainAndPark(40e6);
        _stop(vault);
        _nextBlocks(1);
        vm.recordLogs();
        vm.prank(keeper);
        vault.distribute(3);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 found;
        for (uint256 i = 0; i < logs.length; i++) {
            assertTrue(logs[i].topics[0] != IOpenVault.PerformanceFeeTaken.selector, "no shares event here");
            if (logs[i].topics[0] != IOpenVault.DistributionFeePaid.selector) continue;
            (uint256 leaderPart, uint256 platformPart) = abi.decode(logs[i].data, (uint256, uint256));
            // Alice's fee: 20% of a 30% gain on 100,000 = about 6,000 USDC, as USDC (6 decimals).
            if (address(uint160(uint256(logs[i].topics[1]))) == alice) {
                assertApproxEqRel(leaderPart + platformPart, 6000e6, 0.01e18, "USDC, 6 decimals");
                found++;
            }
        }
        assertEq(found, 1, "Alice's fee event");
    }

    /// Finding 23, fixed: a deposit below the platform's `minWithdrawal` is refused, so a holding is never too small
    /// to withdraw, and the holder list grows only by holders who put in at least that.
    function test_fixed_finding23_depositBelowTheMinimumRefused() public {
        address dust = makeAddr("dust");
        _fund(dust, 10e6);
        _approveVault(vault, dust);
        vm.prank(dust);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.BelowMinimum.selector, 10e6));
        vault.deposit(9_999_999, type(uint256).max);
        assertEq(vault.holderCount(), 3 + SMALL_HOLDERS, "leader, Alice, Bob and the forty at the minimum");
    }
}
