// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 14, swing pricing, Agent mode. Before the fix the closing rounds reduced only the perps the FIRST
///         unpaid withdrawal listed, and the leaver picked that list: a small leaver listing a small held market made
///         every round cut that market alone, was never paid, blocked everyone behind them and a day later anyone
///         fired the overdue stop on a healthy vault (R14-1). Now each round reduces the list of the call that sends
///         it: a withdrawal's own list serves its own call's round, every later round takes `processWithdrawal`'s
///         `markets` (anyone's call; the site lists every open position), checked as a withdrawal's list is, and a
///         call whose list holds no position while perps are open is refused when a round is due (NothingToClose).
///         (R14-2, accepted residual) the unlisted rest of the perps is charged the platform's default band, not each
///         market's: a wide band set for a thin market is charged only to leavers who list it.
///         Setup: leader 9,000 + Bob 10,000 + Alice 2,000; TEST perp (151) 1,000 USD long, HYPE long with the rest of
///         the margin at 5x.
contract R14_AgentHeadListTest is VaultTestBase {
    OpenVault internal vault;
    uint32 internal constant TEST_PERP = 151;
    uint64 internal constant PX0 = HYPE_ORACLE_RAW; // 25.0000

    function setUp() public override {
        super.setUp();
        hyperCore.registerPerpAssetInfo(
            TEST_PERP,
            PrecompileLib.PerpAssetInfo({
                coin: "TEST", marginTableId: 52, szDecimals: 2, maxLeverage: 10, onlyIsolated: false
            })
        );
        VaultParams memory p = _params(TradingMode.Agent);
        p.performanceFeeBps = 0;
        vault = _createVault(p);
        _deposit(vault, leader, 9000e6);
        _deposit(vault, bob, 10_000e6);
        _deposit(vault, alice, 2000e6);
        _mockOraclePx(HYPE_PERP, PX0);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, PX0);
        // 40 TEST at 25 = 1,000 USD, then the rest of the margin into HYPE.
        _open(vault, TEST_PERP, PX0, 26e8, 40e8, true);
        _nextBlocks(_creditBlocks() + 1);
        _useAllMargin(vault);
    }

    function _szi(uint32 perp) internal view returns (int64) {
        return PrecompileLib.position(address(vault), perp).szi;
    }

    function _list(uint32 a) internal pure returns (uint32[] memory m) {
        m = new uint32[](1);
        m[0] = a;
    }

    function _list(uint32 a, uint32 b) internal pure returns (uint32[] memory m) {
        m = new uint32[](2);
        m[0] = a;
        m[1] = b;
    }

    function _value(address who) internal view returns (uint256) {
        int256 nav = vault.netAssets();
        return nav <= 0 ? 0 : vault.balanceOf(who) * uint256(nav) / vault.totalSupply();
    }

    /// R14-1 regression: Alice (2,000 of 21,000) lists only TEST. Her own call's round cuts TEST alone; from then on
    /// the rounds reduce what the caller lists: anyone's `processWithdrawal` with the full list (HYPE and TEST) pays
    /// her within a few windows, Bob's later withdrawal (listing HYPE) is paid after her, HYPE was reduced for both,
    /// and the overdue stop is never reached.
    function test_R14_1_anyonesFullListPaysTheQueue() public {
        int64 hype0 = _szi(HYPE_PERP);
        int64 test0 = _szi(TEST_PERP);
        uint256 shares = vault.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, _list(TEST_PERP));
        _nextBlocks(2);
        assertLt(_szi(TEST_PERP), test0, "her own call's round cut the market she listed");
        assertEq(_szi(HYPE_PERP), hype0, "and nothing else");

        assertTrue(_processUntilPaid(vault, id, _list(HYPE_PERP, TEST_PERP), 8), "paid by anyone's full-list rounds");
        assertLt(_szi(HYPE_PERP), hype0, "HYPE reduced for her");
        assertGt(_szi(TEST_PERP), test0 / 2, "TEST reduced only by its share, not to a remnant");

        vm.prank(bob);
        uint256 idBob = vault.withdraw(1000e18, 0, _list(HYPE_PERP));
        assertTrue(_processUntilPaid(vault, idBob, _list(HYPE_PERP, TEST_PERP), 8), "Bob paid too");

        vm.warp(block.timestamp + vault.WITHDRAWAL_GRACE() + 1);
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.EmergencyConditionNotMet.selector);
        vault.triggerEmergency(id, new uint32[](0), new uint32[](0), new uint64[](0));
        assertFalse(vault.emergency(), "no stop: nothing is overdue");
    }

    /// R14-1 guard: when a round is due, a `processWithdrawal` whose list holds no position (an empty list, or one
    /// of a flat market) is refused, so it cannot spend the round's window for nothing; a list that holds a position
    /// goes through. Within the window, when no round is due, any list pays what it can.
    function test_R14_1_listWithoutPositionIsRefusedWhenARoundIsDue() public {
        uint256 shares = vault.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, _list(TEST_PERP));
        // Within the window: no round due, the empty list is fine.
        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));
        _nextBlocks(_creditBlocks() + 2);
        assertFalse(_paid(vault, id), "still short");
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.NothingToClose.selector);
        vault.processWithdrawal(id, new uint32[](0));
        // The format checks of a withdrawal's list apply.
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.MarketsNotSorted.selector);
        vault.processWithdrawal(id, _list(TEST_PERP, HYPE_PERP));
        vm.prank(keeper);
        vault.processWithdrawal(id, _list(HYPE_PERP, TEST_PERP));
        assertEq(vault.lastRoundBlock(), block.number, "the round went out");
    }

    /// R14-2 (gone with the closing charge, review 16 R16-4): the platform widens HYPE's band to 500 bps (a thin
    /// book). Whether Alice lists HYPE or leaves it off her list changes nothing she pays: the only fee is the
    /// platform's close fee on her part of every position at the payment; the band is the rounds' price limit alone.
    function test_R14_2_listChangesNothingTheLeaverPays() public {
        vm.prank(owner);
        factory.setCloseBps(HYPE_PERP, 500);
        uint256 shares = vault.balanceOf(alice);
        (, uint256 quote) = vault.quotePrices();

        uint256 snap = vm.snapshotState();
        vm.prank(alice);
        uint256 idA = vault.withdraw(shares, 0, _list(HYPE_PERP, TEST_PERP));
        assertTrue(_processUntilPaid(vault, idA, _list(HYPE_PERP, TEST_PERP), 8), "paid, HYPE listed");
        uint256 paidListed = vault.withdrawal(idA).paidAssets;
        vm.revertToState(snap);

        vm.prank(alice);
        uint256 idB = vault.withdraw(shares, 0, _list(TEST_PERP));
        // (Anyone's later list closes HYPE too: the rounds are the queue's, not the request's.)
        assertTrue(_processUntilPaid(vault, idB, _list(HYPE_PERP, TEST_PERP), 8), "paid, HYPE unlisted");
        uint256 paidUnlisted = vault.withdrawal(idB).paidAssets;

        emit log_named_uint("her shares at the quote", shares * quote / 1e30);
        emit log_named_uint("paid with HYPE listed", paidListed);
        emit log_named_uint("paid with HYPE unlisted", paidUnlisted);
        // Both near the quote less the 10 bps close fee on her part of the positions (the rounds' fills at the mark
        // cost the taker fee, everyone's); the list moves nothing but which market the rounds close.
        assertApproxEqRel(paidListed, shares * quote / 1e30, 1e16, "listed: the exit price less the fee");
        assertApproxEqRel(paidUnlisted, paidListed, 1e16, "unlisted: the same");
    }
}
