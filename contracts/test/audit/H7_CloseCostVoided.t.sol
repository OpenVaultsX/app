// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice PoC for H-7: when the closing cost of a strict-vault withdrawal cannot be measured, `_settleCost` treats
///         the cost as 0 and refunds the whole hold. The withdrawer can make the window unmeasurable with ordinary
///         calls, and the slippage of their closes is paid by the holders who stay.
///
///         Where (commit 066aded), contracts/src/OpenVaultQueue.sol:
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
///         fees, no lock-up), leader seed 1,000 + Bob 9,000 + Mallory 10,000; the leader is long 2,400 HYPE
///         (60,000 USD) at 20x. Mallory withdraws everything, closing 30,000 USD of notional; 315 is held back.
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
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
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

    /// @dev Leader 1,000 + Bob 9,000 + Mallory 10,000; 2,400 HYPE long (60,000 USD).
    function _setupThreeHolders() internal {
        vault = _createVault(_formParams());
        _deposit(vault, bob, 9000e6);
        _fund(mallory, 200_000e6);
        _approveVault(vault, mallory);
        _deposit(vault, mallory, 10_000e6);
        _leaderBuys(8, 300e8);
        _snapshot();
    }

    function _snapshot() internal {
        bobValueBefore = _value(bob);
        malloryValueBefore = _value(mallory);
        malloryUsdcBefore = usdc.balanceOf(mallory);
    }

    /// @dev Pays every record (anyone can).
    function _payEverything() internal {
        for (uint256 i = 0; i < 8; i++) {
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

    /// Control: nothing interferes, a keeper settles one block after the closes. Held 315.02, charged 244.48
    /// (0.8% slippage plus the taker fee on 30,000 USD); Mallory receives 9,751.02 of her 9,995.50; Bob loses 0.
    function test_control_withdrawerPaysForOwnCloses() public {
        _setupThreeHolders();
        uint256 shares = vault.balanceOf(mallory);
        vm.prank(mallory);
        uint256 id = vault.withdraw(shares, 0, _hype());
        uint256 held = vault.totalOwed() - vault.withdrawal(id).assets;
        assertApproxEqAbs(held, 315e6, 1e6, "1.05% of the 30,000 USD she closes is held back");

        _landWithSlippage(SLIP_BPS);
        vm.recordLogs();
        vm.prank(keeper);
        vault.processWithdrawal(id, _hype());
        (uint256 cost, uint256 refund) = _settledEvent(id);
        emit log_named_decimal_uint("closing cost charged           ", cost, 6);
        assertApproxEqAbs(cost, 244.5e6, 1e6, "0.8% slippage and the taker fee on 30,000 USD");
        assertEq(refund, held - cost);

        (uint256 bobLost, uint256 malloryGot) = _outcome();
        assertLt(bobLost, 1e6, "the holders who stay are whole");
        assertApproxEqAbs(malloryGot, malloryValueBefore - cost, 1e6, "the withdrawer paid for her closes");
    }

    /*//////////////////////////////////////////////////////////////
                    The withdrawer makes the cost unmeasurable
    //////////////////////////////////////////////////////////////*/

    /// Nobody calls `processWithdrawal` for CORE_CREDIT_BLOCKS after the closes (about ten seconds); Mallory then
    /// calls it herself. The window has passed (:226), cost 0, the whole 315.02 comes back.
    /// Expected: Mallory receives her full 9,995.50; Bob loses 220.05 (he owns 90% of what stays).
    function test_settledAfterTenBlocks_costZeroWholeHoldRefunded() public {
        _setupThreeHolders();
        uint256 shares = vault.balanceOf(mallory);
        vm.prank(mallory);
        uint256 id = vault.withdraw(shares, 0, _hype());
        uint256 held = vault.totalOwed() - vault.withdrawal(id).assets;

        _landWithSlippage(SLIP_BPS);
        _nextBlocks(vault.CORE_CREDIT_BLOCKS());
        vm.recordLogs();
        vm.prank(mallory);
        vault.processWithdrawal(id, _hype());
        (uint256 cost, uint256 refund) = _settledEvent(id);
        assertEq(cost, 0, "no closing cost charged");
        assertEq(refund, held, "the whole hold comes back");

        (uint256 bobLost, uint256 malloryGot) = _outcome();
        assertApproxEqAbs(malloryGot, malloryValueBefore, 1e6, "the withdrawer paid nothing for her closes");
        assertGt(bobLost, 215e6, "the holders who stay paid");
    }

    /// The same withdrawal split in two calls in one block: all shares but 1e18, then the rest. The second call's
    /// closes bump `closeSends` (:320), so the first one is not measured (:227); the second is not set up for
    /// measuring either (:336). Expected: cost 0, the whole hold refunded, Mallory receives her full 9,995.50, Bob
    /// loses 220.03.
    function test_withdrawalSplitInTwoCallsInOneBlock_costZero() public {
        _setupThreeHolders();
        uint256 shares = vault.balanceOf(mallory);
        vm.startPrank(mallory);
        uint256 id = vault.withdraw(shares - 1e18, 0, _hype());
        uint256 held = vault.totalOwed() - vault.withdrawal(id).assets;
        vault.withdraw(1e18, 0, _hype());
        vm.stopPrank();

        _landWithSlippage(SLIP_BPS);
        vm.recordLogs();
        vm.prank(keeper);
        vault.processWithdrawal(id, _hype());
        (uint256 cost, uint256 refund) = _settledEvent(id);
        assertEq(cost, 0, "no closing cost charged");
        assertEq(refund, held, "the whole hold comes back");

        (uint256 bobLost, uint256 malloryGot) = _outcome();
        assertApproxEqAbs(malloryGot, malloryValueBefore, 1e6, "the withdrawer paid nothing for her closes");
        assertGt(bobLost, 215e6, "Bob paid nine tenths of the slippage instead");
    }

    /// Timing alone: the withdrawal is sent in the last second of an hour, its closes land in the next hour, and a
    /// cost is never measured across an hour boundary (:227). Expected: cost 0, Mallory receives her full 9,995.50,
    /// Bob loses 220.05.
    function test_withdrawalInLastBlockOfHour_costZero() public {
        _setupThreeHolders();
        vm.warp((vm.getBlockTimestamp() / 1 hours + 1) * 1 hours - 1);
        _snapshot();
        uint256 shares = vault.balanceOf(mallory);
        vm.prank(mallory);
        uint256 id = vault.withdraw(shares, 0, _hype());
        uint256 held = vault.totalOwed() - vault.withdrawal(id).assets;

        _landWithSlippage(SLIP_BPS);
        vm.recordLogs();
        vm.prank(keeper);
        vault.processWithdrawal(id, _hype());
        (uint256 cost, uint256 refund) = _settledEvent(id);
        assertEq(cost, 0, "no closing cost charged");
        assertEq(refund, held, "the whole hold comes back");

        (uint256 bobLost, uint256 malloryGot) = _outcome();
        assertApproxEqAbs(malloryGot, malloryValueBefore, 1e6, "the withdrawer paid nothing for her closes");
        assertGt(bobLost, 215e6, "the holders who stay paid");
    }

    /// The leader as the withdrawer: a 12.50 USD order of the leader's one block before his own exit switches the
    /// measurement off (:226). Bob 10,000, leader 10,000 (seed + 9,000), same 60,000 USD long; the leader leaves with
    /// everything. Expected: cost 0, the leader is paid his full share value, Bob loses 244.50.
    function test_leaderOrderJustBeforeOwnExit_costZero() public {
        vault = _createVault(_formParams());
        _deposit(vault, bob, 10_000e6);
        _deposit(vault, leader, 9000e6);
        _leaderBuys(8, 300e8);

        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, 0.5e8, false, 3, 0);
        _nextBlocks(1);
        uint256 leaderValue = _value(leader);
        uint256 leaderUsdc = usdc.balanceOf(leader);
        bobValueBefore = _value(bob);

        uint256 shares = vault.balanceOf(leader);
        vm.prank(leader);
        uint256 id = vault.withdraw(shares, 0, _hype());
        uint256 held = vault.totalOwed() - vault.withdrawal(id).assets;
        _landWithSlippage(SLIP_BPS);
        vm.recordLogs();
        vm.prank(keeper);
        vault.processWithdrawal(id, _hype());
        (uint256 cost, uint256 refund) = _settledEvent(id);
        assertEq(cost, 0, "no closing cost charged");
        assertEq(refund, held);

        _payEverything();
        uint256 bobLost = bobValueBefore - _value(bob);
        emit log_named_decimal_uint("Bob (depositor) lost           ", bobLost, 6);
        assertApproxEqAbs(usdc.balanceOf(leader) - leaderUsdc, leaderValue, 1e6, "the leader left at full value");
        assertGt(bobLost, 235e6, "the depositor paid for the leader's closes");
    }

    /// Deposit and leave in one block (no lock-up, no entry fee: the form defaults). Bob 9,000 + leader 1,000; the
    /// leader is long 1,140 HYPE (28,500 USD). An outsider deposits 90,000 and withdraws all of it in the same block:
    /// the withdrawal sells 90% of every position (25,650 USD) inside the closing band. The deposit lands on the perp
    /// account inside the measurement window and reads as realised USD, so the cost reads 0.
    /// Expected: the outsider gets every cent back; Bob, who never moved, loses 188.14 (about 2% of his money).
    function test_depositAndWithdrawInOneBlock_holdersWhoStayPayForTheCloses() public {
        vault = _createVault(_formParams());
        _deposit(vault, bob, 9000e6);
        _fund(mallory, 200_000e6);
        _approveVault(vault, mallory);
        _leaderBuys(6, 190e8);
        bobValueBefore = _value(bob);
        malloryUsdcBefore = usdc.balanceOf(mallory);
        int64 positionBefore = _szi();

        vm.startPrank(mallory);
        uint256 shares = vault.deposit(90_000e6, type(uint256).max);
        uint256 id = vault.withdraw(shares, 0, _hype());
        vm.stopPrank();
        uint256 held = vault.totalOwed() - vault.withdrawal(id).assets;
        assertGt(held, 260e6, "1.05% of the 25,650 USD it closes is held back");

        _landWithSlippage(SLIP_BPS);
        assertLt(_szi(), positionBefore / 9, "nine tenths of the vault's position sold");

        vm.recordLogs();
        vm.prank(keeper);
        vault.processWithdrawal(id, _hype());
        (uint256 cost, uint256 refund) = _settledEvent(id);
        assertEq(cost, 0, "no closing cost charged");
        assertEq(refund, held);

        _payEverything();
        // Past the blocks in which the NAV may still count the deposit as in flight (C-1), which would hide the loss.
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        uint256 bobLost = bobValueBefore - _value(bob);
        uint256 outsiderPaid = malloryUsdcBefore - usdc.balanceOf(mallory);
        emit log_named_decimal_uint("Bob (never moved) lost         ", bobLost, 6);
        emit log_named_decimal_uint("outsider out of pocket         ", outsiderPaid, 6);
        assertLt(outsiderPaid, 1e6, "the outsider got everything back");
        assertGt(bobLost, 180e6, "about 2% of Bob's money, for one block of the outsider's");
    }
}
