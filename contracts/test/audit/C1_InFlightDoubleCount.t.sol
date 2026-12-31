// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Regression tests for audit finding C-1: a deposit that had already landed on HyperCore was counted "in
///         flight" again once the vault itself moved USDC from HyperCore to HyperEVM, so the NAV counted it twice.
///
///         The PoCs (commit 5412774, against 066aded) are kept step by step; each now checks the safe outcome:
///         - `_settleInFlight` forgets `pendingToCore` as soon as HyperCore shows the credit or the window ends, and
///           runs before every NAV read that prices shares (`_sync`) and before USDC leaves HyperCore;
///         - no USDC leaves HyperCore while a deposit is unobserved in flight (`_requestFunds` returns 0,
///           `withdrawFromCore` reverts `NotReady`);
///         - `_deployIdle` sends nothing for CORE_CREDIT_BLOCKS after a HyperCore -> HyperEVM send, so the USDC stays
///           on HyperEVM where the NAV counts it once;
///         - shares wait `depositBlock + CORE_CREDIT_BLOCKS` before they can be withdrawn;
///         - a drawdown is forgotten only after two readings above the limit CORE_CREDIT_BLOCKS apart.
///
///         HyperCore behaviour used (the simulator follows all of it): a deposit credit lands after its HyperEVM
///         block, a HyperCore -> HyperEVM transfer arrives in the next HyperEVM block, and precompiles show the state
///         at the start of the block.
contract C1InFlightDoubleCountTest is VaultTestBase {
    address internal mallory = makeAddr("mallory");
    address internal carol = makeAddr("carol");

    /// @dev The site's create-form defaults (test/FormDefaults.t.sol): no lock-up, no buffer, no minimum leader
    ///      share, drawdown stop off.
    function _formParams(TradingMode mode) internal pure returns (VaultParams memory params) {
        params = _params(mode);
        params.performanceFeeBps = 2000;
        params.entryFeeBps = 0;
        params.closeFeeBps = 0;
        params.minLeaderShareBps = 0;
        params.maxDrawdownBps = 10_000;
        params.priceBandBps = 100;
        params.maxOrderNotionalBps = 5000;
        params.lockupSeconds = 0;
        params.liquidityBufferBps = 0;
        if (mode == TradingMode.Agent) params.markets = new uint32[](0);
    }

    function _user(OpenVault vault, address who, uint256 amount) internal {
        _fund(who, amount);
        _approveVault(vault, who);
    }

    function _none() internal pure returns (uint32[] memory) {
        return new uint32[](0);
    }

    /// @dev What the vault really holds: USDC on HyperEVM plus the HyperCore account (the shares in the withdrawal
    ///      queue own their part of it like any other).
    function _trueNav(OpenVault vault) internal returns (uint256) {
        uint256 cash = usdc.balanceOf(address(vault));
        uint256 core =
            hyperCore.readPerpBalance(address(vault), 0) + hyperCore.readSpotBalance(address(vault), 0).total / 100;
        return cash + core;
    }

    /// @dev Anyone sights the drawdown (one `triggerEmergency` call).
    function _sight(OpenVault vault) internal {
        vm.prank(keeper);
        vault.triggerEmergency(0, _none(), _none(), new uint64[](0));
    }

    /// Outsider drain on a default (no lock-up) strict vault, as in the PoC:
    /// 1. Leader seed 1,000 + Alice 10,000: the other holders own 10,999.
    /// 2. Block N: Mallory deposits 100,000.
    /// 3. Block N+1: the PoC's 60% withdrawal now reverts `NotReady(N + 11)`: shares wait CORE_CREDIT_BLOCKS.
    /// 4. Adapted: she withdraws 60% at the first allowed block, N+11; the queue asks HyperCore for 60,000.
    /// 5. Next block: HyperCore holds 50,999 and the NAV reads 50,999 too (the PoC read 150,999): the landed deposit
    ///    was forgotten when it was seen, so the vault's own transfer out cannot count it again.
    /// 6. She withdraws the rest at that fair price. Checked: she gets her 100,000 back and no more, nothing is left
    ///    owed to her, and Alice's 10,000 is still worth 10,000.
    function test_fixed_depositNotRecountedAfterOwnWithdrawal() public {
        OpenVault vault = _createVault(_formParams(TradingMode.Strict));
        _deposit(vault, alice, 10_000e6);
        uint256 victims = _trueNav(vault);
        assertApproxEqAbs(victims, 10_999e6, 1e6);

        uint256 stake = 100_000e6;
        _user(vault, mallory, stake);

        // Block N: deposit.
        uint256 depositBlock = block.number;
        vm.prank(mallory);
        uint256 shares = vault.deposit(stake, type(uint256).max);
        _nextBlocks(1);

        // Block N+1: fair NAV, but the shares cannot leave yet.
        assertApproxEqAbs(uint256(vault.netAssets()), victims + stake, 1e6, "fair NAV after the credit lands");
        uint256 readyBlock = depositBlock + _creditBlocks() + 1;
        vm.prank(mallory);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.NotReady.selector, readyBlock));
        vault.withdraw(shares * 60 / 100, 0, _none());

        // Adapted to the minimum holding time: the same withdrawal at the first block it is allowed.
        _nextBlocks(readyBlock - block.number);
        vm.prank(mallory);
        uint256 first = vault.withdraw(shares * 60 / 100, 0, _none());
        assertEq(vault.pendingToCore(), 0, "the landed deposit is forgotten");
        _nextBlocks(1);

        // The 60,000 is asked back from HyperCore for her shares in the queue (they stay in the supply until paid):
        // the NAV counts the deposit once.
        uint256 real = _trueNav(vault);
        uint256 shown = uint256(vault.netAssets());
        emit log_named_decimal_uint("real NAV  ", real, 6);
        emit log_named_decimal_uint("vault NAV ", shown, 6);
        assertApproxEqAbs(real, victims + stake, 1e6);
        assertApproxEqAbs(shown, real, 1e6, "the deposit is counted once");
        vm.prank(keeper);
        vault.processWithdrawal(first, new uint32[](0));

        // Everything she still holds, at the fair price.
        uint256 rest = vault.balanceOf(mallory);
        vm.prank(mallory);
        uint256 second = vault.withdraw(rest, 0, _none());
        assertTrue(_paid(vault, first), "the first withdrawal is paid in the same call");
        _nextBlocks(1);
        vm.prank(keeper);
        vault.processWithdrawal(second, new uint32[](0));
        assertTrue(_paid(vault, second), "the second withdrawal is paid in full");

        uint256 got = usdc.balanceOf(mallory); // she held only the stake
        emit log_named_decimal_uint("mallory paid in        ", stake, 6);
        emit log_named_decimal_uint("mallory took out       ", got, 6);
        emit log_named_decimal_uint("left in the vault      ", _trueNav(vault), 6);
        assertApproxEqAbs(got, stake, 1e6, "mallory takes out what she put in");
        assertLe(got, stake + 0.01e6, "and nothing of the other holders' money");
        assertApproxEqAbs(_trueNav(vault), victims, 1e6, "the other holders keep their 10,999");

        _nextBlocks(_creditBlocks());
        uint256 aliceWorth = vault.balanceOf(alice) * vault.sharePrice() / 1e30;
        emit log_named_decimal_uint("alice's 10,000 is now  ", aliceWorth, 6);
        assertApproxEqAbs(aliceWorth, 10_000e6, 1e6);
    }

    /// A withdrawal and a larger deposit in ONE block, as in the PoC: Mallory holds 30,000; in one block she
    /// withdraws all of it (the queue asks HyperCore for 30,000) and deposits 60,000. The deposit's USDC is no longer
    /// sent to HyperCore against a baseline that still holds the withdrawal's USDC: within CORE_CREDIT_BLOCKS of a
    /// HyperCore -> HyperEVM send `_deployIdle` sends nothing, and the deposit stays on HyperEVM.
    /// Checked: the next block the vault NAV equals the real 70,999 (the PoC read 100,999) and the share price stays
    /// at the fair 1.0 (the PoC read 1.4225).
    function test_fixed_withdrawalThenLargerDepositInOneBlock_countedOnce() public {
        OpenVault vault = _createVault(_formParams(TradingMode.Strict));
        _deposit(vault, alice, 10_000e6);
        _user(vault, mallory, 90_000e6);
        vm.prank(mallory);
        uint256 shares = vault.deposit(30_000e6, type(uint256).max);
        _nextBlocks(_creditBlocks() + 1);
        uint256 fair = vault.sharePrice();

        vm.startPrank(mallory);
        vault.withdraw(shares, 0, _none());
        vault.deposit(60_000e6, type(uint256).max);
        vm.stopPrank();
        assertEq(vault.pendingToCore(), 0, "nothing is sent to HyperCore while USDC is on its way out");
        _nextBlocks(1);

        uint256 real = _trueNav(vault);
        uint256 shown = uint256(vault.netAssets());
        emit log_named_decimal_uint("real NAV   ", real, 6);
        emit log_named_decimal_uint("vault NAV  ", shown, 6);
        emit log_named_decimal_uint("fair price ", fair, 18);
        emit log_named_decimal_uint("shown price", vault.sharePrice(), 18);
        assertApproxEqAbs(real, 70_999e6, 1e6);
        assertApproxEqAbs(shown, real, 1e6, "the deposit is counted once");
        assertApproxEqRel(vault.sharePrice(), fair, 0.0001e18, "the price stays fair");

        // Once the window ends the idle USDC goes to HyperCore and is still counted once.
        _nextBlocks(_creditBlocks());
        vm.prank(leader);
        vault.deployToCore();
        _nextBlocks(1);
        assertApproxEqAbs(uint256(vault.netAssets()), _trueNav(vault), 1e6);
        assertApproxEqRel(vault.sharePrice(), fair, 0.0001e18);
    }

    /// No attacker, as in the PoC: Alice 10,000, Bob deposits 10,000 (block N), Alice withdraws 60% (block N+2).
    /// Checked: in block N+4 the price is the fair 1.0 (the PoC read 1.6667), and Carol's 10,000 deposited then is
    /// still worth 10,000 once the window ends (the PoC left her 7,142.78).
    function test_fixed_ordinaryDepositThenWithdrawal_nextDepositorPaysFairPrice() public {
        OpenVault vault = _createVault(_formParams(TradingMode.Agent));
        _user(vault, carol, 10_000e6);
        uint256 aliceShares = _deposit(vault, alice, 10_000e6);

        vm.prank(bob);
        vault.deposit(10_000e6, type(uint256).max); // block N
        _nextBlocks(2);
        uint256 fair = vault.sharePrice();
        vm.prank(alice);
        vault.withdraw(aliceShares * 60 / 100, 0, _none()); // block N+2: 6,000 leaves HyperCore
        _nextBlocks(2);

        uint256 shown = vault.sharePrice(); // block N+4
        emit log_named_decimal_uint("fair price ", fair, 18);
        emit log_named_decimal_uint("shown price", shown, 18);
        assertApproxEqRel(shown, fair, 0.0001e18, "Bob's landed deposit counts once");

        vm.prank(carol);
        uint256 carolShares = vault.deposit(10_000e6, type(uint256).max);
        _nextBlocks(_creditBlocks());
        uint256 carolWorth = carolShares * vault.sharePrice() / 1e30;
        emit log_named_decimal_uint("carol's 10,000 is now", carolWorth, 6);
        assertApproxEqAbs(carolWorth, 10_000e6, 1e6, "carol keeps her deposit");
    }

    /// Drawdown stop, as in the PoC: default test params (20% limit), Alice 10,000, then a 40% loss (true price about
    /// 0.60). Anyone sights the drawdown every 2.5 minutes. The PoC's leader cycle
    /// `withdrawFromCore(4,000) -> deployToCore() -> withdrawFromCore(half of pendingToCore + 1) -> checkpoint()`
    /// is now cut at its second call: `deployToCore` reverts `ZeroAmount` within CORE_CREDIT_BLOCKS of USDC leaving
    /// HyperCore. Adapted: the leader waits out the window, redeploys, and in the same block `withdrawFromCore`
    /// reverts `NotReady` (the USDC is in flight); a block later it passes, but the landed USDC was forgotten, so the
    /// price stays at the true 0.60. Checked: the checkpoint does not clear `drawdownSeenAt`, and the vault stops at
    /// the tenth minute exactly as in the control without the leader's calls.
    function test_fixed_leaderCannotRecountVaultUsdc_drawdownStopConfirms() public {
        OpenVault vault = _createVault(TradingMode.Strict); // maxDrawdownBps = 2000
        _deposit(vault, alice, 10_000e6);
        uint64 perp = hyperCore.readPerpBalance(address(vault), 0);

        _setPerpBalance(vault, perp * 60 / 100); // a 40% loss, twice the limit
        uint256 truePrice = vault.sharePrice();
        assertLt(truePrice, 0.61e18);
        uint256 step = vault.PRICE_CONFIRM_DELAY() / 4;

        // Control: the stop fires after ten minutes of sightings.
        uint256 snap = vm.snapshotState();
        _sight(vault);
        for (uint256 i = 0; i < 4; i++) {
            vm.warp(block.timestamp + step);
            _sight(vault);
        }
        assertTrue(vault.emergency(), "control: the drawdown stop fires after 10 minutes");
        vm.revertToState(snap);

        // The same sightings, with the leader's calls between the third and the fourth.
        uint256 start = block.timestamp;
        _sight(vault);
        uint64 seenAt = vault.drawdownSeenAt();
        assertEq(seenAt, start);
        for (uint256 i = 0; i < 3; i++) {
            vm.warp(block.timestamp + step);
            _sight(vault);
            assertFalse(vault.emergency());
        }
        uint256 nextSighting = block.timestamp + step;

        vm.prank(leader);
        vault.withdrawFromCore(4000e6); // free margin to HyperEVM
        _nextBlocks(1);
        vm.prank(leader);
        vm.expectRevert(IOpenVault.ZeroAmount.selector);
        vault.deployToCore(); // the PoC's second call: nothing goes back within the window
        vm.prank(leader);
        vault.checkpoint();
        assertApproxEqRel(vault.sharePrice(), truePrice, 0.001e18, "the 4,000 on HyperEVM is counted once");
        assertEq(vault.drawdownSeenAt(), seenAt, "the confirmation is kept");

        // Adapted: past the window the redeploy goes through, but no USDC can leave while it is in flight.
        _nextBlocks(_creditBlocks());
        vm.prank(leader);
        vault.deployToCore();
        uint256 creditBy = vault.pendingToCoreBlock() + _creditBlocks();
        uint64 half = uint64(vault.pendingToCore() / 2 + 1e6);
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.NotReady.selector, creditBy));
        vault.withdrawFromCore(half);
        _nextBlocks(1);
        vm.prank(leader);
        vault.withdrawFromCore(half); // the credit is seen: the in-flight amount is forgotten first
        assertEq(vault.pendingToCore(), 0);
        _nextBlocks(1);
        vm.prank(leader);
        vault.checkpoint();
        emit log_named_decimal_uint("true price            ", truePrice, 18);
        emit log_named_decimal_uint("price the vault shows ", vault.sharePrice(), 18);
        assertApproxEqRel(vault.sharePrice(), truePrice, 0.001e18, "no double count: still under the 0.80 limit");
        assertEq(vault.drawdownSeenAt(), seenAt, "the confirmation is kept");

        vm.warp(nextSighting);
        _sight(vault);
        assertTrue(vault.emergency(), "the stop fires at the tenth minute despite the leader's calls");
        assertEq(block.timestamp - start, vault.PRICE_CONFIRM_DELAY());
    }

    /// The other half of the drawdown fix: one reading above the limit (a lift for a moment) no longer resets the
    /// confirmation. A reading above the limit only marks `drawdownClearBlock`; the next sighting below the limit
    /// clears the mark and keeps `drawdownSeenAt`, so the stop still fires at the tenth minute. Two readings above the
    /// limit CORE_CREDIT_BLOCKS apart do forget it (boundary).
    function test_fixed_oneLiftedReadingDoesNotResetDrawdown() public {
        OpenVault vault = _createVault(TradingMode.Strict);
        _deposit(vault, alice, 10_000e6);
        uint64 perp = hyperCore.readPerpBalance(address(vault), 0);
        _setPerpBalance(vault, perp * 60 / 100);
        uint256 step = vault.PRICE_CONFIRM_DELAY() / 4;

        uint256 start = block.timestamp;
        _sight(vault);
        vm.warp(block.timestamp + step);
        _sight(vault);

        // One reading above the limit.
        _setPerpBalance(vault, perp);
        _sight(vault);
        assertEq(vault.drawdownSeenAt(), start, "one reading above the limit keeps the confirmation");
        assertEq(vault.drawdownClearBlock(), block.number);

        // Boundary, from a snapshot: a second reading above the limit CORE_CREDIT_BLOCKS later forgets it.
        uint256 snap = vm.snapshotState();
        _nextBlocks(_creditBlocks());
        _sight(vault);
        assertEq(vault.drawdownSeenAt(), 0, "two readings above the limit, a window apart, forget the drawdown");
        vm.revertToState(snap);

        _nextBlocks(1);
        _setPerpBalance(vault, perp * 60 / 100);
        for (uint256 k = 2; k <= 4; k++) {
            vm.warp(start + k * step);
            _sight(vault);
        }
        assertEq(vault.drawdownClearBlock(), 0);
        assertTrue(vault.emergency(), "the stop fires at the tenth minute");
        assertEq(block.timestamp - start, vault.PRICE_CONFIRM_DELAY());
    }
}
