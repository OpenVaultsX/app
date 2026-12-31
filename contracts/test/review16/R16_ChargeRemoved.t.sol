// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 16, pay at fulfilment, after the closing charge was removed. Strict vault, HYPE long at about 3.5x,
///         200 bps band. Alice holds 80%, Bob 13%, the leader 7%.
///
///  R16-1 (was: the fixed charge double-paid the leaver; A1 with the price falling between rounds, fills at the
///         band's edge): the realised closing cost of Alice's rounds and the falls are borne pro rata of what each
///         held when each round landed, her waiting shares included, and nothing else is taken from her but the
///         platform's close fee on each payment's part of the position. The stayers end up where pro rata of the
///         path puts them.
///  R16-2 (was: the fixed charge taken with no round): Alice requests at 5x, the leader closes the whole position
///         the next block at the mark; the queue is then paid from the free margin, no closing round goes out, and
///         Alice pays nothing but her part of the fills' taker fees: with the position flat the close fee is 0.
contract R16_ChargeRemovedTest is VaultTestBase {
    OpenVault internal vault;
    uint64 internal constant PX0 = HYPE_ORACLE_RAW; // 25.0000

    function setUp() public override {
        super.setUp();
        VaultParams memory p = _params(TradingMode.Strict);
        p.performanceFeeBps = 0;
        vault = _createVault(p);
        _deposit(vault, bob, 2000e6);
        _deposit(vault, alice, 12_000e6);
        _setPx(PX0);
        _open(vault, HYPE_PERP, PX0, 26e8, 600e8, true);
        _nextBlocks(_creditBlocks() + 1);
        // More HYPE on the margin: about 3.5x in all, so the rounds free margin as they close while the price falls.
        _open(vault, HYPE_PERP, PX0, 26e8, 1400e8, true);
        _nextBlocks(_creditBlocks() + 1);
    }

    function _setPx(uint64 raw) internal {
        _mockOraclePx(HYPE_PERP, raw);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, raw);
    }

    function _nav() internal view returns (uint256) {
        int256 nav = vault.netAssets();
        return nav <= 0 ? 0 : uint256(nav);
    }

    function _value(address who) internal view returns (uint256) {
        return vault.balanceOf(who) * _nav() / vault.totalSupply();
    }

    function _szi() internal view returns (uint256) {
        return uint256(uint64(PrecompileLib.position(address(vault), HYPE_PERP).szi));
    }

    struct Run {
        uint256 nav0;
        uint256 supply0;
        uint256 szi0;
        uint256 bobShares;
        uint256 leaderShares;
        uint256 aliceShares;
        uint256 id;
        uint256 fee;
        uint256 realised;
        uint256 rounds;
        uint64 px;
        /// @dev What each should bear of the path: the market's moves and the fills' costs of each round, pro rata of
        ///      what each held when the round landed (the leaver's unpaid shares included).
        uint256 aliceDue;
        uint256 bobDue;
        uint256 leaderDue;
    }

    /// The price falls 0.5% in each of the first rounds (and stays there); each landing block has the book 2% under
    /// the mark the round was priced at, so every fill is at the band's edge. Alice is paid round by round.
    function test_R16_1_A1_fallingPrice_everyoneBearsTheRealisedCostProRata() public {
        Run memory r;
        r.nav0 = _nav();
        r.supply0 = vault.totalSupply();
        r.szi0 = _szi();
        r.bobShares = vault.balanceOf(bob);
        r.leaderShares = vault.balanceOf(leader);
        r.aliceShares = vault.balanceOf(alice);
        vm.prank(alice);
        r.id = vault.withdraw(r.aliceShares, 0, new uint32[](0));
        r.px = PX0;
        for (; r.rounds < 25 && !_paid(vault, r.id); r.rounds++) {
            uint256 before = _szi();
            uint256 navBefore = _nav();
            uint256 supply = vault.totalSupply();
            uint256 unpaid = r.aliceShares - vault.withdrawal(r.id).paidShares;
            // The landing block: the book 2% under the mark the round was priced at.
            CoreSimulatorLib.setMarkPx(HYPE_PERP, r.px * 9800 / 10_000);
            _nextBlocks(1);
            // Between the first rounds the market falls 0.5% for good (then holds: at the leverage cap with the price
            // falling every round no margin would ever come free for the last sliver, and the stop would pay it).
            if (r.rounds < 4) r.px = uint64(uint256(r.px) * 9950 / 10_000);
            _setPx(r.px);
            r.realised += (before - _szi()) * r.px * 2 / 100;
            // The round's move of the vault (the fall, the fill's cost and fee), borne pro rata of the holdings then.
            uint256 move = navBefore > _nav() ? navBefore - _nav() : 0;
            r.aliceDue += move * unpaid / supply;
            r.bobDue += move * r.bobShares / supply;
            r.leaderDue += move * r.leaderShares / supply;
            _nextBlocks(_creditBlocks() + 1);
            vm.recordLogs();
            vm.prank(keeper);
            vault.processWithdrawal(r.id, new uint32[](0));
            r.fee += _feesPaid(vm.getRecordedLogs());
        }
        assertTrue(_paid(vault, r.id), "paid over the rounds");
        _report(r);
    }

    /// The platform's close fees the call's payments sent to the FeeRouter (`WithdrawalPaid.fee`).
    function _feesPaid(Vm.Log[] memory logs) internal view returns (uint256 fees) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != address(vault) || logs[i].topics[0] != IOpenVault.WithdrawalPaid.selector) continue;
            (,, uint256 fee,,) = abi.decode(logs[i].data, (uint256, uint256, uint256, uint256, bool));
            fees += fee;
        }
    }

    function _report(Run memory r) internal {
        // Conservation: what the vault held is what is left, what Alice was paid, the platform's fees and what the
        // path took (the falls and the fills' costs). Each bears of the path pro rata of what they held when each
        // round landed; Alice pays the platform's close fee on top and nothing else.
        uint256 alicePaid = vault.withdrawal(r.id).paidAssets;
        uint256 taken = r.aliceDue + r.bobDue + r.leaderDue;
        emit log_named_uint("rounds", r.rounds);
        emit log_named_uint("final px (1e4)", r.px);
        emit log_named_uint("NAV before", r.nav0);
        emit log_named_uint("NAV after", _nav());
        emit log_named_uint("the path took (falls + fills)", taken);
        emit log_named_uint("realised band-edge cost of her rounds", r.realised);
        emit log_named_uint("Alice: platform close fees", r.fee);
        emit log_named_uint("Alice: worth before", r.aliceShares * r.nav0 / r.supply0);
        emit log_named_uint("Alice: paid", alicePaid);
        emit log_named_uint("Alice: her share of the path", r.aliceDue);
        emit log_named_uint("Bob: worth before", r.bobShares * r.nav0 / r.supply0);
        emit log_named_uint("Bob: actual", _value(bob));
        emit log_named_uint("Bob: his share of the path", r.bobDue);
        emit log_named_uint("leader: worth before", r.leaderShares * r.nav0 / r.supply0);
        emit log_named_uint("leader: actual", _value(leader));
        emit log_named_uint("leader: his share of the path", r.leaderDue);
        uint256 tol = r.realised / 20;
        assertApproxEqAbs(r.nav0, _nav() + alicePaid + r.fee + taken, tol, "conservation");
        assertApproxEqAbs(_value(bob), r.bobShares * r.nav0 / r.supply0 - r.bobDue, tol, "Bob: pro rata of the path");
        assertApproxEqAbs(
            _value(leader), r.leaderShares * r.nav0 / r.supply0 - r.leaderDue, tol, "the leader: pro rata of the path"
        );
        assertApproxEqAbs(
            alicePaid, r.aliceShares * r.nav0 / r.supply0 - r.aliceDue - r.fee, tol, "Alice: pro rata, less the fee"
        );
        // No double charge: her whole cost of leaving is her share of the path plus the platform's fee, under the
        // realised cost of her rounds (she bore the charge AND her share of it before: about 1.8x).
        assertLt(r.aliceShares * r.nav0 / r.supply0 - alicePaid, r.realised + r.aliceDue, "no double charge");
        assertLt(r.fee, r.realised / 10, "the fee is small next to the cost of her closing");
    }

    /// Alice requests at 3.5x; the leader closes the position the next block at the mark. No round goes out: the queue
    /// is paid from the freed margin. With the position flat Alice pays no close fee at all; the fills' taker fees
    /// are everyone's pro rata.
    function test_R16_2_noRound_noChargeAndNoFeeOnAFlatBook() public {
        uint256 nav0 = _nav();
        uint256 supply0 = vault.totalSupply();
        uint256 aliceShares = vault.balanceOf(alice);
        uint256 aliceWorth0 = aliceShares * nav0 / supply0;
        uint256 bob0 = _value(bob);
        uint256 leader0 = _value(leader);
        vm.prank(alice);
        uint256 id = vault.withdraw(aliceShares, 0, new uint32[](0));
        // The request's own round (sent in the request call) lands this block at the mark: a fill at the mark costs
        // nothing but the taker fee. Then the leader closes whatever is left at the mark, reduce-only.
        _nextBlocks(1);
        uint256 realised;
        for (uint256 i = 0; i < 30 && _szi() != 0; i++) {
            // Within the order cap (maxOrderNotionalBps of the NAV) each; szi is in szDecimals (1e2 per HYPE), an
            // order size in 1e8 per HYPE.
            uint256 capSzi = _nav() * vault.maxOrderNotionalBps() / 10_000 * 9 / 10 / PX0;
            uint64 size = uint64((_szi() < capSzi ? _szi() : capSzi) * 1e6);
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, false, 248e7, size, true, 3, 0);
            _nextBlocks(2);
        }
        assertEq(_szi(), 0, "flat");
        _nextBlocks(_creditBlocks() + 2);
        uint256 fees;
        for (uint256 i = 0; i < 6 && !_paid(vault, id); i++) {
            vm.recordLogs();
            vm.prank(keeper);
            vault.processWithdrawal(id, new uint32[](0));
            fees += _feesPaid(vm.getRecordedLogs());
            _nextBlocks(_creditBlocks() + 2);
        }
        assertTrue(_paid(vault, id), "paid");
        uint256 paid = vault.withdrawal(id).paidAssets;
        realised = nav0 - (_nav() + paid + fees);
        emit log_named_uint("Alice worth before", aliceWorth0);
        emit log_named_uint("Alice paid", paid);
        emit log_named_uint("Alice: platform close fees", fees);
        emit log_named_uint("Alice cost of leaving", aliceWorth0 - paid);
        emit log_named_uint("realised cost of the vault (fees at the mark)", realised);
        emit log_named_uint("Bob before", bob0);
        emit log_named_uint("Bob after", _value(bob));
        emit log_named_uint("leader before", leader0);
        emit log_named_uint("leader after", _value(leader));
        // The request's own round closed a part at the mark with a position still open: that payment's part pays
        // the close fee; the rest, paid with the book flat, pays none.
        assertLt(fees, aliceWorth0 * 2 / 1000, "the close fee is a few bps, on the part paid with a position open");
        assertApproxEqRel(
            aliceWorth0 - paid, realised * aliceShares / supply0 + fees, 0.1e18, "her share of the fills' fees + fee"
        );
        assertApproxEqRel(
            _value(bob) + _value(leader),
            bob0 + leader0 - realised * (supply0 - aliceShares) / supply0,
            1e15,
            "the stayers bear their share of the fills' fees, nothing else"
        );
    }
}
