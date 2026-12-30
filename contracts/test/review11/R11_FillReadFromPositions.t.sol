// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams, Withdrawal} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 11, R11-5: what filled of a withdrawal's closes is read from the position's size change since the
///         send (`CoreOrders.filled`, knowledge W5), so any other trade on that market inside the window is booked
///         as the leaver's fill. A leader (strict mode, a reduce-only IOC within the band) or an Agent-mode key can
///         (a) make a close that did NOT fill read as filled by selling the slice at the market: the leaver is paid
///         the pre-move price while the vault sold after the move; or (b) make a close that DID fill read as unfilled
///         by buying the slice back: the leaver's shares come back uncharged while the vault paid the round trip.
///         Setup as R10_ModelA: leader 1,000 + Bob 1,000 + Mallory 18,000, long 2,240 HYPE at 25 at 20x.
contract R11_FillReadFromPositionsTest is VaultTestBase {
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
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 20);
        for (uint256 i = 0; i < 7; i++) {
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, true, PX, 320e8, false, 3, 0);
            _nextBlocks(1);
        }
        _nextBlocks(_creditBlocks() + 1);
        assertEq(_szi(), 224_000, "2,240 HYPE long");
    }

    function _szi() internal view returns (int64) {
        return PrecompileLib.position(address(vault), HYPE_PERP).szi;
    }

    function _value(address who) internal view returns (uint256) {
        int256 nav = vault.netAssets();
        return nav <= 0 ? 0 : vault.balanceOf(who) * uint256(nav) / vault.totalSupply();
    }

    function _setPx(uint64 raw) internal {
        _mockOraclePx(HYPE_PERP, raw);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, raw);
    }

    /// FIXED (R11-5): (2) in a strict vault the leader's orders on a market whose close is out and unread are refused
    /// (`MarketBusy`), so no sale inside the window can be read as the close's fill; (1) and in any vault a market
    /// whose reference now sits outside the leaver's band from the reference the close was sent at counts as
    /// unfilled at the resolution, whatever the position shows: here the position is cut by a sale sent from the
    /// vault's account directly (as an Agent-mode key would) after a 3% fall, and Mallory is still cancelled.
    function test_fixed_R11_5a_leaderSellRefused_crashedMarketResolvesUnfilled_leaverCancelled() public {
        uint256 bobBefore = _value(bob);
        uint256 shares = vault.balanceOf(mallory);
        vm.prank(mallory);
        uint256 id = vault.withdraw(shares, 0, 10, new uint32[](0));
        Withdrawal memory w = vault.withdrawal(id);
        _setPx(242_500); // 24.25: her sell at 24.975 does not fill
        _nextBlocks(1);
        assertEq(_szi(), 224_000, "her close did not fill");
        uint64 part = uint64(uint256(224_000) * w.closeNum / w.closeDen);
        // (2) The leader's sale on the busy market is refused.
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.MarketBusy.selector, HYPE_PERP));
        vault.placeOrder(HYPE_PERP, false, 2401e6, uint64(part) * 1e6, true, 3, 0);
        // (1) A sale from the account itself (what an Agent-mode key can do) cuts the position by her part...
        bytes memory args = abi.encode(HYPE_PERP, false, uint64(2401e6), uint64(part) * 1e6, true, uint8(3), uint128(0));
        vm.prank(address(vault));
        (bool ok,) = CORE_WRITER.call(
            abi.encodeWithSignature(
                "sendRawAction(bytes)", abi.encodePacked(uint8(1), HLConstants.LIMIT_ORDER_ACTION, args)
            )
        );
        require(ok);
        _nextBlocks(1);
        assertEq(uint64(_szi()), 224_000 - part, "the position fell by her part");
        // ...and the resolution still reads her slice as unfilled: the market is 3% under her 10 bps band.
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        w = vault.withdrawal(id);
        assertTrue(w.resolved && w.assets == 0, "cancelled: a close could not have filled there");
        assertEq(vault.balanceOf(mallory), shares, "her shares are back");
        // She holds the fall (and the account's own sale at the band's edge) like everyone: one price per share.
        assertApproxEqRel(
            _value(mallory) * 1e18 / shares, _value(bob) * 1e18 / vault.balanceOf(bob), 1e12, "the same price per share"
        );
        assertLt(_value(bob), bobBefore, "Bob carries the market's fall");
        assertGe(_value(bob), bobBefore * 90 / 100, "and no more than the fall and the sale");
    }

    /// FIXED (R11-5, 2): Bob's close fills; the leader's buy-back on that market inside the window is refused
    /// (`MarketBusy`), so the resolution reads his fill and he is paid, charged as quoted. The window is the credit
    /// window; other markets are free.
    function test_fixed_R11_5b_leaderBuyBackRefusedWhileTheCloseIsUnread_leaverPaid() public {
        uint256 shares = vault.balanceOf(bob);
        vm.prank(bob);
        uint256 id = vault.withdraw(shares, 0, 200, new uint32[](0));
        uint256 owed = vault.withdrawal(id).assets;
        _nextBlocks(1);
        uint64 part = 224_000 - uint64(_szi());
        assertGt(part, 0, "his close filled");
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.MarketBusy.selector, HYPE_PERP));
        vault.placeOrder(HYPE_PERP, true, PX, uint64(part) * 1e6, false, 3, 0);
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        assertTrue(vault.withdrawal(id).resolved);
        assertEq(vault.withdrawal(id).assets, owed, "read as filled: paid as quoted");
        assertEq(vault.balanceOf(bob), 0, "no shares back");
        // The market is free again once his withdrawal resolved.
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, 10e8, false, 3, 0);
    }
}
