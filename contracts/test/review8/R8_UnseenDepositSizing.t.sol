// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {BPS} from "../../src/types/Constants.sol";
import {StrictRandomBase} from "../invariant/StrictRandomInvariants.t.sol";

/// @notice Review 8 (R8-2, found through the 0xdead campaign seed): an order was sized on a NAV that counted a landed
///         deposit twice. A deposit sent to HyperCore shows there the next block; the NAV counts it once from then,
///         but the landing becomes final only when a state-changing call settles it (`_settleInFlight`). With no such
///         call, any loss since the credit (a mark move on a position, an oracle move on a tracked token) puts the
///         HyperCore value under its landing mark (`_inFlight` needs the value up by ALL of the deposit) and the views
///         count the deposit again (R3-R5, accepted: shares are never priced on it). `OpenVaultOps._checkOrder`
///         settled first and then read that NAV, so for up to `pendingToCoreUntil` blocks the order cap, the
///         exposure cap and the trading fee's price were up by the deposit. Now the order is sized on the NAV without
///         USDC that reads unseen from an earlier block (`_orderNav`): the account's worth plus HyperEVM cash, which a
///         landed deposit is part of once. A deposit that truly has not landed yet lowers the caps by its amount for
///         those blocks; an honest leader's order right after a deposit that landed is sized on the whole NAV as
///         before (the first order settles it).
contract R8UnseenDepositSizingTest is StrictRandomBase {
    uint8 internal constant IOC = HLConstants.LIMIT_ORDER_TIF_IOC;
    uint64 internal constant PX = 25.1e8;

    /// @dev The leader holds 40 HYPE long (1,000 USD), so a mark move changes the account value.
    function _openLong() internal {
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, 25.25e8, 40e8, false, IOC, 0);
        _nextBlocks(_creditBlocks() + 2);
        assertEq(PrecompileLib.position(address(vault), HYPE_PERP).szi, 4000, "long open");
    }

    /// @dev Alice deposits 40,000 USDC; the vault sends what is over its liquidity buffer to HyperCore. Returns the NAV
    ///      in the send block (the deposit counted once, on its way) and what is pending.
    function _deposit() internal returns (int256 navDeposit, uint256 pending) {
        vm.prank(alice);
        vault.deposit(40_000e6, type(uint256).max);
        pending = vault.pendingToCore();
        assertGt(pending, 30_000e6, "most of the deposit on its way to HyperCore");
        navDeposit = vault.netAssets();
    }

    /// @dev Size (8 decimals, whole 0.01 lots) of an order of `notional` USDC at PX.
    function _sz(uint256 notional) internal pure returns (uint64) {
        return uint64(notional * 1e10 / PX / 1e6 * 1e6);
    }

    function _cap(int256 nav) internal view returns (uint256) {
        return uint256(nav) * vault.maxOrderNotionalBps() / BPS;
    }

    /// @notice The deposit lands the next block and reads unseen again after a 1% mark move against the long (a 10 USD
    ///         loss): the views count it twice. An opening order over the true cap and under the read one is refused;
    ///         one within the true cap goes through. Fails without the change (the first order is accepted).
    function test_fixed_R8_2_orderNotSizedOnADepositThatReadsUnseenAfterALoss() public {
        _openLong();
        (int256 navDeposit, uint256 pending) = _deposit();
        _nextBlocks(1);
        assertEq(vault.pendingToCore(), pending, "nobody settled it");
        assertApproxEqAbs(vault.netAssets(), navDeposit, 2, "landed: counted once");

        CoreSimulatorLib.setMarkPx(HYPE_PERP, BASE_PX * 99 / 100);
        _nextBlocks(1);
        int256 navRead = vault.netAssets();
        assertGt(navRead, navDeposit + int256(pending) / 2, "the deposit reads unseen again: counted twice");
        int256 navTrue = navRead - int256(pending);
        uint64 over = _sz((_cap(navTrue) + _cap(navRead)) / 2);
        uint64 within = _sz(_cap(navTrue) * 98 / 100);

        vm.prank(leader);
        vm.expectPartialRevert(IOpenVault.OrderTooLarge.selector);
        vault.placeOrder(perpList[1], true, PX, over, false, IOC, 0);

        vm.prank(leader);
        vault.placeOrder(perpList[1], true, PX, within, false, IOC, 0);
        assertEq(vault.pendingToCore(), pending, "still reads unseen: not settled by the order");
    }

    /// @notice Control: the common case. The deposit landed and nothing fell: the first order settles it and is sized
    ///         on the whole NAV, the deposit included.
    function test_control_depositLanded_orderSizedOnTheWholeNav() public {
        _openLong();
        (int256 navDeposit,) = _deposit();
        _nextBlocks(1);
        int256 nav = vault.netAssets();
        assertApproxEqAbs(nav, navDeposit, 2, "landed: counted once");
        uint64 whole = _sz(_cap(nav) * 99 / 100);

        vm.prank(leader);
        vault.placeOrder(perpList[1], true, PX, whole, false, IOC, 0);
        assertEq(vault.pendingToCore(), 0, "settled by the order");
    }

    /// @notice A credit that is late (not shown the next block, W5): the NAV counts the deposit on its way, the order
    ///         is sized without it (the caps are down by the deposit for those blocks), and once the credit shows the
    ///         whole NAV sizes orders again. Fails without the change (the order at the whole cap is accepted while
    ///         the credit is late).
    function test_fixed_R8_2_lateCredit_orderSizedWithoutTheDepositUntilItShows() public {
        _openLong();
        (int256 navDeposit, uint256 pending) = _deposit();
        // The block ends without the CoreDepositWallet's credit.
        CoreSimulatorLib.nextBlock();
        int256 nav = vault.netAssets();
        assertApproxEqAbs(nav, navDeposit, 2, "on its way: counted once");
        assertEq(vault.pendingToCore(), pending, "not shown yet");

        uint64 whole = _sz(_cap(nav) * 90 / 100);
        uint64 without = _sz(_cap(nav - int256(pending)) * 98 / 100);
        vm.prank(leader);
        vm.expectPartialRevert(IOpenVault.OrderTooLarge.selector);
        vault.placeOrder(perpList[1], true, PX, whole, false, IOC, 0);
        // Within the reduced cap: accepted (resting under the market, so no fill and no fee moves the account).
        vm.prank(leader);
        vault.placeOrder(perpList[1], true, 24.9e8, without, false, HLConstants.LIMIT_ORDER_TIF_GTC, 1);

        // The credit shows; the next order settles the deposit and is sized on the whole NAV.
        _nextBlocks(1);
        whole = _sz(_cap(vault.netAssets()) * 90 / 100);
        vm.prank(leader);
        vault.placeOrder(perpList[2], true, PX, whole, false, IOC, 0);
        assertEq(vault.pendingToCore(), 0, "settled");
    }

    /// @notice In the send block the deposit counts: the account cannot show it yet, and the leader's order in that
    ///         block is sized on the NAV with it (as before).
    function test_sendBlock_orderSizedWithTheDeposit() public {
        _openLong();
        (int256 navDeposit,) = _deposit();
        uint64 whole = _sz(_cap(navDeposit) * 99 / 100);
        vm.prank(leader);
        vault.placeOrder(perpList[1], true, PX, whole, false, IOC, 0);
    }
}
