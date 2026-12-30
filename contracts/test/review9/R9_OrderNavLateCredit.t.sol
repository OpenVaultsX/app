// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {BPS} from "../../src/types/Constants.sol";
import {StrictRandomBase} from "../invariant/StrictRandomInvariants.t.sol";

/// @notice Review 9 checks of R8-2's `_orderNav`: while a deposit's credit is late (not shown the next block) the
///         leader can still close a perp (reduce-only: unsized, no fee problem) and sell tokens up to the
///         pre-deposit cap; a sale above it waits for the credit. The trading fee's shares during the window are
///         priced on the NAV without the deposit (dearer for the leader, never cheaper).
contract R9_OrderNavLateCreditTest is StrictRandomBase {
    uint8 internal constant IOC = HLConstants.LIMIT_ORDER_TIF_IOC;
    uint64 internal constant TOKEN = 300;
    uint32 internal constant TOKEN_ASSET = 10_300;

    function _openLong() internal {
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, 25.25e8, 40e8, false, IOC, 0);
        _nextBlocks(_creditBlocks() + 2);
        assertEq(PrecompileLib.position(address(vault), HYPE_PERP).szi, 4000, "long open");
    }

    /// @dev The vault holds 800 tokens (20,000 USD at 25) and tracks them.
    function _holdTokens() internal {
        CoreSimulatorLib.forceSpotBalance(address(vault), TOKEN, 800e8);
        vm.prank(leader);
        vault.trackSpot(TOKEN, TOKEN);
        _nextBlocks(2);
    }

    function _cap(int256 nav) internal view returns (uint256) {
        return uint256(nav) * vault.maxOrderNotionalBps() / BPS;
    }

    /// @dev Token size (8 decimals, whole lots) selling `notional` USDC at `px` (1e8).
    function _sellSz(uint256 notional, uint64 px) internal pure returns (uint64) {
        return uint64(notional * 1e10 / px / 1e6 * 1e6);
    }

    function test_lateCredit_reduceOnlyPerpClose_goesThrough() public {
        _openLong();
        int256 navBefore = vault.netAssets();
        vm.prank(alice);
        vault.deposit(40_000e6, type(uint256).max);
        uint256 pending = vault.pendingToCore();
        assertGt(pending, 30_000e6);
        CoreSimulatorLib.nextBlock();
        assertEq(vault.pendingToCore(), pending, "credit late");
        emit log_named_int("NAV before the deposit", navBefore);
        emit log_named_int("NAV read now (deposit counted on its way)", vault.netAssets());
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, false, 24.8e8, 40e8, true, IOC, 0);
        assertEq(vault.pendingToCore(), pending, "an unsized order does not settle");
    }

    function test_lateCredit_spotSell_cappedAtThePreDepositCap_notBlocked() public {
        _holdTokens();
        int256 navBefore = vault.netAssets();
        uint64 px = 24.9e8;
        vm.prank(alice);
        vault.deposit(40_000e6, type(uint256).max);
        uint256 pending = vault.pendingToCore();
        CoreSimulatorLib.nextBlock();
        assertEq(vault.pendingToCore(), pending, "credit late");
        int256 navRead = vault.netAssets();
        emit log_named_uint("cap before the deposit", _cap(navBefore));
        emit log_named_uint("cap on the read NAV", _cap(navRead));
        // Above the pre-deposit cap, under the read one: refused while the credit is late.
        uint64 over = _sellSz((_cap(navBefore) + _cap(navRead)) / 2, px);
        vm.prank(leader);
        vm.expectPartialRevert(IOpenVault.OrderTooLarge.selector);
        vault.placeOrder(TOKEN_ASSET, false, px, over, false, IOC, 0);
        // At the pre-deposit cap: goes through. The sale is a risk reduction that was possible before the deposit.
        uint64 within = _sellSz(_cap(navBefore) * 97 / 100, px);
        vm.prank(leader);
        vault.placeOrder(TOKEN_ASSET, false, px, within, false, IOC, 0);
        // The credit shows; the whole cap applies. (The sale above sold 0.4% under the valuation, so the HyperCore
        // value sits under the landing mark and the deposit still reads unseen: R3-R5. The order is sized on the
        // account's worth, which holds the landed deposit once, so the same order goes through now.)
        _nextBlocks(1);
        emit log_named_uint("pending after the credit (reads unseen after the sale's loss)", vault.pendingToCore());
        vm.prank(leader);
        vault.placeOrder(TOKEN_ASSET, false, px, over, false, IOC, 0);
    }

    /// @dev The fee's shares while the credit is late versus the same order once the credit shows: the leader pays
    ///      more shares in the window (the NAV without the deposit prices the fee), never fewer.
    function test_lateCredit_feeSharesDearerForTheLeader_notCheaper() public {
        _openLong();
        uint64 px = 25.1e8;
        uint64 sz = 20e8; // 502 USD
        vm.prank(alice);
        vault.deposit(40_000e6, type(uint256).max);
        uint256 snapshot = vm.snapshotState();
        CoreSimulatorLib.nextBlock();
        uint256 before = vault.balanceOf(leader);
        vm.prank(leader);
        vault.placeOrder(perpList[1], true, px, sz, false, IOC, 0);
        uint256 feeLate = before - vault.balanceOf(leader);
        vm.revertToState(snapshot);
        _nextBlocks(1);
        before = vault.balanceOf(leader);
        vm.prank(leader);
        vault.placeOrder(perpList[1], true, px, sz, false, IOC, 0);
        uint256 feeLanded = before - vault.balanceOf(leader);
        emit log_named_uint("fee shares, credit late", feeLate);
        emit log_named_uint("fee shares, credit shown", feeLanded);
        assertGe(feeLate, feeLanded, "the window never makes the fee cheaper");
    }
}
