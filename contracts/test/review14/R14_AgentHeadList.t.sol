// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 14, swing pricing, Agent mode. The closing rounds reduce only the perps the FIRST unpaid withdrawal
///         listed (`_sendRound`: `_marketsOf[payHead]`), and the leaver picks that list. `_checkMarkets` only asks that
///         one listed perp holds a position. So a small leaver who lists a small held market and leaves the big one out
///         (R14-1) makes every round cut the market of their choice, round after round, until it is gone; frees too
///         little to be paid; blocks everyone behind them (FIFO); and a day later anyone fires the overdue stop on a
///         vault that is otherwise healthy and fully able to pay. (R14-2) The same list choice prices the unlisted
///         positions at the platform's DEFAULT band instead of their market's band, so a wide band set for a thin market
///         is charged only to leavers who list it.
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

    /// R14-1: Alice (2,000 of 21,000) lists only TEST (1,000 USD, 200 USD margin). Every round cuts TEST and nothing
    /// else; the queue never gets her ~1,800; Bob's later honest withdrawal (listing HYPE) waits behind her; HYPE is
    /// never touched; after WITHDRAWAL_GRACE anyone stops the vault.
    function test_R14_1_headListStarvesQueueAndStopsHealthyVault() public {
        int64 hype0 = _szi(HYPE_PERP);
        int64 test0 = _szi(TEST_PERP);
        uint256 free0 = PrecompileLib.withdrawable(address(vault));
        emit log_named_int("HYPE size before (1e2 units)", hype0);
        emit log_named_int("TEST size before (1e2 units)", test0);
        emit log_named_uint("withdrawable before", free0);

        uint256 shares = vault.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, _list(TEST_PERP));
        uint256 owed = vault.withdrawal(id).assets;
        emit log_named_uint("Alice owed (fixed)", owed);

        // Anyone drives the queue for 40 round windows.
        bool paid = _processUntilPaid(vault, id, _list(TEST_PERP), 40);
        emit log_named_int("TEST size after 40 windows", _szi(TEST_PERP));
        emit log_named_int("HYPE size after 40 windows", _szi(HYPE_PERP));
        emit log_named_uint("still owed", vault.totalOwed());
        assertFalse(paid, "Alice is never paid");
        assertLt(_szi(TEST_PERP), test0 / 40, "the market she listed is cut to a dust remnant (under 25 USD)");
        assertEq(_szi(HYPE_PERP), hype0, "the rounds never touch HYPE");

        // Bob, honest, lists HYPE: his request is accepted but the rounds still use the head's list.
        vm.prank(bob);
        uint256 idBob = vault.withdraw(1000e18, 0, _list(HYPE_PERP));
        assertFalse(_processUntilPaid(vault, idBob, _list(HYPE_PERP), 10), "Bob waits behind the head");
        assertEq(_szi(HYPE_PERP), hype0, "still nothing closed for him");

        // Healthy vault: HYPE alone could pay everyone many times over. A day later anyone stops it.
        assertGt(_value(bob), 9000e6, "Bob's shares are worth their money");
        vm.warp(block.timestamp + vault.WITHDRAWAL_GRACE() + 1);
        vm.prank(keeper);
        vault.triggerEmergency(id, new uint32[](0), new uint32[](0), new uint64[](0));
        assertTrue(vault.emergency(), "overdue stop fired on a healthy vault");
    }

    /// R14-2: the platform widens HYPE's band to 500 bps (a thin book). Alice's charge on her HYPE slice is 500 bps
    /// when she lists HYPE, but the DEFAULT 200 bps when she leaves it off the list: the stayers get 300 bps less on
    /// her share of the thin market, and that market is never closed for her either.
    function test_R14_2_unlistedSliceChargedDefaultBand() public {
        vm.prank(owner);
        factory.setCloseBps(HYPE_PERP, 500);
        uint256 shares = vault.balanceOf(alice);

        uint256 snap = vm.snapshotState();
        vm.prank(alice);
        uint256 idA = vault.withdraw(shares, 0, _list(HYPE_PERP, TEST_PERP));
        uint256 paidListed = vault.withdrawal(idA).assets;
        vm.revertToState(snap);

        vm.prank(alice);
        uint256 idB = vault.withdraw(shares, 0, _list(TEST_PERP));
        uint256 paidUnlisted = vault.withdrawal(idB).assets;

        uint256 hypeNotional = uint256(uint64(_szi(HYPE_PERP))) * PrecompileLib.markPx(HYPE_PERP);
        uint256 slice = hypeNotional * shares / (vault.totalSupply() + shares);
        emit log_named_uint("Alice's HYPE slice (USDC)", slice);
        emit log_named_uint("owed when HYPE listed (500 bps)", paidListed);
        emit log_named_uint("owed when HYPE unlisted (default 200 bps)", paidUnlisted);
        emit log_named_uint("stayers' lost charge", paidUnlisted - paidListed);
        assertGt(paidUnlisted, paidListed, "leaving the wide-band market off the list pays more");
        assertApproxEqAbs(paidUnlisted - paidListed, slice * 300 / 10_000, 2, "exactly the band difference");
    }
}
