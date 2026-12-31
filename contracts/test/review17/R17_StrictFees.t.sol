// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {OpenVaultQueue} from "../../src/OpenVaultQueue.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {BPS} from "../../src/types/Constants.sol";
import {PlatformTunables, TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 17 (c8fc303), strict vaults: the closing charge gone, the platform close fee and the round fee at
///         the payment, withdrawFromCore/moveUsdc in the queue module.
contract R17_StrictFeesTest is VaultTestBase {
    OpenVault internal vault;
    address internal mallory = makeAddr("mallory");
    uint64 internal constant PX0 = HYPE_ORACLE_RAW; // 25.0000

    function setUp() public override {
        super.setUp();
        // The production band: 30 bps.
        PlatformTunables memory t = factory.tunables();
        t.closeBps = 30;
        vm.prank(owner);
        factory.setTunables(t);
        VaultParams memory p = _params(TradingMode.Strict);
        p.performanceFeeBps = 0;
        vault = _createVault(p);
        _fund(mallory, 100_000e6);
        _approveVault(vault, mallory);
        _deposit(vault, alice, 12_000e6);
        _deposit(vault, mallory, 3000e6);
        _setPx(PX0);
        _useAllMargin(vault);
    }

    function _setPx(uint64 raw) internal {
        _mockOraclePx(HYPE_PERP, raw);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, raw);
    }

    function _szi() internal view returns (uint256) {
        return uint256(uint64(PrecompileLib.position(address(vault), HYPE_PERP).szi));
    }

    function _value(address who) internal view returns (uint256) {
        return vault.balanceOf(who) * uint256(vault.netAssets()) / vault.totalSupply();
    }

    function _fees(Vm.Log[] memory logs, uint256 id) internal view returns (uint256 closeFee, uint256 roundFee) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != address(vault) || logs[i].topics[0] != IOpenVault.WithdrawalPaid.selector) continue;
            if (uint256(logs[i].topics[1]) != id) continue;
            (,, uint256 c, uint256 r,) = abi.decode(logs[i].data, (uint256, uint256, uint256, uint256, bool));
            closeFee += c;
            roundFee += r;
        }
    }

    struct Exit {
        uint256 id;
        uint256 worth0;
        uint256 aliceValue0;
        uint256 closed;
        uint256 closeFees;
        uint256 roundFees;
        uint256 paid;
    }

    /// @dev Mallory exits whole; the round's IOCs fill `fillBps` below the mark (0: at the mark), the mark comes
    ///      back at once.
    function _exit(uint256 fillBps) internal returns (Exit memory e) {
        e.worth0 = _value(mallory);
        e.aliceValue0 = _value(alice);
        uint256 szi0 = _szi();
        uint256 all = vault.balanceOf(mallory);
        vm.recordLogs();
        vm.prank(mallory);
        e.id = vault.withdraw(all, 0, new uint32[](0));
        (uint256 c, uint256 r) = _fees(vm.getRecordedLogs(), e.id);
        (e.closeFees, e.roundFees) = (c, r);
        assertEq(vault.lastRoundBlock(), block.number, "her own call sends the round");
        CoreSimulatorLib.setMarkPx(HYPE_PERP, uint64(uint256(PX0) * (BPS - fillBps) / BPS));
        _nextBlocks(1);
        _setPx(PX0);
        e.closed = (szi0 - _szi()) * PX0;
        _nextBlocks(_creditBlocks() + 1);
        for (uint256 i = 0; i < 8 && !_paid(vault, e.id); i++) {
            vm.recordLogs();
            vm.prank(keeper);
            vault.processWithdrawal(e.id, new uint32[](0));
            (c, r) = _fees(vm.getRecordedLogs(), e.id);
            e.closeFees += c;
            e.roundFees += r;
            _nextBlocks(2);
        }
        assertTrue(_paid(vault, e.id), "paid");
        e.paid = vault.withdrawal(e.id).paidAssets;
    }

    /// R17-1. Without the closing charge the leaver bears only her pro-rata part of her own round's band cost. A
    /// leaver who is also the resting counterparty at the band's edge (30 bps) takes the whole band on the closed
    /// notional and gives back only her share of it: she leaves with more than her shares were worth, the stayers
    /// pay. Printed: the closed notional, her counterparty gain, her cost of leaving, her net, Alice's loss.
    function test_R17_1_bandCounterparty_leaverProfits_stayersPay() public {
        Exit memory e = _exit(30);
        uint256 cost = e.worth0 > e.paid ? e.worth0 - e.paid : 0;
        uint256 gain = e.closed * 30 / BPS; // bought at mark - 30 bps, marked back at the mark
        uint256 aliceLoss = e.aliceValue0 - _value(alice);
        emit log_named_uint("closed notional (USDC)", e.closed);
        emit log_named_uint("Mallory worth before", e.worth0);
        emit log_named_uint("Mallory paid", e.paid);
        emit log_named_uint("Mallory cost of leaving (worth - paid)", cost);
        emit log_named_uint("  of which platform close fee", e.closeFees);
        emit log_named_uint("  of which round fee kept by the vault", e.roundFees);
        emit log_named_uint("Mallory counterparty gain at the band edge", gain);
        emit log_named_uint("Mallory net profit", gain - cost);
        emit log_named_uint("Alice loss (stayer, 80%)", aliceLoss);
        emit log_named_uint("Alice loss in bps of her value", aliceLoss * BPS / e.aliceValue0);
        assertGt(gain, cost, "the leaver nets a profit against the stayers");
        assertGt(aliceLoss, e.roundFees, "the round fee does not cover the stayers' band loss");
    }

    /// Baseline: the same exit filled at the mark. Her cost is the platform fee plus the round fee only.
    function test_R17_1_baseline_fillAtMark() public {
        Exit memory e = _exit(0);
        emit log_named_uint("Mallory cost of leaving at the mark", e.worth0 - e.paid);
        emit log_named_uint("  platform close fee", e.closeFees);
        emit log_named_uint("  round fee", e.roundFees);
        emit log_named_uint("Alice value change", _value(alice) - e.aliceValue0);
    }

    /// R17-2. Block granularity: Bob's small request in the same block as (after) Mallory's round pays the round fee
    /// when a deposit brings the cash, though no round went out for his shares; one block later it pays none.
    function test_R17_2_sameBlockRound_victimPaysRoundFee() public {
        uint256 feeSame = _bobFee(0);
        uint256 feeLater = _bobFee(1);
        emit log_named_uint("Bob round fee, request in the round's block", feeSame);
        emit log_named_uint("Bob round fee, request a block later", feeLater);
        assertGt(feeSame, 0, "charged without a round for him");
        assertEq(feeLater, 0, "none a block later");
    }

    function _bobFee(uint256 delay) internal returns (uint256 fee) {
        uint256 snap = vm.snapshotState();
        _deposit(vault, bob, 2000e6);
        _nextBlocks(_creditBlocks() + 1);
        _useAllMargin(vault);
        uint256 quarter = vault.balanceOf(mallory) / 4;
        vm.prank(mallory);
        vault.withdraw(quarter, 0, new uint32[](0));
        assertEq(vault.lastRoundBlock(), block.number, "Mallory's round");
        if (delay != 0) _nextBlocks(delay);
        uint256 tenth = vault.balanceOf(bob) / 10;
        vm.prank(bob);
        uint256 idB = vault.withdraw(tenth, 0, new uint32[](0));
        _nextBlocks(1);
        address carol = makeAddr("carol");
        _fund(carol, 20_000e6);
        _approveVault(vault, carol);
        vm.recordLogs();
        vm.prank(carol);
        vault.deposit(10_000e6, type(uint256).max);
        (, fee) = _fees(vm.getRecordedLogs(), idB);
        assertTrue(_paid(vault, idB), "paid by the deposit");
        vm.revertToState(snap);
    }

    /// R17-3 (info). The moved functions: a stranger cannot call them through the vault nor on the module itself.
    function test_R17_3_movedFunctions_accessControl() public {
        address queue = vault.QUEUE();
        vm.startPrank(mallory);
        vm.expectRevert();
        vault.withdrawFromCore(1e6);
        vm.expectRevert();
        vault.moveUsdc(1e6, true);
        vm.expectRevert();
        OpenVaultQueue(queue).withdrawFromCore(1e6);
        vm.expectRevert();
        OpenVaultQueue(queue).moveUsdc(1e6, true);
        vm.stopPrank();
        // The leader can, through the vault.
        vm.prank(leader);
        vault.moveUsdc(1e6, false);
    }
}
