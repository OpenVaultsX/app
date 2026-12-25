// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Regression for audit H-7 (issue #1): when the closing cost of a strict-vault withdrawal could not be
///         measured, `_settleCost` treated the cost as 0 and refunded the whole hold, and the withdrawer could make
///         the window unmeasurable with ordinary calls. Now an unmeasurable window keeps the whole worst case held
///         back (except when the leader's own orders spoiled someone else's window), the measurement no longer
///         expires after CORE_CREDIT_BLOCKS (only an hour boundary, other closes, orders, transfers or deposits stop
///         it), and shares wait CORE_CREDIT_BLOCKS after their deposit before they can be withdrawn.
///
///         Where it was (commit 066aded), contracts/src/OpenVaultQueue.sol:
///         - :217-249 `_settleCost`. The cost is measured only if (:226-227) at most CORE_CREDIT_BLOCKS have passed
///           since the closes, no strict order was sent within CORE_CREDIT_BLOCKS before them, `closeSends` has not
///           changed and the hour has not changed. Otherwise `cost` stays 0 and `refund = held` (:238-247).
///         - :152-155 the hold is settled (and refunded) inside the withdrawal call itself when the closes were not
///           set up for measuring.
///         - :320 `closeSends++` on every close; :336 no measurement if other closes were sent within
///           CORE_CREDIT_BLOCKS.
///
///         Simulator note: an IOC close fills at the mark of the block it lands in. The slippage a thin book gives is
///         reproduced by moving the mark 0.8% down for that one block (`_landWithSlippage`), inside the vault's 1%
///         closing band, and putting it back afterwards. The zero charge itself does not depend on the price.
///
///         Setup unless a test says otherwise: a strict vault on the site's form defaults (1% close slippage, no
///         fees, no lock-up), leader seed 1,000 + Bob 9,000 + Mallory 10,000; the leader is long 2,100 HYPE
///         (52,500 USD, under the 3x exposure cap added for H-12; the PoC used 60,000) at 20x. Mallory withdraws
///         everything, closing 26,250 USD of notional; 275.6 is held back. Her closes cost 0.8% plus the taker fee,
///         about 214.
contract H7CloseCostVoidedTest is VaultTestBase {
    /// @dev 25 USD in CoreWriter format (1e8 x human price).
    uint64 internal constant PX = 25e8;
    /// @dev How far under the request block's mark the closes fill (the band is 100 bps).
    uint64 internal constant SLIP_BPS = 80;

    address internal mallory = makeAddr("mallory");

    OpenVault internal vault;

    uint256 internal bobValueBefore;
    uint256 internal malloryValueBefore;
    uint256 internal malloryUsdcBefore;

    /*//////////////////////////////////////////////////////////////
                                 Helpers
    //////////////////////////////////////////////////////////////*/

    function _formParams() internal pure returns (VaultParams memory p) {
        p = _params(TradingMode.Strict);
        p.performanceFeeBps = 0;
        p.entryFeeBps = 0;
        p.closeFeeBps = 0;
        p.closeSlippageBps = 100;
        p.minLeaderShareBps = 0;
        p.maxDrawdownBps = 10_000;
        p.priceBandBps = 100;
        p.maxOrderNotionalBps = 5000;
        p.lockupSeconds = 0;
        p.liquidityBufferBps = 0;
    }

    function _hype() internal pure returns (uint32[] memory m) {
        m = new uint32[](1);
        m[0] = HYPE_PERP;
    }

    function _none() internal pure returns (uint32[] memory m) {
        m = new uint32[](0);
    }

    function _value(address who) internal view returns (uint256) {
        return vault.balanceOf(who) * vault.sharePrice() / 1e30;
    }

    function _szi() internal view returns (int64) {
        return PrecompileLib.position(address(vault), HYPE_PERP).szi;
    }

    /// @dev The leader buys `orders` x `size` HYPE at 25 at 20x, then waits out CORE_CREDIT_BLOCKS so that the
    ///      measurement is allowed, and the clock moves ten minutes into the next hour.
    function _leaderBuys(uint256 orders, uint64 size) internal {
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 20);
        for (uint256 i = 0; i < orders; i++) {
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, true, PX, size, false, 3, 0);
            _nextBlocks(1);
        }
        _nextBlocks(_creditBlocks() + 1);
        vm.warp((vm.getBlockTimestamp() / 1 hours + 1) * 1 hours + 600);
    }

    /// @dev Orders sent in this block land one block later at a mark `bpsWorse` under 25, then the mark goes back.
    function _landWithSlippage(uint64 bpsWorse) internal {
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW - HYPE_ORACLE_RAW * bpsWorse / 10_000);
        _nextBlocks(1);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
    }

    /// @dev Cost and refund of the CloseCostSettled event for `id` among the recorded logs.
    function _settledEvent(uint256 id) internal view returns (uint256 cost, uint256 refund) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        cost = type(uint256).max;
        for (uint256 i = 0; i < logs.length; i++) {
            if (
                logs[i].topics.length > 1 && logs[i].topics[0] == IOpenVault.CloseCostSettled.selector
                    && uint256(logs[i].topics[1]) == id
            ) {
                (cost, refund,) = abi.decode(logs[i].data, (uint256, uint256, uint256));
            }
        }
        require(cost != type(uint256).max, "not settled");
    }

    /// @dev Leader 1,000 + Bob 9,000 + Mallory 10,000; 2,100 HYPE long (52,500 USD).
    function _setupThreeHolders() internal {
        vault = _createVault(_formParams());
        _deposit(vault, bob, 9000e6);
        _fund(mallory, 200_000e6);
        _approveVault(vault, mallory);
        _deposit(vault, mallory, 10_000e6);
        _leaderBuys(7, 300e8);
        _snapshot();
    }

    function _snapshot() internal {
        bobValueBefore = _value(bob);
        malloryValueBefore = _value(mallory);
        malloryUsdcBefore = usdc.balanceOf(mallory);
    }

    /// @dev Pays every record (anyone can).
    function _payEverything() internal {
        for (uint256 i = 0; i < 4 * _creditBlocks(); i++) {
            if (vault.payHead() >= vault.nextWithdrawalId() && vault.totalOwed() == 0) break;
            vm.prank(keeper);
            try vault.processWithdrawal(vault.nextWithdrawalId() - 1, _none()) {} catch {}
            _nextBlocks(2);
        }
        assertEq(vault.totalOwed(), 0, "everything paid");
    }

    /// @dev What Bob (stays) lost and what Mallory (leaves) received, after every record is paid.
    function _outcome() internal returns (uint256 bobLost, uint256 malloryGot) {
        _payEverything();
        uint256 bobNow = _value(bob);
        bobLost = bobValueBefore > bobNow ? bobValueBefore - bobNow : 0;
        malloryGot = usdc.balanceOf(mallory) - malloryUsdcBefore;
        emit log_named_decimal_uint("Bob (stays) lost               ", bobLost, 6);
        emit log_named_decimal_uint("Mallory (leaves) received      ", malloryGot, 6);
        emit log_named_decimal_uint("Mallory's shares were worth    ", malloryValueBefore, 6);
    }

    /*//////////////////////////////////////////////////////////////
                                 Control
    //////////////////////////////////////////////////////////////*/

    /// @dev Mallory's held-back worst case for withdrawal `id`, read right after it was made.
    function _held(uint256 id) internal view returns (uint256) {
        return vault.totalOwed() - vault.withdrawal(id).assets;
    }

    /// Control: nothing interferes, a keeper settles one block after the closes. Held 275.6, charged about 214
    /// (0.8% slippage plus the taker fee on 26,250 USD); Bob loses nothing.
    function test_control_withdrawerPaysForOwnCloses() public {
        _setupThreeHolders();
        uint256 shares = vault.balanceOf(mallory);
        vm.prank(mallory);
        uint256 id = vault.withdraw(shares, 0, _hype());
        uint256 held = _held(id);
        assertApproxEqAbs(held, 275.6e6, 1e6, "1.05% of the 26,250 USD she closes is held back");

        _landWithSlippage(SLIP_BPS);
        vm.recordLogs();
        vm.prank(keeper);
        vault.processWithdrawal(id, _hype());
        (uint256 cost, uint256 refund) = _settledEvent(id);
        emit log_named_decimal_uint("closing cost charged           ", cost, 6);
        assertApproxEqAbs(cost, 214e6, 2e6, "0.8% slippage and the taker fee on 26,250 USD");
        assertEq(refund, held - cost);

        (uint256 bobLost, uint256 malloryGot) = _outcome();
        assertLt(bobLost, 1e6, "the holders who stay are whole");
        assertApproxEqAbs(malloryGot, malloryValueBefore - cost, 1e6, "the withdrawer paid for her closes");
    }

    /*//////////////////////////////////////////////////////////////
               The withdrawer can no longer void the cost
    //////////////////////////////////////////////////////////////*/

    /// Nobody calls `processWithdrawal` for CORE_CREDIT_BLOCKS after the closes; Mallory then calls it herself.
    /// Fixed: the window does not expire with the blocks, so the cost is still measured and charged.
    function test_fixed_settledAfterTenBlocks_costStillMeasured() public {
        _setupThreeHolders();
        uint256 shares = vault.balanceOf(mallory);
        vm.prank(mallory);
        uint256 id = vault.withdraw(shares, 0, _hype());

        _landWithSlippage(SLIP_BPS);
        _nextBlocks(_creditBlocks());
        vm.recordLogs();
        vm.prank(mallory);
        vault.processWithdrawal(id, _hype());
        (uint256 cost,) = _settledEvent(id);
        assertApproxEqAbs(cost, 214e6, 2e6, "the measured cost, as in the control");

        (uint256 bobLost,) = _outcome();
        assertLt(bobLost, 1e6, "the holders who stay are whole");
    }

    /// The same withdrawal split in two calls in one block. Was (all shares but 1e18, then the rest): the second call's
    /// closes spoiled the first one's window, so neither was measured and both kept their whole worst case. Since the
    /// review fixes a 1e18 remainder sends no close at all (its slice is under the exchange minimum, so it is not
    /// charged either), so the split here is in halves; only one measurement runs at a time: the second half's closes
    /// wait until the first half's are settled, then go out and are measured on their own. Mallory pays what her
    /// closes cost (the first half's 0.8% slippage), never less; Bob loses nothing.
    function test_fixed_withdrawalSplitInTwoCallsInOneBlock_eachMeasured() public {
        _setupThreeHolders();
        uint256 shares = vault.balanceOf(mallory);
        vm.startPrank(mallory);
        uint256 id = vault.withdraw(shares / 2, 0, _hype());
        uint256 held = _held(id);
        uint256 second = vault.withdraw(shares - shares / 2, 0, _hype());
        vm.stopPrank();
        (, bool sent) = vault.closedInRound(second, HYPE_PERP);
        assertFalse(sent, "the second half's closes wait for the first half's measurement");

        _landWithSlippage(SLIP_BPS);
        vm.recordLogs();
        vm.prank(keeper);
        vault.processWithdrawal(id, _hype());
        (uint256 cost, uint256 refund) = _settledEvent(id);
        assertApproxEqAbs(cost, 107e6, 2e6, "measured: 0.8% slippage and the taker fee on half, as in the control");
        assertEq(refund, held - cost);
        // The site goes on with the second part: its round goes out (once the account is quiet again after the funds
        // request of the first part's settlement, review 2), then its hold is settled.
        for (uint256 i = 0; i < 4 * _creditBlocks() && vault.totalHeld() > 0; i++) {
            vm.prank(keeper);
            vault.processWithdrawal(second, _hype());
            _nextBlocks(1);
        }
        assertEq(vault.totalHeld(), 0, "both settled");

        (uint256 bobLost, uint256 malloryGot) = _outcome();
        assertLt(bobLost, 1e6, "the holders who stay are whole");
        assertLe(malloryGot + cost, malloryValueBefore, "she paid at least her real closing cost");
    }

    /// Timing alone: the withdrawal is sent in the last second of an hour, so its closes would land in the next hour,
    /// where funding may have moved the realised USD. Was: not measured, the whole worst case kept. Since review 2 an
    /// unmeasured round keeps one fixed estimate (half the worst case), which a leaver could time to pay less than a
    /// real cost above it; so no round takes its baseline in the last 2 x `coreCreditBlocks` seconds of an hour: it
    /// waits for the next hour and is measured there. Mallory pays her real cost; Bob loses nothing.
    function test_fixed_withdrawalInLastBlockOfHour_waitsForTheNextHourAndIsMeasured() public {
        _setupThreeHolders();
        uint256 hourEnd = (vm.getBlockTimestamp() / 1 hours + 1) * 1 hours;
        vm.warp(hourEnd - 1);
        _snapshot();
        uint256 shares = vault.balanceOf(mallory);
        vm.prank(mallory);
        uint256 id = vault.withdraw(shares, 0, _hype());
        uint256 held = _held(id);
        (, bool sent) = vault.closedInRound(id, HYPE_PERP);
        assertFalse(sent, "no baseline in the hour's last seconds");

        _nextBlocks(1);
        vm.prank(keeper);
        vault.processWithdrawal(id, _none());
        (, sent) = vault.closedInRound(id, HYPE_PERP);
        assertTrue(sent, "out in the next hour");
        assertGe(block.timestamp, hourEnd);
        _landWithSlippage(SLIP_BPS);
        vm.recordLogs();
        vm.prank(keeper);
        vault.processWithdrawal(id, _hype());
        (uint256 cost, uint256 refund) = _settledEvent(id);
        assertApproxEqAbs(cost, 214e6, 2e6, "measured, as in the control");
        assertEq(refund, held - cost);

        (uint256 bobLost,) = _outcome();
        assertLt(bobLost, 1e6, "the holders who stay are whole");
    }

    /// A round that does cross the hour (its baseline taken with 30 s left, nobody settles it until the next hour)
    /// cannot be measured: it keeps the fixed estimate, half the worst case, as every unmeasured round does.
    function test_fixed_roundCrossingTheHour_keepsTheFixedEstimate() public {
        _setupThreeHolders();
        vm.warp((vm.getBlockTimestamp() / 1 hours + 1) * 1 hours - 30);
        uint256 shares = vault.balanceOf(mallory);
        vm.prank(mallory);
        uint256 id = vault.withdraw(shares, 0, _hype());
        uint256 held = _held(id);
        (, bool sent) = vault.closedInRound(id, HYPE_PERP);
        assertTrue(sent, "out with the withdrawal");
        _nextBlocks(31);
        vm.recordLogs();
        vm.prank(keeper);
        vault.processWithdrawal(id, _hype());
        (uint256 cost, uint256 refund) = _settledEvent(id);
        assertEq(cost, held / 2, "not measurable: the fixed estimate");
        assertEq(refund, held - held / 2);
    }

    /// The leader as the withdrawer: a 12.50 USD order of the leader's one block before his own exit. Bob 10,000,
    /// leader 10,000 (seed + 9,000), the same 52,500 USD long; the leader leaves with everything. Was: his own order
    /// spoiled his own window and he kept paying the worst case. Since review 2 a round waits for a quiet account
    /// before its baseline, so the order only delays his closes by `coreCreditBlocks`; then they go out and are
    /// measured like anyone's: he pays their real cost (0.8% slippage and the taker fee); Bob loses nothing.
    function test_fixed_leaderOrderJustBeforeOwnExit_roundWaitsAndIsMeasured() public {
        vault = _createVault(_formParams());
        _deposit(vault, bob, 10_000e6);
        _deposit(vault, leader, 9000e6);
        _leaderBuys(7, 300e8);

        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, 0.5e8, false, 3, 0);
        _nextBlocks(1);
        bobValueBefore = _value(bob);

        uint256 shares = vault.balanceOf(leader);
        vm.prank(leader);
        uint256 id = vault.withdraw(shares, 0, _hype());
        (, bool sent) = vault.closedInRound(id, HYPE_PERP);
        assertFalse(sent, "the round waits for a quiet account");
        uint256 held = _held(id);
        _nextBlocks(_creditBlocks());
        vm.prank(keeper);
        vault.processWithdrawal(id, _none());
        (, sent) = vault.closedInRound(id, HYPE_PERP);
        assertTrue(sent, "then goes out");
        _landWithSlippage(SLIP_BPS);
        vm.recordLogs();
        vm.prank(keeper);
        vault.processWithdrawal(id, _hype());
        (uint256 cost, uint256 refund) = _settledEvent(id);
        assertApproxEqAbs(cost, 214e6, 2e6, "measured: his closes' real cost, as in the control");
        assertEq(refund, held - cost);

        _payEverything();
        assertGe(_value(bob) + 1e6, bobValueBefore, "the depositor did not pay for the leader's closes");
    }

    /// Deposit and leave in one block (no lock-up, no entry fee: the form defaults). Bob 9,000 + leader 1,000; the
    /// leader is long 1,140 HYPE (28,500 USD). An outsider deposits 90,000 and tries to withdraw all of it in the
    /// same block. Fixed: shares wait CORE_CREDIT_BLOCKS after their deposit, so the withdrawal reverts.
    function test_fixed_depositAndWithdrawInOneBlock_refused() public {
        vault = _createVault(_formParams());
        _deposit(vault, bob, 9000e6);
        _fund(mallory, 200_000e6);
        _approveVault(vault, mallory);
        _leaderBuys(6, 190e8);

        vm.startPrank(mallory);
        uint256 shares = vault.deposit(90_000e6, type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.NotReady.selector, block.number + _creditBlocks() + 1));
        vault.withdraw(shares, 0, _hype());
        vm.stopPrank();
    }
}
