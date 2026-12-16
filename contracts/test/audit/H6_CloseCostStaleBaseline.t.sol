// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";

import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice PoC for H-6: the closing-cost measurement of a strict vault mixes a stale `rawUsd` with a fresh
///         `perpOut`, so a perp -> spot transfer sent earlier in the block is charged to the withdrawer as cost.
///
///         Where (commit 066aded):
///         - contracts/src/OpenVaultQueue.sol:340 `hold.rawBase = rawUsd + perpOut`, taken when the closes are sent.
///         - contracts/src/OpenVaultQueue.sol:230-231 `_settleCost`:
///           cost = min(held, expected - (rawUsd(now) + perpOut(now) - rawBase)).
///         - `rawUsd` is a precompile read, i.e. the perp balance at the start of the block. `perpOut` is storage and
///           grows the moment a perp -> spot transfer is sent: contracts/src/OpenVaultOps.sol:164 (`moveUsdc`) and
///           contracts/src/OpenVaultBase.sol:399 (`_bridgeUsdcToEvm`, used by `withdrawFromCore`,
///           contracts/src/OpenVaultOps.sol:45-55, and by the queue's `_requestFunds`,
///           contracts/src/OpenVaultQueue.sol:377-390).
///         - A transfer x sent earlier in the block of the closes is in `perpOut` but not yet in `rawUsd`, so it is in
///           `rawBase` twice. When it lands, `rawUsd` falls by x with nothing to offset it, and x reads as closing
///           cost, up to the whole amount held back.
///
///         Setup in every test: a strict vault on the site's form defaults (1% close slippage, no fees), leader seed
///         1,000 + Bob 9,000 + Alice 10,000; the leader is long 2,400 HYPE (60,000 USD) at 20x. Alice withdraws
///         everything, which closes half of the position (30,000 USD notional). The vault holds back
///         closeSlippageBps + 5 bps of that notional (315.00 USDC). Every close fills at the mark, so the real cost
///         is only the simulator's taker fee (about 4.50). A keeper settles one block later.
contract H6CloseCostStaleBaselineTest is VaultTestBase {
    /// @dev 25 USD in CoreWriter format (1e8 x human price).
    uint64 internal constant PX = 25e8;

    address internal carol = makeAddr("carol");

    OpenVault internal vault;

    uint256 internal aliceValueBefore;
    uint256 internal aliceUsdcBefore;
    uint256 internal stayersBefore;
    /// @dev What other withdrawals are owed just before Alice's, so that her hold can be read from `totalOwed`.
    uint256 internal unpaidBefore;

    function setUp() public override {
        super.setUp();
        VaultParams memory p = _params(TradingMode.Strict);
        p.performanceFeeBps = 0;
        p.entryFeeBps = 0;
        p.closeFeeBps = 0;
        p.closeSlippageBps = 100;
        p.minLeaderShareBps = 0;
        p.maxDrawdownBps = 10_000;
        p.priceBandBps = 100;
        p.maxOrderNotionalBps = 5000;
        p.lockupSeconds = 0;
        p.liquidityBufferBps = 0;
        vault = _createVault(p);
        _fund(carol, 100_000e6);
        _approveVault(vault, carol);
        _deposit(vault, bob, 9000e6);
        _deposit(vault, alice, 10_000e6);
    }

    function _hype() internal pure returns (uint32[] memory m) {
        m = new uint32[](1);
        m[0] = HYPE_PERP;
    }

    function _none() internal pure returns (uint32[] memory m) {
        m = new uint32[](0);
    }

    function _value(address who) internal view returns (uint256) {
        return vault.balanceOf(who) * vault.sharePrice() / 1e30;
    }

    /// @dev The leader buys 8 x 300 HYPE at 25 at 20x, waits out CORE_CREDIT_BLOCKS so that the measurement is
    ///      allowed, and the clock is moved ten minutes into the next hour (no hour boundary inside a test).
    function _open() internal {
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 20);
        for (uint256 i = 0; i < 8; i++) {
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, true, PX, 300e8, false, 3, 0);
            _nextBlocks(1);
        }
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        vm.warp((vm.getBlockTimestamp() / 1 hours + 1) * 1 hours + 600);
        aliceValueBefore = _value(alice);
        aliceUsdcBefore = usdc.balanceOf(alice);
        stayersBefore = _value(bob) + _value(leader) + _value(carol);
    }

    /// @dev Cost and refund of the CloseCostSettled event for `id` among the recorded logs.
    function _settledEvent(uint256 id) internal view returns (uint256 cost, uint256 refund) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        cost = type(uint256).max;
        for (uint256 i = 0; i < logs.length; i++) {
            if (
                logs[i].topics.length > 1 && logs[i].topics[0] == IOpenVault.CloseCostSettled.selector
                    && uint256(logs[i].topics[1]) == id
            ) {
                (cost, refund,) = abi.decode(logs[i].data, (uint256, uint256, uint256));
            }
        }
        require(cost != type(uint256).max, "not settled");
    }

    /// @dev Alice withdraws everything (her closes fill at the mark); a keeper settles one block later.
    function _aliceLeaves() internal returns (uint256 held, uint256 cost, uint256 refund) {
        uint256 shares = vault.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, _hype());
        held = vault.totalOwed() - unpaidBefore - vault.withdrawal(id).assets;
        _nextBlocks(1);
        vm.recordLogs();
        vm.prank(keeper);
        vault.processWithdrawal(id, _hype());
        (cost, refund) = _settledEvent(id);
        emit log_named_decimal_uint("held back from Alice           ", held, 6);
        emit log_named_decimal_uint("closing cost charged to Alice  ", cost, 6);
    }

    /// @dev Pays every record (anyone can), then returns how much less than her shares' worth Alice received.
    function _aliceLost() internal returns (uint256 lost) {
        for (uint256 i = 0; i < 8; i++) {
            if (vault.payHead() >= vault.nextWithdrawalId() && vault.totalOwed() == 0) break;
            vm.prank(keeper);
            try vault.processWithdrawal(vault.nextWithdrawalId() - 1, _none()) {} catch {}
            _nextBlocks(2);
        }
        assertEq(vault.totalOwed(), 0, "everything paid");
        lost = aliceValueBefore - (usdc.balanceOf(alice) - aliceUsdcBefore);
        emit log_named_decimal_uint("Alice got less than her worth by", lost, 6);
    }

    /// Control: nothing else in the block. Held 315.02, charged 4.50 (the taker fee), 310.52 refunded.
    function test_control_closesAtTheMark_holdIsRefunded() public {
        _open();
        (uint256 held, uint256 cost, uint256 refund) = _aliceLeaves();
        assertApproxEqAbs(held, 315e6, 1e6);
        assertLt(cost, 6e6, "the taker fee on 30,000 USD");
        assertEq(refund, held - cost);
        assertLt(_aliceLost(), 6e6);
    }

    /// The strict leader (or the trading key) sends `moveUsdc(400, false)` earlier in the block of Alice's
    /// withdrawal. The move stays inside the vault's own HyperCore account and does not change the NAV.
    /// Expected: Alice is charged the whole 315.02 held back (her closes filled at the mark) and loses 315.02; the
    /// holders who stay, the leader among them, gain 310.52 (her loss less the real 4.50 fee).
    function test_leaderMoveUsdcFirstInBlock_withdrawerChargedWholeHold() public {
        _open();
        vm.prank(leader);
        vault.moveUsdc(400e6, false);
        (uint256 held, uint256 cost, uint256 refund) = _aliceLeaves();
        assertEq(cost, held, "the whole worst case, for closes that filled at the mark");
        assertEq(refund, 0);
        uint256 lost = _aliceLost();
        assertApproxEqAbs(lost, 315e6, 1e6, "3.15% of her withdrawal");

        uint256 stayersNow = _value(bob) + _value(leader);
        emit log_named_decimal_uint("holders who stay gained         ", stayersNow - stayersBefore, 6);
        assertGt(stayersNow - stayersBefore, 305e6, "it went to the holders who stay");
    }

    /// No leader action: another holder's small withdrawal (5% of Bob's shares, 450 USDC; it closes nothing) earlier
    /// in the same block asks HyperCore for its USDC through `_requestFunds`, which raises `perpOut` the same way.
    /// Expected: Alice is charged the whole 322.27 held back and loses 322.27.
    function test_otherHoldersSmallWithdrawalFirstInBlock_withdrawerChargedWholeHold() public {
        _open();
        uint256 bobShares = vault.balanceOf(bob);
        vm.prank(bob);
        uint256 bobId = vault.withdraw(bobShares / 20, 0, _hype());
        assertEq(vault.withdrawal(bobId).round, 0, "Bob's withdrawal closes nothing");
        unpaidBefore = vault.totalOwed();
        assertApproxEqAbs(unpaidBefore, 450e6, 1e6);

        (uint256 held, uint256 cost,) = _aliceLeaves();
        assertGt(held, 315e6, "1.05% of the notional she closes");
        assertEq(cost, held, "the whole worst case, for closes that filled at the mark");
        assertApproxEqAbs(_aliceLost(), held, 1e6, "over 3% of her withdrawal");
    }

    /// No holder action either: anyone's `processWithdrawal` for an older withdrawal still waiting for its USDC,
    /// earlier in Alice's block, sends a funds request and has the same effect.
    /// Carol also holds 5,000. One block earlier Bob (5%) and Carol (8%) withdraw; only Bob's USDC is asked for then
    /// (one funds request per block). In Alice's block a keeper processes Carol's withdrawal, which asks for her 400.
    /// Expected: Alice is charged the whole 260.88 held back and loses 260.88.
    function test_keeperProcessesOlderWithdrawalFirstInBlock_withdrawerChargedWholeHold() public {
        _deposit(vault, carol, 5000e6);
        _open();
        uint256 bobShares = vault.balanceOf(bob);
        vm.prank(bob);
        vault.withdraw(bobShares / 20, 0, _hype());
        uint256 carolShares = vault.balanceOf(carol);
        vm.prank(carol);
        uint256 carolId = vault.withdraw(carolShares * 8 / 100, 0, _hype());
        _nextBlocks(1);

        vm.prank(keeper);
        vault.processWithdrawal(carolId, _none());
        assertFalse(vault.withdrawal(carolId).paid);
        unpaidBefore = vault.totalOwed();

        (uint256 held, uint256 cost,) = _aliceLeaves();
        assertGt(held, 255e6, "1.05% of the notional she closes (Carol's 5,000 makes her share smaller)");
        assertEq(cost, held, "the whole worst case, for closes that filled at the mark");
        assertApproxEqAbs(_aliceLost(), held, 1e6);
    }
}
