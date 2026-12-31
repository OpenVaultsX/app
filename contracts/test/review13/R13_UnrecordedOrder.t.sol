// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {LEADER_TOUCHED_KEY} from "../../src/types/Constants.sol";
import {Slice, TradingMode, VaultParams, Withdrawal} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 13, R13-3: `noteLeaderOrder` marks only a slice that already exists. A leader order sent BEFORE
///         the round's slice is recorded, but landing with it on HyperCore, is not recorded: the same block ahead of
///         the leaver's `withdraw` (the leader's own alt, or anyone's withdraw the leader sees coming), or ahead of
///         the `processWithdrawal` that sends a chunk of a round of more than CLOSES_PER_CALL markets (the market not
///         walked yet has no slice). The round's `before` is the position without the leader's order, so the fall
///         the order causes is read as the leaver's fill, with no band check (the untouched reading).
///         Here: the leader's reduce-only IOC for 200 HYPE at -0.9% goes out in the block before Alice's withdraw;
///         the mark dips 0.2% for the next block: the leader's sale fills, Alice's IOC at -10 bps does not; the
///         slice is unmarked; Alice is paid as filled although nothing of hers filled, and the vault sold her slice
///         0.2% under her reference. In the simulator the leader's order fills at the mark; on HyperCore it fills at
///         the best bid down to the leader's limit (the vault's 1% band), the documented bound of a touched slice,
///         so the loss to the stayers is the same as the recorded case; what differs is the record (and with it the
///         band check at the read, which an unrecorded order escapes).
contract R13_UnrecordedOrderTest is VaultTestBase {
    OpenVault internal vault;
    uint64 internal constant PX0 = HYPE_ORACLE_RAW;

    function setUp() public override {
        super.setUp();
        VaultParams memory p = _params(TradingMode.Strict);
        p.performanceFeeBps = 0;
        vault = _createVault(p);
        _deposit(vault, leader, 9000e6);
        _deposit(vault, bob, 10_000e6);
        _deposit(vault, alice, 10_000e6);
        _setPx(PX0);
        _open(vault, HYPE_PERP, PX0, 26e8, 600e8, true);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 1);
        _nextBlocks(_creditBlocks() + 1);
        assertEq(_szi(), 60_000, "600 HYPE long");
    }

    function _szi() internal view returns (int64) {
        return PrecompileLib.position(address(vault), HYPE_PERP).szi;
    }

    function _setPx(uint64 raw) internal {
        _mockOraclePx(HYPE_PERP, raw);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, raw);
    }

    function _value(address who) internal view returns (uint256) {
        int256 nav = vault.netAssets();
        return nav <= 0 ? 0 : vault.balanceOf(who) * uint256(nav) / vault.totalSupply();
    }

    /// The leader's sale in the same block, before Alice's request: unrecorded, read as her fill.
    function test_R13_3_leaderOrderBeforeTheWithdraw_sameBlock_unrecorded_readAsTheLeaversFill() public {
        uint256 nav0 = uint256(vault.netAssets());
        // 1. The leader's reduce-only IOC: 200 HYPE at 24.775 (-0.9%, inside the vault's 1% band).
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, false, 2_477_500_000, 200e8, true, 3, 0);
        // 2. Alice's request in the same block: her round records before = 600 (the sale has not landed).
        uint256 shares = vault.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, 10, new uint32[](0));
        Withdrawal memory w = vault.withdrawal(id);
        assertEq(uint256(w.sentBlock), block.number, "round out");
        // 3. Both land in the next block with the mark 0.2% down: the leader's sale fills at 24.95, Alice's IOC at
        //    24.975 does not.
        _setPx(PX0 * 998 / 1000);
        _nextBlocks(1);
        assertApproxEqAbs(uint256(uint64(_szi())), 40_000, 2, "the position fell by the leader's 200, not hers");
        _setPx(PX0);
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        Withdrawal memory r = vault.withdrawal(id);
        assertTrue(r.resolved);
        assertEq(r.assets, w.assets, "read as filled in full: paid as quoted");
        emit log_named_uint("alice: paid", r.assets);
        // The vault sold 200 HYPE at 24.95 and paid Alice for them at 25 less her charge: the stayers' value against
        // the honest fill at 25 is lower by 200 x 0.05 = 10 USDC (the dip), in the simulator; on HyperCore by the
        // leader's execution against the reference, down to the leader's band.
        uint256 bobHonest = (nav0 - w.assets) / 2;
        emit log_named_uint("bob: honest value", bobHonest);
        emit log_named_uint("bob: value now   ", _value(bob));
        assertLt(_value(bob), bobHonest, "the stayers bore the leader's execution against her reference");
        assertApproxEqAbs(bobHonest - _value(bob), 5e6, 1e6, "5 USDC each of the 10 USDC gap");
    }

    /// The record is missing: the slice's key never carries LEADER_TOUCHED_KEY, so the band check that a recorded
    /// order triggers never runs. With the price 5% down at the read, a recorded order would have cancelled the
    /// slice (out of band); the unrecorded one still pays her at 25 for a slice sold at 24.95, while the reference
    /// at the read is 23.75: the untouched reading has no band.
    function test_R13_3_unrecorded_noBandCheck_paidAtTheReferenceWhateverThePriceAtTheRead() public {
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, false, 2_477_500_000, 200e8, true, 3, 0);
        uint256 aliceShares = vault.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(aliceShares, 0, 10, new uint32[](0));
        Withdrawal memory w = vault.withdrawal(id);
        _setPx(PX0 * 998 / 1000);
        _nextBlocks(1);
        assertApproxEqAbs(uint256(uint64(_szi())), 40_000, 2);
        _setPx(PX0 * 95 / 100);
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        assertEq(vault.withdrawal(id).assets, w.assets, "paid in full at 25 with the market at 23.75");
    }

    /// Control: the same leader order sent AFTER the request (a block later) is recorded; the slice then reads by the
    /// band and, with the price 5% down at the read, is cancelled.
    function test_R13_3_control_leaderOrderAfterTheRequest_recorded_bandApplies() public {
        uint256 aliceShares = vault.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(aliceShares, 0, 10, new uint32[](0));
        _setPx(PX0 * 998 / 1000);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, false, 2_477_500_000, 200e8, true, 3, 0);
        _nextBlocks(1);
        _setPx(PX0 * 95 / 100);
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        assertEq(vault.withdrawal(id).assets, 0, "recorded: out of band, cancelled");
    }
}
