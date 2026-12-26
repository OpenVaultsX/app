// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";

import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Regression for audit H-6 (issue #1): the closing-cost measurement of a strict vault mixed a stale
///         `rawUsd` with a fresh `perpOut`, so a perp -> spot transfer sent earlier in the block was charged to the
///         withdrawer as cost. Now the baseline and the settlement both take `perpOut` as of their block's start, as
///         the precompiles show the account; a send in an earlier block that may still be landing makes the window
///         unmeasurable, and an unmeasurable window keeps the worst case (H-7).
///
///         Where it was (commit 066aded):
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
///         1,000 + Bob 9,000 + Alice 10,000; the leader is long 2,100 HYPE (52,500 USD, under the 3x exposure cap
///         added for H-12; the PoC used 60,000). Alice withdraws everything, which closes half of the position
///         (26,250 USD notional). The vault holds back closeSlippageBps + 5 bps of that notional (275.6 USDC). Every
///         close fills at the mark, so the real cost is only the simulator's taker fee (about 4). A keeper settles one
///         block later.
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

    /// @dev The leader buys 7 x 300 HYPE at 25 at 20x, waits out CORE_CREDIT_BLOCKS so that the measurement is
    ///      allowed, and the clock is moved ten minutes into the next hour (no hour boundary inside a test).
    function _open() internal {
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 20);
        for (uint256 i = 0; i < 7; i++) {
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, true, PX, 300e8, false, 3, 0);
            _nextBlocks(1);
        }
        _nextBlocks(_creditBlocks() + 1);
        vm.warp((vm.getBlockTimestamp() / 1 hours + 1) * 1 hours + 600);
        aliceValueBefore = _value(alice);
        aliceUsdcBefore = usdc.balanceOf(alice);
        stayersBefore = _value(bob) + _value(leader) + _value(carol);
    }

    /// @dev Cost and refund of the CloseCostSettled event for `id` among the recorded logs.
    function _settledEvent(uint256 id) internal returns (uint256 cost, uint256 refund) {
        bool found;
        (found, cost, refund) = _findSettled(id);
        require(found, "not settled");
    }

    /// @dev Every CloseCostSettled seen so far: settled flag and cost per withdrawal id.
    mapping(uint256 id => bool) internal seen;
    mapping(uint256 id => uint256) internal seenCost;

    function _findSettled(uint256 id) internal returns (bool found, uint256 cost, uint256 refund) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics.length > 1 && logs[i].topics[0] == IOpenVault.CloseCostSettled.selector) {
                uint256 settled = uint256(logs[i].topics[1]);
                (uint256 c, uint256 r,) = abi.decode(logs[i].data, (uint256, uint256, uint256));
                (seen[settled], seenCost[settled]) = (true, c);
                if (settled == id) (found, cost, refund) = (true, c, r);
            }
        }
    }

    /// @dev Drives withdrawal `id` the way the site does (`processWithdrawal` a block apart) until its hold is
    ///      settled: a round that waited for another withdrawal's measurement goes out first, then is measured.
    ///      (Since review 2 a measured round also waits for a quiet account, up to `coreCreditBlocks` after a funds
    ///      request or the leader's activity, so the loop runs longer.)
    function _driveUntilSettled(uint256 id) internal returns (uint256 cost, uint256 refund) {
        bool found;
        for (uint256 i = 0; i < 4 * _creditBlocks() && !found; i++) {
            _nextBlocks(1);
            vm.recordLogs();
            vm.prank(keeper);
            vault.processWithdrawal(id, _hype());
            (found, cost, refund) = _findSettled(id);
        }
        require(found, "not settled");
    }

    /// @dev Alice withdraws everything (her closes fill at the mark); a keeper settles it a block or two later.
    function _aliceLeaves() internal returns (uint256 held, uint256 cost, uint256 refund) {
        uint256 shares = vault.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, _hype());
        held = vault.totalOwed() - unpaidBefore - vault.withdrawal(id).assets;
        (cost, refund) = _driveUntilSettled(id);
        emit log_named_decimal_uint("held back from Alice           ", held, 6);
        emit log_named_decimal_uint("closing cost charged to Alice  ", cost, 6);
    }

    /// @dev Pays every record (anyone can), then returns how much less than her shares' worth Alice received.
    function _aliceLost() internal returns (uint256 lost) {
        for (uint256 i = 0; i < 4 * _creditBlocks(); i++) {
            if (vault.payHead() >= vault.nextWithdrawalId() && vault.totalOwed() == 0) break;
            // Every record, as the site does for each withdrawal it shows: a round still waiting goes out too.
            for (uint256 id = 0; id < vault.nextWithdrawalId(); id++) {
                vm.prank(keeper);
                try vault.processWithdrawal(id, _none()) {} catch {}
            }
            _nextBlocks(2);
        }
        assertEq(vault.totalOwed(), 0, "everything paid");
        // She may get more than her worth: since 2026-12-25 earlier withdrawals close too, and one whose window could
        // not be measured leaves its whole worst case with the holders who stay, Alice among them.
        uint256 received = usdc.balanceOf(alice) - aliceUsdcBefore;
        lost = aliceValueBefore > received ? aliceValueBefore - received : 0;
        emit log_named_decimal_uint("Alice got less than her worth by", lost, 6);
    }

    /// Control: nothing else in the block. Held 275.6, charged about 4 (the taker fee), the rest refunded.
    function test_control_closesAtTheMark_holdIsRefunded() public {
        _open();
        (uint256 held, uint256 cost, uint256 refund) = _aliceLeaves();
        assertApproxEqAbs(held, 275.6e6, 1e6);
        assertLt(cost, 6e6, "the taker fee on 26,250 USD");
        assertEq(refund, held - cost);
        assertLt(_aliceLost(), 6e6);
    }

    /// The strict leader (or the trading key) sends `moveUsdc(400, false)` earlier in the block of Alice's
    /// withdrawal. The move stays inside the vault's own HyperCore account and does not change the NAV.
    /// Fixed: the baseline takes `perpOut` as of the block's start, so the move is not counted twice; Alice is
    /// charged the taker fee only and the holders who stay gain nothing from her.
    function test_fixed_leaderMoveUsdcFirstInBlock_onlyTheRealCostCharged() public {
        _open();
        vm.prank(leader);
        vault.moveUsdc(400e6, false);
        (uint256 held, uint256 cost, uint256 refund) = _aliceLeaves();
        assertLt(cost, 6e6, "the taker fee, as in the control");
        assertEq(refund, held - cost);
        assertLt(_aliceLost(), 6e6);

        uint256 stayersNow = _value(bob) + _value(leader);
        assertLe(stayersNow, stayersBefore + 6e6, "nothing of hers went to the holders who stay");
    }

    /// No leader action: another holder's small withdrawal (5% of Bob's shares, 450 USDC) earlier in the same block.
    /// Was: it closed nothing and only raised `perpOut` through `_requestFunds`; fixed then so that Alice was charged
    /// the taker fee only. 2026-12-25 (no unclosed allowance): Bob's withdrawal closes its own share, so Alice's window
    /// was not measured and she kept the worst case (OD-2, review M-1: Bob gains his share of it). Fixed (review M-1):
    /// one measurement at a time. Alice's closes wait (they would land in Bob's window); the next call settles Bob's
    /// (his closes landed) and sends hers, which are measured on their own. Both pay only the taker fee.
    function test_fixed_otherHoldersWithdrawalFirstInBlock_bothMeasured() public {
        _open();
        uint256 bobShares = vault.balanceOf(bob);
        vm.prank(bob);
        uint256 bobId = vault.withdraw(bobShares / 20, 0, _hype());
        assertEq(vault.withdrawal(bobId).round, 1, "Bob's withdrawal closes its own share");

        uint256 shares = vault.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, _hype());
        (, bool sent) = vault.closedInRound(id, HYPE_PERP);
        assertFalse(sent, "her round waits for Bob's measurement");

        (uint256 cost, uint256 refund) = _driveUntilSettled(id);
        assertLt(cost, 6e6, "measured: the taker fee only");
        assertGt(refund, 260e6, "the rest of her worst case comes back");
        assertTrue(seen[bobId], "Bob's settled before her closes went out");
        assertLt(seenCost[bobId], 1e6, "Bob's measured too");
        assertEq(vault.totalHeld(), 0);
    }

    /// No holder action either: anyone's `processWithdrawal` for an older withdrawal still waiting for its USDC,
    /// earlier in Alice's block, sends a funds request. Bob and Carol withdrew more than CORE_CREDIT_BLOCKS earlier,
    /// so every earlier send has landed. Fixed: Alice is charged the taker fee only.
    function test_fixed_keeperProcessesOlderWithdrawalFirstInBlock_onlyTheRealCostCharged() public {
        _deposit(vault, carol, 5000e6);
        _open();
        uint32[] memory none = _none();
        (uint256 bobId, uint256 carolId) = _bobAndCarolWithdraw();
        _nextBlocks(_creditBlocks() + 1);
        // Bob's USDC landed; Carol's was not asked for yet (one request per block) and still waits.
        vm.prank(keeper);
        vault.processWithdrawal(bobId, none);
        _nextBlocks(_creditBlocks() + 1);

        vm.prank(keeper);
        vault.processWithdrawal(carolId, none);
        unpaidBefore = vault.totalOwed();

        (uint256 held, uint256 cost,) = _aliceLeaves();
        // (Was > 225: since 2026-12-25 Bob's and Carol's withdrawals close their own shares, so the position Alice
        // takes her share of is about 3.4% smaller; since the review fixes Carol's closes, which waited for Bob's
        // measurement, have landed too.)
        assertGt(held, 210e6, "1.05% of the notional she closes (Carol's 5,000 makes her share smaller)");
        assertLt(cost, 6e6, "the taker fee, as in the control");
        assertLt(_aliceLost(), 6e6);
    }

    /// The same, with Bob's funds request sent the block before Alice's (the PoC's timing). Was: that transfer may
    /// still be landing when her closes are sent, so her window was not measured and she kept the worst case.
    /// Fixed (review M-1): Bob's closes are measured; Carol's wait for his settlement and go out with the keeper's
    /// call (measured from then); Alice's wait for Carol's; each is settled before the next goes out, and once Bob's
    /// closes are seen landed, so is the funds request of his block. Alice pays the taker fee only.
    function test_fixed_sendInTheBlockBefore_measuredAfterTheEarlierOneSettles() public {
        _deposit(vault, carol, 5000e6);
        _open();
        (, uint256 carolId) = _bobAndCarolWithdraw();
        _nextBlocks(1);

        vm.prank(keeper);
        vault.processWithdrawal(carolId, _none());
        assertFalse(vault.withdrawal(carolId).paid);
        unpaidBefore = vault.totalOwed();
        (uint256 held, uint256 cost, uint256 refund) = _aliceLeaves();
        assertGt(held, 215e6);
        assertLt(cost, 6e6, "measured: the taker fee only");
        assertEq(refund, held - cost);
        assertLt(_aliceLost(), 6e6);
    }

    /// @dev Bob withdraws 5% and Carol 8% of their shares; each closes its own share (since 2026-12-25).
    function _bobAndCarolWithdraw() internal returns (uint256 bobId, uint256 carolId) {
        uint256 bobShares = vault.balanceOf(bob);
        vm.prank(bob);
        bobId = vault.withdraw(bobShares / 20, 0, _hype());
        uint256 carolShares = vault.balanceOf(carol);
        vm.prank(carol);
        carolId = vault.withdraw(carolShares * 8 / 100, 0, _hype());
    }
}
