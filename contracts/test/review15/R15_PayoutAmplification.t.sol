// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {PlatformTunables, TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 15, under payment at fulfilment. The finding: the fixed-claim model's payment cap read a price that
///         deducted every unpaid claim over the stayers' shares alone, so a fall between the requests and the payment
///         was charged to the leavers at `s_i / S_stay` (20-fold in a run), a 2% fall paid them nothing, and the
///         payment order decided who bore it. Now nothing is fixed at the request: the shares stay in the supply and
///         are paid at the unit price of the moment they are paid, so a fall is every holder's at their share of the
///         supply, the leavers' shares included, and the order of the payments does not change the price per share
///         (to the closing charge each payment leaves with the holders who remain). Strict vault: leader's seed 1,000
///         + Alice 10,000 + Bob 10,000, HYPE long at 5x with the margin in use; Alice and Bob both leave (a run: 95%
///         of the shares in the queue).
contract R15_PayoutAmplificationTest is VaultTestBase {
    OpenVault internal vault;
    uint64 internal constant PX0 = HYPE_ORACLE_RAW; // 25.0000

    function setUp() public override {
        super.setUp();
        VaultParams memory p = _params(TradingMode.Strict);
        p.performanceFeeBps = 0;
        // The production closing band (50 bps; the test base sets 200): the charge is 65 bps of the slice.
        PlatformTunables memory t = factory.tunables();
        t.closeBps = 50;
        vm.prank(owner);
        factory.setTunables(t);
        vault = _createVault(p);
        _deposit(vault, alice, 10_000e6);
        _deposit(vault, bob, 10_000e6);
        _setPx(PX0);
        _open(vault, HYPE_PERP, PX0, 26e8, 600e8, true);
        _nextBlocks(_creditBlocks() + 1);
        _useAllMargin(vault);
    }

    function _setPx(uint64 raw) internal {
        _mockOraclePx(HYPE_PERP, raw);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, raw);
    }

    function _notional() internal view returns (uint256) {
        return uint256(uint64(PrecompileLib.position(address(vault), HYPE_PERP).szi)) * PX0;
    }

    function _value(address who) internal view returns (uint256) {
        int256 nav = vault.netAssets();
        return nav <= 0 ? 0 : vault.balanceOf(who) * uint256(nav) / vault.totalSupply();
    }

    struct Run {
        uint256 supply0;
        uint256 notional0;
        uint256 leader0;
        uint256 sharesA;
        uint256 sharesB;
        uint256 idA;
        uint256 idB;
        uint256 unit0;
    }

    /// Alice and Bob request in the same block at 25: nothing is paid (the cash is short), their shares are locked.
    function _bothLeave() internal returns (Run memory r) {
        r.supply0 = vault.totalSupply();
        r.notional0 = _notional();
        r.leader0 = _value(leader);
        r.sharesA = vault.balanceOf(alice);
        r.sharesB = vault.balanceOf(bob);
        vm.prank(alice);
        r.idA = vault.withdraw(r.sharesA, 0, new uint32[](0));
        vm.prank(bob);
        r.idB = vault.withdraw(r.sharesB, 0, new uint32[](0));
        r.unit0 = vault.queueNeed() * 1e30 / vault.lockedShares();
        assertEq(vault.withdrawal(r.idA).paidShares, 0, "cash is short: nothing paid at the request");
        assertEq(vault.totalSupply(), r.supply0, "the shares stay in the supply");
        assertEq(vault.locked(alice), r.sharesA, "locked, not burned");
    }

    /// What a leaver gets per share, from the record.
    function _perShare(uint256 id) internal view returns (uint256) {
        return uint256(vault.withdrawal(id).paidAssets) * 1e30 / vault.withdrawal(id).paidShares;
    }

    /// R15-1 regression. HYPE falls 1% (5% of the NAV at 5x) between the requests and the payment. Both are paid at
    /// the unit price of the moment: about 5% under the price quoted at the request, like the leader's shares; the
    /// leader gains no more than the two charges.
    function test_R15_1_onePercentFallInARunIsBorneProRata() public {
        Run memory r = _bothLeave();
        _setPx(PX0 * 99 / 100);
        _nextBlocks(1);
        assertTrue(_processUntilPaid(vault, r.idB, new uint32[](0), 10), "both paid");
        uint256 unitA = _perShare(r.idA);
        uint256 unitB = _perShare(r.idB);
        uint256 leader1 = _value(leader);
        emit log_named_uint("unit price quoted at the request", r.unit0);
        emit log_named_uint("Alice paid per share", unitA);
        emit log_named_uint("Bob paid per share", unitB);
        emit log_named_uint("leader value before", r.leader0);
        emit log_named_uint("leader value after", leader1);
        // The fall is 1% of the notional over the whole supply: every share bears the same.
        uint256 fallPerShare = (r.notional0 / 100) * 1e30 / r.supply0;
        assertApproxEqRel(unitA, r.unit0 - fallPerShare, 0.002e18, "Alice: the quote less the fall per share");
        // (Bob, paid after her, gets her charge spread over the shares left: a little more per share.)
        assertGe(unitB + 1, unitA, "Bob no less than Alice");
        assertApproxEqRel(unitB, unitA, 0.01e18, "Bob: the same but for Alice's charge");
        // The leader bears his share of the fall and gets the two charges (65 bps of their slices), nothing more.
        uint256 charges = (r.sharesA + r.sharesB) * vault.withdrawal(r.idA).charge / 1e30;
        uint256 hisFall = (r.notional0 / 100) * 999 / 20_999;
        assertLe(leader1, r.leader0 + charges - hisFall + 1e6, "the charges less his share of the fall, at most");
        assertApproxEqRel(leader1, r.leader0 + charges - hisFall, 0.03e18, "and about that (less the rounds' fees)");
    }

    /// R15-2 regression. A 2% fall (10% of the NAV): both are paid, in full, at the price of the moment; nobody is
    /// paid 0 and no record closes with shares left.
    function test_R15_2_twoPercentFallInARunIsBorneProRata() public {
        Run memory r = _bothLeave();
        _setPx(PX0 * 98 / 100);
        _nextBlocks(1);
        assertTrue(_processUntilPaid(vault, r.idB, new uint32[](0), 10), "both paid");
        uint256 fallPerShare = (r.notional0 * 2 / 100) * 1e30 / r.supply0;
        assertApproxEqRel(_perShare(r.idA), r.unit0 - fallPerShare, 0.002e18, "Alice at the price of the moment");
        assertGe(_perShare(r.idB) + 1, _perShare(r.idA), "Bob no less than Alice");
        assertApproxEqRel(_perShare(r.idB), _perShare(r.idA), 0.01e18, "Bob too, but for Alice's charge");
        assertGt(vault.withdrawal(r.idA).paidAssets, 0, "paid something");
        assertEq(vault.lockedShares(), 0, "no queued shares left");
        assertEq(vault.totalSupply(), r.supply0 - r.sharesA - r.sharesB, "their shares burned as paid");
    }

    /// R15-3 regression. The order of the payments does not change the price per share: with the USDC on HyperEVM
    /// for both, one call paying both pays each the same unit price; Bob paying Alice alone first
    /// (`processWithdrawal(idA)`: payments stop at her record), then himself a block later, pays her the same and him
    /// the same plus her charge spread over the shares left (the charge is the remaining holders', Bob among them).
    function test_R15_3_paymentOrderDoesNotChangeThePricePerShare() public {
        Run memory r = _bothLeave();
        _setPx(PX0 * 99 / 100);
        _nextBlocks(1);
        // (Dealt USDC lifts the price; enough for both at it.)
        deal(address(usdc), address(vault), 400_000e6);
        uint256 snap = vm.snapshotState();
        vm.prank(keeper);
        vault.processWithdrawal(r.idB, new uint32[](0));
        assertTrue(_paid(vault, r.idA) && _paid(vault, r.idB), "both paid in one call");
        uint256 togetherA = _perShare(r.idA);
        uint256 togetherB = _perShare(r.idB);
        assertEq(togetherA, togetherB, "the same unit price in one call");
        vm.revertToState(snap);
        vm.prank(keeper);
        vault.processWithdrawal(r.idA, new uint32[](0));
        assertTrue(_paid(vault, r.idA) && !_paid(vault, r.idB), "Alice paid alone");
        _nextBlocks(1);
        vm.prank(keeper);
        vault.processWithdrawal(r.idB, new uint32[](0));
        assertTrue(_paid(vault, r.idB), "Bob paid after her");
        uint256 spread = r.sharesA * vault.withdrawal(r.idA).charge / (r.supply0 - r.sharesA);
        emit log_named_uint("Alice per share (one call)", togetherA);
        emit log_named_uint("Alice per share (alone first)", _perShare(r.idA));
        emit log_named_uint("Bob per share (one call)", togetherB);
        emit log_named_uint("Bob per share (after her)", _perShare(r.idB));
        emit log_named_uint("Alice's charge spread over the shares left, per share", spread);
        assertEq(_perShare(r.idA), togetherA, "Alice the same either way");
        assertApproxEqRel(_perShare(r.idB), togetherB + spread, 1e15, "Bob the same plus Alice's charge");
    }

    /// Control: the same fall with Alice and Bob staying (no requests). Each holder's value falls by their share.
    function test_R15_0_controlHoldersShareTheFall() public {
        uint256 a0 = _value(alice);
        uint256 l0 = _value(leader);
        _setPx(PX0 * 99 / 100);
        _nextBlocks(1);
        emit log_named_uint("Alice before", a0);
        emit log_named_uint("Alice after", _value(alice));
        emit log_named_uint("leader before", l0);
        emit log_named_uint("leader after", _value(leader));
        assertLt(_value(alice), a0);
        assertLt(_value(leader), l0);
    }
}
