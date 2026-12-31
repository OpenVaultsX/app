// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {VaultMath} from "../../src/libraries/VaultMath.sol";
import {BPS} from "../../src/types/Constants.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 16, the round fee: a queued payment pays the vault the platform's taker fee on the paid part's slice
///         of the positions, for the stayers' part of the supply, only once a closing round went out for it, in the
///         request's own call or later (`lastRoundBlock >= requestedBlock`). Strict vault, HYPE long, 200 bps band; Alice 80%, Bob 13%,
///         the leader 7%. Performance fee 0, close fee 10 bps (the test base's).
///
///  Attack table (SECURITY_REVIEW, "Round fee"):
///   - a request split to be paid from free cash pays no round fee (intended);
///   - a request whose own call sends the round, paid by the next call: the round fee;
///   - a deposit that brings the cash without a round: no round fee;
///   - the leader closes the positions himself after a request, no round: no fee for him to capture;
///   - no double charge (A1): the leaver's whole cost is her share of the path, the platform fee and a round fee a
///     small fraction of the rounds' realised cost;
///   - the fee never exceeds the payout and is tiny against the price at any allowed leverage.
contract R16_RoundFeeTest is VaultTestBase {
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
    }

    function _setPx(uint64 raw) internal {
        _mockOraclePx(HYPE_PERP, raw);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, raw);
    }

    function _szi() internal view returns (uint256) {
        return uint256(uint64(PrecompileLib.position(address(vault), HYPE_PERP).szi));
    }

    /// @dev The round fees the call's payments kept for the vault (`WithdrawalPaid.roundFee`), all records.
    function _roundFees(Vm.Log[] memory logs) internal view returns (uint256 fees) {
        return _roundFeesOf(logs, type(uint256).max);
    }

    /// @dev The round fees of record `id`'s payments in the call (every record's with `type(uint256).max`).
    function _roundFeesOf(Vm.Log[] memory logs, uint256 id) internal view returns (uint256 fees) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != address(vault) || logs[i].topics[0] != IOpenVault.WithdrawalPaid.selector) continue;
            if (id != type(uint256).max && uint256(logs[i].topics[1]) != id) continue;
            (,,, uint256 roundFee,) = abi.decode(logs[i].data, (uint256, uint256, uint256, uint256, bool));
            fees += roundFee;
        }
    }

    /// A request paid from free cash (the vault's HyperEVM buffer), split in two quarters so each is paid whole in
    /// its own call: no round goes out, no round fee. Intended: the fee is for the rounds' cost, and there was none.
    function test_splitRequestPaidFromFreeCash_noRoundFee() public {
        deal(address(usdc), address(vault), 20_000e6);
        uint256 quarter = vault.balanceOf(alice) / 4;
        for (uint256 i = 0; i < 2; i++) {
            vm.recordLogs();
            vm.prank(alice);
            uint256 id = vault.withdraw(quarter, 0, new uint32[](0));
            assertTrue(_paid(vault, id), "paid in its own call");
            assertEq(_roundFees(vm.getRecordedLogs()), 0, "no round, no round fee");
            _nextBlocks(_creditBlocks() + 1);
        }
        assertEq(vault.balanceOf(alice), quarter * 2, "two quarters paid");
    }

    /// Alice's request is short: its own call sends a round. Bob requests a block later, within the credit window, so
    /// his call sends none. Carol's deposit then brings the cash and pays both: Alice's shares pay the round fee (a
    /// round went out for her request, in its own call), Bob's pay none (no round went out in his block or later).
    function test_depositBringsTheCash_feeOnlyWhereARoundWentOut() public {
        _useAllMargin(vault);
        uint256 shares = vault.balanceOf(alice) / 8;
        vm.prank(alice);
        uint256 idA = vault.withdraw(shares, 0, new uint32[](0));
        assertEq(vault.lastRoundBlock(), block.number, "the request's own round went out");
        assertFalse(_paid(vault, idA), "short: waits");
        _nextBlocks(1);
        uint256 bobShares = vault.balanceOf(bob) / 4;
        vm.prank(bob);
        uint256 idB = vault.withdraw(bobShares, 0, new uint32[](0));
        assertLt(vault.lastRoundBlock(), block.number, "no round in Bob's block: within the window");
        _nextBlocks(1);
        address carol = makeAddr("carol");
        _fund(carol, 20_000e6);
        _approveVault(vault, carol);
        vm.recordLogs();
        vm.prank(carol);
        vault.deposit(10_000e6, type(uint256).max);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertTrue(_paid(vault, idA) && _paid(vault, idB), "the deposit paid both");
        assertGt(_roundFeesOf(logs, idA), 0, "Alice: a round went out for her request");
        assertEq(_roundFeesOf(logs, idB), 0, "Bob: no round in his block or later, no round fee");
    }

    /// A request whose own call sends the round, paid by the next `processWithdrawal` once the closes landed: the
    /// round fee, the formula's to the unit.
    function test_ownCallsRound_paidByTheNextCall_paysTheRoundFee() public {
        _useAllMargin(vault);
        uint256 shares = vault.balanceOf(alice) / 8;
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        uint64 requestBlock = uint64(block.number);
        assertEq(vault.lastRoundBlock(), requestBlock, "the request's own round went out");
        _nextBlocks(_creditBlocks() + 1);
        // The next calls: the first asks HyperCore for the freed USDC, the one a block later pays (each payment's
        // fee from the state at its call).
        uint256 fees;
        uint256 expected;
        for (uint256 i = 0; i < 4 && !_paid(vault, id); i++) {
            uint256 stayers = vault.totalSupply() - vault.lockedShares();
            vm.recordLogs();
            vm.prank(keeper);
            vault.processWithdrawal(id, new uint32[](0));
            Vm.Log[] memory logs = vm.getRecordedLogs();
            fees += _roundFeesOf(logs, id);
            expected += _expectedFee(logs, 0, stayers, vault.totalSupply() + _paidIn(logs));
            _nextBlocks(2);
        }
        assertTrue(_paid(vault, id), "paid by the next calls");
        assertEq(vault.lastRoundBlock(), requestBlock, "no other round");
        assertGt(expected, 0, "a fee is due");
        assertApproxEqAbs(fees, expected, 4, "the round fee as defined");
    }

    /// Bob's small request sends a round; Alice requests a block later, within the window, so hers sends none. The
    /// leader then closes the whole position himself at the mark and the free margin pays her: no round went out in
    /// her block or later, no round fee for her, so the leader cannot capture one by closing for her.
    function test_leaderClosesHimself_noRoundFee() public {
        _useAllMargin(vault);
        uint256 bobShares = vault.balanceOf(bob) / 10;
        vm.prank(bob);
        vault.withdraw(bobShares, 0, new uint32[](0));
        _nextBlocks(1);
        uint256 shares = vault.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        uint64 requestBlock = uint64(block.number);
        assertLt(vault.lastRoundBlock(), requestBlock, "no round in her block: within the window of Bob's");
        _nextBlocks(1);
        for (uint256 i = 0; i < 30 && _szi() != 0; i++) {
            uint256 capSzi = uint256(vault.netAssets()) * vault.maxOrderNotionalBps() / 10_000 * 9 / 10 / PX0;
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
            fees += _roundFeesOf(vm.getRecordedLogs(), id);
            _nextBlocks(_creditBlocks() + 2);
        }
        assertTrue(_paid(vault, id), "paid");
        assertLt(vault.lastRoundBlock(), requestBlock, "no round in her block or later");
        assertEq(fees, 0, "no round fee for her");
    }

    struct Run {
        uint256 id;
        uint256 shares;
        uint256 supply0;
        uint256 nav0;
        uint256 aliceDue;
        uint256 realised;
        uint256 roundFees;
        uint256 expectedFees;
        uint256 platformFees;
        uint256 rounds;
        uint64 px;
    }

    /// A1 (R16-1's path): the margin in use, fills at the band's edge, the price falling 0.5% in the first rounds.
    /// Alice pays her share of the path (through the price her waiting shares are paid at), the platform's close fee
    /// and the round fee, which is the taker fee on each paid part's slice for the stayers' part of the supply, a
    /// small fraction of the rounds' realised cost: no double charge.
    function test_A1_leaverPaysHerShareAndTheRoundFee_noDoubleCharge() public {
        _open(vault, HYPE_PERP, PX0, 26e8, 1400e8, true);
        _nextBlocks(_creditBlocks() + 1);
        Run memory r;
        r.shares = vault.balanceOf(alice);
        r.supply0 = vault.totalSupply();
        r.nav0 = uint256(vault.netAssets());
        vm.prank(alice);
        r.id = vault.withdraw(r.shares, 0, new uint32[](0));
        r.px = PX0;
        for (; r.rounds < 25 && !_paid(vault, r.id); r.rounds++) {
            uint256 before = _szi();
            uint256 navBefore = uint256(vault.netAssets());
            uint256 supply = vault.totalSupply();
            uint256 unpaid = r.shares - vault.withdrawal(r.id).paidShares;
            CoreSimulatorLib.setMarkPx(HYPE_PERP, r.px * 9800 / 10_000);
            _nextBlocks(1);
            if (r.rounds < 4) r.px = uint64(uint256(r.px) * 9950 / 10_000);
            _setPx(r.px);
            r.realised += (before - _szi()) * r.px * 2 / 100;
            uint256 nav = uint256(vault.netAssets());
            r.aliceDue += (navBefore > nav ? navBefore - nav : 0) * unpaid / supply;
            _nextBlocks(_creditBlocks() + 1);
            // What this call's payment should keep: the taker fee on the paid part's slice of the position, for the
            // stayers' part of the supply (every round so far went out after her request).
            uint256 stayers = vault.totalSupply() - vault.lockedShares();
            // (The request's own round counts: every payment of the run pays the round fee.)
            vm.recordLogs();
            vm.prank(keeper);
            vault.processWithdrawal(r.id, new uint32[](0));
            Vm.Log[] memory logs = vm.getRecordedLogs();
            r.roundFees += _roundFees(logs);
            r.expectedFees += _expectedFee(logs, before, stayers, vault.totalSupply() + _paidIn(logs));
            r.platformFees += _platformFees(logs);
        }
        assertTrue(_paid(vault, r.id), "paid over the rounds");
        uint256 alicePaid = vault.withdrawal(r.id).paidAssets;
        uint256 worth = r.shares * r.nav0 / r.supply0;
        emit log_named_uint("rounds", r.rounds);
        emit log_named_uint("realised band-edge cost of her rounds", r.realised);
        emit log_named_uint("Alice: her share of the path", r.aliceDue);
        emit log_named_uint("Alice: platform close fees", r.platformFees);
        emit log_named_uint("Alice: round fees kept by the vault", r.roundFees);
        emit log_named_uint("Alice: round fees expected", r.expectedFees);
        emit log_named_uint("Alice: whole cost of leaving", worth - alicePaid);
        assertApproxEqAbs(r.roundFees, r.expectedFees, r.expectedFees / 10 + 12, "the round fee as defined");
        assertApproxEqAbs(
            alicePaid, worth - r.aliceDue - r.platformFees - r.roundFees, r.realised / 20, "her share + the two fees"
        );
        assertLt(r.roundFees, r.realised / 20, "the round fee is a small fraction of the realised cost");
        assertLt(worth - alicePaid, r.realised + r.aliceDue, "no double charge");
    }

    function _paidIn(Vm.Log[] memory logs) internal view returns (uint256 shares) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != address(vault) || logs[i].topics[0] != IOpenVault.WithdrawalPaid.selector) continue;
            (uint256 s,,,,) = abi.decode(logs[i].data, (uint256, uint256, uint256, uint256, bool));
            shares += s;
        }
    }

    function _platformFees(Vm.Log[] memory logs) internal view returns (uint256 fees) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != address(vault) || logs[i].topics[0] != IOpenVault.WithdrawalPaid.selector) continue;
            (,, uint256 fee,,) = abi.decode(logs[i].data, (uint256, uint256, uint256, uint256, bool));
            fees += fee;
        }
    }

    /// @dev The round fee the formula gives for the call's payments: the position at the call (`sziBefore` closed
    ///      by the round that landed), the taker fee on the paid shares' slice, for the stayers' part of `supply`.
    function _expectedFee(Vm.Log[] memory logs, uint256, uint256 stayers, uint256 supply)
        internal
        view
        returns (uint256 fee)
    {
        uint256 notional = _szi() * uint256(PrecompileLib.markPx(HYPE_PERP));
        uint256 paid = _paidIn(logs);
        if (paid == 0) return 0;
        uint256 slice = notional * factory.tunables().takerFeeBps / BPS * paid / supply;
        fee = slice * stayers / supply;
    }

    /// The fee never exceeds the payout, never the taker fee on the paid part's whole slice, and against the payout
    /// it is at most the taker fee times the leverage times the stayers' part: 25 bps at 5x with the 5 bps default
    /// and 90% staying, 9% at 50x with the 20 bps cap (the taker fee on a position fifty times the payout).
    function testFuzz_roundFeeBounded(
        uint256 notional,
        uint16 takerBps,
        uint256 shares,
        uint256 supply,
        uint256 locked,
        uint256 payout
    ) public pure {
        supply = bound(supply, 1e15, 1e27);
        shares = bound(shares, 0, supply);
        locked = bound(locked, 0, supply);
        notional = bound(notional, 0, 1e15);
        takerBps = uint16(bound(takerBps, 0, 20));
        payout = bound(payout, 0, 1e15);
        uint256 fee = VaultMath.roundFee(notional, takerBps, shares, supply, locked, payout);
        assertLe(fee, payout, "never above the payout");
        assertLe(fee, notional * takerBps / BPS * shares / supply + 1, "never above the taker fee on the slice");
    }

    function test_roundFee_againstThePayoutAtTheLeverage() public pure {
        // A vault worth 10,000 with 50,000 of positions (5x), a leaver of a tenth paid 1,000, nobody else queued.
        uint256 fee = VaultMath.roundFee(50_000e6, 5, 1e18, 10e18, 1e18, 1000e6);
        assertEq(fee, 50_000e6 * 5 / 10_000 / 10 * 9 / 10, "5 bps of the 5,000 slice, for the 90% staying");
        assertLe(fee * BPS / 1000e6, 25, "at most 25 bps of the payout at 5x");
        // 50x with the 20 bps cap: the taker fee on fifty times the payout, 10% at most (9% with 90% staying).
        fee = VaultMath.roundFee(500_000e6, 20, 1e18, 10e18, 1e18, 1000e6);
        assertEq(fee * BPS / 1000e6, 900, "9% of the payout at 50x, the cap and 90% staying");
        assertLe(fee * BPS / 1000e6, 20 * 50, "never above the taker fee times the leverage");
    }
}
