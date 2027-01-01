// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {StrictRandomBase} from "./StrictRandomInvariants.t.sol";
import {PxStub} from "./StrictRandomSim.sol";

/// @notice Findings of the random strict-vault campaign (StrictRandomInvariants.t.sol), as standalone tests.
contract StrictRandomRegressionsTest is StrictRandomBase {
    /// @notice FIXED (liveness, griefable by anyone holding a listed token). After a stop the distribution waited until
    ///         nothing above dust (10 USD at the oracle) was held, but a token sale is sized in whole lots and skipped
    ///         under the 10 USD order minimum (`CoreOrders._sellSpot`), and `sellUntrackedSpot` sells only a quarter.
    ///         A tracked balance worth at least 10 USD whose whole-lot part is worth less (here 0.3999996 of a 25 USD
    ///         token: 10.00 USD held, 0.39 = 9.76 USD sellable) was never sold and `distribute` reverted
    ///         `PositionsOpen` while the oracle stayed within that one-lot band. Anyone could make it: send the vault
    ///         that amount of a listed token, then `reactivate` it (R2-I4, anyone). Found by the CI-profile campaign
    ///         (two actions: a large price move, a token gift). Now `CoreValuation.onlyDust` values a token at the
    ///         part a sale can order (`sellable`, whole lots at the oracle), the test the sale itself uses, so a
    ///         balance no order can sell does not hold the distribution up; the sub-lot dust stays on HyperCore.
    function test_fixed_subLotTokenDustDoesNotBlockTheDistribution() public {
        uint64 token = FIRST_SPOT + 3;
        uint32 asset = uint32(10_000 + token);
        // The token's oracle (perp 153) at 25.0375 USD, as in the campaign: 10 USD is 0.3994 tokens.
        PxStub(HLConstants.ORACLE_PX_PRECOMPILE_ADDRESS).set(HYPE_PERP + 3, 250_375);
        CoreSimulatorLib.setMarkPx(HYPE_PERP + 3, 250_375);
        CoreSimulatorLib.setSpotPx(uint32(token), 25_037_500);
        // 0.3999996 tokens (8 wei decimals, lots of 0.01): 10.015 USD held, 0.39 tokens = 9.76 USD sellable.
        CoreSimulatorLib.forceSpotBalance(address(vault), token, 39_999_960);
        _nextBlocks(1);
        vm.prank(stranger);
        vault.reactivate(asset);
        _stop(vault);
        for (uint256 i = 0; i < 10; i++) {
            vm.warp(block.timestamp + 6 hours);
            vm.prank(stranger);
            try vault.emergencyClose(new uint32[](0)) {} catch {}
            vm.prank(stranger);
            try vault.sellUntrackedSpot(token, token) {} catch {}
            _nextBlocks(3);
        }
        assertGt(PrecompileLib.spotBalance(address(vault), token).total, 0, "never sold");
        vm.prank(stranger);
        vault.distribute(10);
        assertGt(vault.paidPerShare(), 0, "the first round started");
    }

    /// @notice FIXED (informational, no money at risk). A call on an id that does not exist reverted with an
    ///         arithmetic underflow (Panic 0x11: `withdrawal.cumAssets - cumPaid` on an empty record, once anything was
    ///         paid) instead of `UnknownWithdrawal`. Found by the campaign's settle driver.
    /// @notice FIXED (liveness). Two withdrawals with the queue short (a strict vault past CLOSES_PER_CALL assets, so a
    ///         round takes several calls). `processWithdrawal(id)` once sent only `id`'s own round and the head's could
    ///         wait for a caller who never came. A round is the queue's, not a withdrawal's: a call for any id goes on
    ///         with the round partly out, and sends the next once the last has landed, while the queue is short.
    function test_fixed_processingAnyIdSendsTheQueuesRound() public {
        handler.openMany(12_500_000, 2982);
        handler.openMany(6_210_056_577, 2055);
        handler.withdraw(156, 360, 864_000);
        handler.withdraw(95_000_000, 3_000_000, 3294);
        assertEq(vault.nextWithdrawalId(), 2, "two withdrawals");
        handler.withdraw(2, 9000, 1);
        handler.withdraw(3, 9000, 1);
        (uint256 open, uint32 walked,) = vault.openRound();
        vm.prank(stranger);
        vault.processWithdrawal(1, new uint32[](0));
        (uint256 open2, uint32 walked2,) = vault.openRound();
        assertTrue(
            vault.lockedShares() == 0 || open2 == 0 || walked2 > walked || open == 0,
            "the call for the second id paid, went on with the round or sent one"
        );
        assertEq(handler.violations(), 0, handler.firstViolation());
    }

    function test_fixed_unknownIdRevertsUnknownWithdrawal() public {
        // Something paid, so cumPaid > 0.
        uint256 shares = vault.balanceOf(alice) / 10;
        vm.prank(alice);
        vault.withdraw(shares, 0, new uint32[](0));
        _nextBlocks(3);
        vm.prank(stranger);
        vault.processWithdrawal(0, new uint32[](0));
        assertGt(vault.withdrawal(0).paidAssets, 0);
        uint256 unknown = vault.nextWithdrawalId();

        vm.prank(stranger);
        vm.expectRevert(IOpenVault.UnknownWithdrawal.selector);
        vault.processWithdrawal(unknown, new uint32[](0));
    }

    /// @notice FIXED (liveness, low; griefable by anyone holding a listed token). A withdrawal was priced on the whole
    ///         NAV, tracked tokens included, but a closing round sells a token in whole lots and sends no order under
    ///         the 10 USD exchange minimum (`CoreOrders._sellSpot`): a tracked balance whose whole lots are worth less
    ///         (here 0.2 of a 25 USD token, 5 USD, sent by an outsider and counted from the trading key's first buy on
    ///         that market) was paid to no leaver. Every earlier leaver was paid out of free USDC and the retry rounds
    ///         that closed the shortfall from the positions; the last one, with nothing else left, was 5 USD short
    ///         for good: retry round after retry round sent nothing, and only the overdue stop a day later paid what
    ///         there was. Found by the CI-profile campaign (replayed in test_fixed_ciRunCounterexample_*). Now a
    ///         withdrawal is priced without what no sale can take (`CoreValuation.unsellable`: balances whose whole lots
    ///         are under the minimum in full, the sub-lot rest of the others; `quotePrices` shows the same), so the
    ///         last leaver is paid in full at once and the dust stays with the vault.
    function test_fixed_unsellableTokenIsNotPricedToTheLeaver() public {
        uint64 token = FIRST_SPOT;
        (, uint256 quoteBefore) = vault.quotePrices();
        uint256 supply = vault.totalSupply();
        // 0.2 tokens (8 wei decimals, lots of 0.01) at 25 USD: 5 USD, under the minimum, so no sale can take any of it.
        // Counted from the leader's first order on that market (as in the campaign) or, as here, their `trackSpot`
        // (`reactivate` by anyone takes only a balance worth 10 USD or more).
        CoreSimulatorLib.forceSpotBalance(address(vault), token, 20_000_000);
        _nextBlocks(1);
        vm.prank(leader);
        vault.trackSpot(token, token);
        int256 nav = vault.netAssets();
        (uint256 depositQuote, uint256 withdrawalQuote) = vault.quotePrices();
        assertApproxEqAbs(
            uint256(nav), supply * quoteBefore / vault.PRICE_SCALE() + 5e6, 1, "the gift counts in the NAV"
        );
        assertApproxEqAbs(withdrawalQuote, quoteBefore, 1, "a leaver is not priced on it");
        assertApproxEqAbs(depositQuote, quoteBefore + 5e6 * vault.PRICE_SCALE() / supply, 1, "a depositor pays for it");

        // Everyone leaves, the leader last; each is paid in full once HyperCore's USDC lands (a block later).
        address[5] memory holders = [alice, bob, carol, dave, leader];
        for (uint256 i = 0; i < holders.length; i++) {
            uint256 shares = vault.balanceOf(holders[i]);
            vm.prank(holders[i]);
            uint256 id = vault.withdraw(shares, 0, new uint32[](0));
            _nextBlocks(2);
            vm.prank(stranger);
            assertTrue(_processUntilPaid(vault, id, new uint32[](0), 4), "paid in full");
        }
        assertEq(vault.lockedShares(), 0, "nothing owed");
        assertEq(vault.balanceOf(leader), 0, "everyone left");
        assertEq(PrecompileLib.spotBalance(address(vault), token).total, 20_000_000, "the dust stays on HyperCore");
        // What is left on HyperEVM is dust of the payments' rounding (a thousandth of a USDC), the dead shares' of
        // creation now: every leaver was paid in full at the price.
        assertLt(usdc.balanceOf(address(vault)), 2000, "only rounding dust left behind");
    }

    /// @notice Control for the fix above: a tracked balance whose whole lots reach the minimum is priced to the leaver
    ///         in full but for its sub-lot rest (0.4100996 tokens at 25 USD: 0.41 sellable, 0.0000996 = 0.00249 USD
    ///         not), which `quotePrices` leaves out of the withdrawal price alone.
    function test_sellableTokenIsPricedToTheLeaverButForItsSubLotRest() public {
        uint64 token = FIRST_SPOT;
        (, uint256 quoteBefore) = vault.quotePrices();
        uint256 supply = vault.totalSupply();
        CoreSimulatorLib.forceSpotBalance(address(vault), token, 41_009_960);
        _nextBlocks(1);
        vm.prank(stranger);
        vault.reactivate(uint32(10_000 + token));
        (uint256 depositQuote, uint256 withdrawalQuote) = vault.quotePrices();
        uint256 scale = vault.PRICE_SCALE();
        // 0.4100996 x 25 = 10.25249 USD held, 0.41 x 25 = 10.25 USD sellable.
        assertApproxEqAbs(depositQuote, quoteBefore + 10_252_490 * scale / supply, 1, "the deposit counts all of it");
        assertApproxEqAbs(withdrawalQuote, quoteBefore + 10_250_000 * scale / supply, 1, "the leaver the whole lots");
    }

    /// @notice Control for the dust fix: a token balance whose whole lots reach the order minimum still holds the
    ///         distribution up until the stop's sale has sold it (0.41 tokens at 25.0375 USD: 10.27 USD sellable).
    function test_sellableTokenStillHoldsTheDistributionUntilSold() public {
        uint64 token = FIRST_SPOT + 3;
        PxStub(HLConstants.ORACLE_PX_PRECOMPILE_ADDRESS).set(HYPE_PERP + 3, 250_375);
        CoreSimulatorLib.setMarkPx(HYPE_PERP + 3, 250_375);
        CoreSimulatorLib.setSpotPx(uint32(token), 25_037_500);
        CoreSimulatorLib.forceSpotBalance(address(vault), token, 41_000_000);
        _nextBlocks(1);
        vm.prank(stranger);
        vault.reactivate(uint32(10_000 + token));
        _stop(vault);
        vm.prank(stranger);
        vm.expectRevert(IOpenVault.PositionsOpen.selector);
        vault.distribute(10);
        // The stop's sale fills; then the distribution goes ahead.
        _distributeAll(vault, 10);
        assertEq(PrecompileLib.spotBalance(address(vault), token).total, 0, "sold");
    }

    /*////// Campaign replays: counterexamples of the random campaign, replayed action by action //////*/

    /// @dev Review 3: a bounded deep run (seed 0x52335f72657633) reported "liveness: a withdrawal is stuck". Nothing
    ///      was stuck: the liveness drive gave up after 30 pay rounds and this queue needed 31. The drive now pays
    ///      until nothing is owed (bounded, `StrictRandomHandler.PAY_ROUNDS`).
    function _replayDeepRunQueue() internal {
        handler.spotTrade(30_000_000, 2000);
        handler.withdraw(
            2_145_457_813_026_416_618_752_846_539_738_080_484_308_214_666_883_935_798_351_914_402_778_723_403_211,
            115_792_089_237_316_195_423_570_985_008_687_907_853_269_984_665_640_564_039_457_584_007_913_129_639_935,
            131_724_267
        );
        handler.withdraw(108, 100_000_000_000_000_000_000, 600);
        handler.withdraw(
            16_815,
            265_618_245_637_638_823_396_361_952_306_301_032_991_364_716_558_998_439_688_948_619_206_713_257,
            21_574_928_904_254_191
        );
        handler.withdraw(
            115_792_089_237_316_195_423_570_985_008_687_907_853_269_984_665_640_564_039_457_584_007_913_129_639_932,
            1_133_662_465_725_720_381_679_075_605_797_799_435_243_936,
            50_340_813_258_534_396_995_872_084_924_462_996_604_224_983
        );
        handler.withdraw(2109, 21_000, 26_224);
        handler.placeOrder(1_000_000_000_000_000_000, 9, 20);
        handler.withdraw(30, 7200, 1_000_000);
        handler.withdraw(6_210_056_577, 95, 3600);
    }

    /// @notice The counterexample, replayed, then the campaign's whole liveness drive: every withdrawal paid, the stop,
    ///         the distribution, no rule broken.
    function test_fixed_deepRunCounterexample_paidByTheLongerDrive() public {
        _replayDeepRunQueue();
        handler.settleAll();
        emit log_named_uint("pay rounds the drive needed", handler.payRoundsMax());
        // Changed in review 6 (R6-2): a retry round grows one slice under the minimum to it, not every asset's, and
        // this queue is paid in 9 pay rounds (31 before), so the replay no longer shows the old 30-round bound was too
        // short; it stays as the drive's liveness replay.
        assertGt(handler.payRoundsMax(), 0, "the drive paid the queue");
        assertEq(handler.violations(), 0, handler.firstViolation());
        assertTrue(handler.distributionDone(), "distribution done");
        assertEq(vault.lockedShares(), 0, "nothing owed");
    }

    /// @dev Review 4: the CI-profile campaign on PR #61 (seed 0x19fb1edc…dd83), "liveness: a withdrawal is stuck |
    ///      owed 6,006.60 USDC" after 120 pay rounds. An outsider sent the vault 0.2 of a listed token (5 USD at its
    ///      oracle, under HyperCore's 10 USD order minimum; `donate` kind 2), the trading key's spot buy tracked it, then
    ///      every holder withdrew everything. The last leaver was priced on the whole NAV, the 5 USD of token included,
    ///      but no closing round could sell it. A withdrawal is now priced without what no sale can take
    ///      (`CoreValuation.unsellable`); test_fixed_unsellableTokenIsNotPricedToTheLeaver is the standalone test.
    function _replayUnsellableGift() internal {
        handler.donate(2_204_092_106, 85_000_000);
        handler.withdraw(103, 499_500_000, 15_000_000_000_000_000_000_000_000_000_000_000_000);
        handler.spotTrade(40_000_000, 35_753);
        handler.withdraw(3_241_721_600_772_927_149_358_077_488_893_721, 6_127_464_258_191_937_747_064_282_201_358, 0);
        handler.withdraw(1_999_000_000, 2543, 200_000);
        handler.withdraw(
            5_798_459_959_425_380_070_376_362_825_185_867_953_602_617_469_550_997,
            157_476_572_881_064_980_480_138_308_756,
            844_885_506_233_971_183_933_230_800_113_022_233_552_124_158_207_651_355_748_531_324_117_869_044
        );
        handler.withdraw(99, 30_000, 2_400_000_000);
    }

    /// @notice The counterexample, replayed, then the campaign's whole liveness drive: every withdrawal paid before
    ///         the stop, the distribution done, no rule broken; the 0.2 token the vault cannot sell stays on HyperCore.
    function test_fixed_ciRunCounterexample_unsellableTokenDoesNotStrandTheLastLeaver() public {
        _replayUnsellableGift();
        // The gift the vault cannot sell: 0.2 tokens (8 wei decimals) of the first listed spot token.
        assertEq(PrecompileLib.spotBalance(address(vault), FIRST_SPOT).total, 20_000_000, "the gift");
        handler.settleAll();
        emit log_named_uint("pay rounds the drive needed", handler.payRoundsMax());
        assertEq(handler.violations(), 0, handler.firstViolation());
        assertEq(vault.lockedShares(), 0, "nothing owed");
        assertLe(handler.payRoundsMax(), 2, "paid at once, no retry round");
        assertEq(PrecompileLib.spotBalance(address(vault), FIRST_SPOT).total, 20_000_000, "the dust stays");
    }
}
