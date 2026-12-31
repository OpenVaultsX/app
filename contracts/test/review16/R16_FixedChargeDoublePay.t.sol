// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 16, pay at fulfilment. Strict vault, HYPE long at 5x with all the margin, 200 bps band.
///         Alice holds 80%, Bob 13%, the leader 7%.
///
///  R16-1 (A1 redone, the price falling 2% between rounds, fills at the band's edge): the realised closing cost of
///         Alice's rounds is borne by EVERY share pro rata, her waiting shares included, while her fixed charge is
///         taken in full off every payment. She pays the charge AND most of the realised cost; the stayers end up
///         richer than had she stayed (control: same price path, nobody leaves).
///  R16-2 (the fixed charge with no round): Alice requests at 5x, the leader closes the whole position the next
///         block at the mark; the queue is then paid from free margin, no closing round goes out, yet Alice pays the
///         whole 5x closing charge (~10.7% of her value). The stayers keep it.
contract R16_FixedChargeDoublePayTest is VaultTestBase {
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
        _useAllMargin(vault);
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
        uint256 charge;
        uint256 realised;
        uint256 rounds;
        uint64 px;
    }

    /// The price falls 2% per round (and stays there); each landing block has the book another 2% under, so every
    /// fill is at the band's edge. Alice is paid round by round.
    function test_R16_1_A1_fallingPrice_leaverPaysChargeAndRealisedCost_stayersGain() public {
        Run memory r;
        r.nav0 = _nav();
        r.supply0 = vault.totalSupply();
        r.szi0 = _szi();
        r.bobShares = vault.balanceOf(bob);
        r.leaderShares = vault.balanceOf(leader);
        r.aliceShares = vault.balanceOf(alice);
        vm.prank(alice);
        r.id = vault.withdraw(r.aliceShares, 0, new uint32[](0));
        r.charge = r.aliceShares * vault.withdrawal(r.id).charge / 1e30;
        r.px = PX0;
        for (; r.rounds < 15 && !_paid(vault, r.id); r.rounds++) {
            uint256 before = _szi();
            // The landing block: the book 2% under the mark the round was priced at.
            CoreSimulatorLib.setMarkPx(HYPE_PERP, r.px * 9800 / 10_000);
            _nextBlocks(1);
            // Between rounds the market falls 2% for good.
            r.px = uint64(uint256(r.px) * 9800 / 10_000);
            _setPx(r.px);
            r.realised += (before - _szi()) * r.px * 2 / 100;
            _nextBlocks(_creditBlocks() + 1);
            vm.prank(keeper);
            vault.processWithdrawal(r.id, new uint32[](0));
        }
        assertTrue(_paid(vault, r.id), "paid over the rounds");
        _report(r);
    }

    function _report(Run memory r) internal {
        // Benchmark: the vault on the same path (the position as it shrank, the price as it fell) with the closes
        // free of cost, i.e. everything that is left plus what Alice was paid plus the realised band-edge cost
        // (conservation). Pro rata of it is what each holder bears of the fall and nothing of the closing.
        uint256 alicePaid = vault.withdrawal(r.id).paidAssets;
        uint256 navNoCost = _nav() + alicePaid + r.realised;
        uint256 bobPro = r.bobShares * navNoCost / r.supply0;
        uint256 leaderPro = r.leaderShares * navNoCost / r.supply0;
        uint256 alicePro = r.aliceShares * navNoCost / r.supply0;
        emit log_named_uint("rounds", r.rounds);
        emit log_named_uint("final px (1e4)", r.px);
        emit log_named_uint("NAV before", r.nav0);
        emit log_named_uint("NAV on the path with free closes", navNoCost);
        emit log_named_uint("Alice: fixed charge", r.charge);
        emit log_named_uint("realised band-edge cost of her rounds", r.realised);
        emit log_named_uint("Alice: pro rata of the path", alicePro);
        emit log_named_uint("Alice: paid", alicePaid);
        emit log_named_uint("Alice: cost of leaving (pro rata - paid)", alicePro - alicePaid);
        emit log_named_uint("Bob: pro rata of the path", bobPro);
        emit log_named_uint("Bob: actual", _value(bob));
        emit log_named_uint("leader: pro rata of the path", leaderPro);
        emit log_named_uint("leader: actual", _value(leader));
        // The stayers bear nothing of her closing: they come out above their pro-rata share of the path...
        assertGe(_value(bob) + 1e6, bobPro, "Bob bears at most dust of the closing");
        assertGe(_value(leader) + 1e6, leaderPro, "the leader too");
        uint256 stayersGain = _value(bob) + _value(leader) - bobPro - leaderPro;
        emit log_named_uint("stayers' gain over pro rata", stayersGain);
        // ...and the leaver pays more than the realised cost of her own closing: the charge in full, plus her
        // pro-rata part of the realised cost through the price her waiting shares are paid at.
        assertGt(alicePro - alicePaid, r.realised, "the leaver pays more than the realised cost");
        assertGt(alicePro - alicePaid, r.charge, "and more than her charge");
    }

    /// Alice requests at 5x; the leader closes the position the next block at the mark. No round goes out: the queue
    /// is paid from the freed margin. Alice still pays the whole fixed charge.
    function test_R16_2_fixedCharge_takenWithoutAnyRound() public {
        uint256 nav0 = _nav();
        uint256 supply0 = vault.totalSupply();
        uint256 aliceShares = vault.balanceOf(alice);
        uint256 aliceWorth0 = aliceShares * nav0 / supply0;
        uint256 bob0 = _value(bob);
        uint256 leader0 = _value(leader);
        vm.prank(alice);
        uint256 id = vault.withdraw(aliceShares, 0, new uint32[](0));
        uint256 charge = aliceShares * vault.withdrawal(id).charge / 1e30;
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
        for (uint256 i = 0; i < 6 && !_paid(vault, id); i++) {
            vm.prank(keeper);
            vault.processWithdrawal(id, new uint32[](0));
            _nextBlocks(_creditBlocks() + 2);
        }
        assertTrue(_paid(vault, id), "paid");
        uint256 paid = vault.withdrawal(id).paidAssets;
        realised = nav0 - (_nav() + paid);
        emit log_named_uint("Alice worth before", aliceWorth0);
        emit log_named_uint("Alice fixed charge (5x, 200 bps band)", charge);
        emit log_named_uint("Alice paid", paid);
        emit log_named_uint("Alice cost of leaving", aliceWorth0 - paid);
        emit log_named_uint("realised cost of the vault (fees at the mark)", realised);
        emit log_named_uint("Bob before", bob0);
        emit log_named_uint("Bob after", _value(bob));
        emit log_named_uint("leader before", leader0);
        emit log_named_uint("leader after", _value(leader));
        assertGt(aliceWorth0 - paid, charge * 9 / 10, "she pays about the whole charge");
        assertGt(_value(bob) + _value(leader) - bob0 - leader0, charge / 2, "the stayers keep most of it");
    }
}
