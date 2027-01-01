// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {VaultInvariantBase} from "./VaultInvariants.t.sol";

/// @notice Sequences the campaign (VaultInvariants.t.sol) failed on while its checks were rewritten (2026-12-30), kept
///         as tests: the handler's flags stay clear, the NAV is conserved and every withdrawal is paid. The thin-book
///         drives (`withdrawUnfilled`, `withdrawPartlyFilled`) are plain withdrawals: an unfilled round changes no
///         claim.
contract VaultInvariantRegressionsTest is VaultInvariantBase {
    function _clear() internal view {
        assertFalse(handler.diluted(), "diluted");
        assertFalse(handler.overpaid(), "overpaid");
        assertFalse(handler.priceMovedByEntryOrExit(), "price moved by an entry or exit");
        assertFalse(handler.feeOutsideProfit(), "fee outside profit");
        assertFalse(handler.payoutMismatch(), "payout mismatch");
        assertFalse(handler.paidOutOfOrder(), "paid out of order");
        assertFalse(handler.payableButUnpaid(), "payable but unpaid");
        assertFalse(handler.owedUsdcRedeployed(), "owed USDC redeployed");
        assertFalse(handler.leaderShareBroken(), "leader share broken");
        assertFalse(handler.referralMismatch(), "referral mismatch");
    }

    /// @dev The NAV ghost, within a deposit still in flight.
    function _navConserved() internal view {
        uint256 window = _creditBlocks();
        uint256 slack = block.number <= handler.inFlightBlock() + window ? handler.inFlightBound() : 0;
        if (block.number <= vault.pendingToCoreBlock() + window && vault.pendingToCore() > slack) {
            slack = vault.pendingToCore();
        }
        assertApproxEqAbs(vault.netAssets(), handler.expectedNav(), 10 + slack, "value appeared or vanished");
    }

    function _end() internal {
        _clear();
        _navConserved();
        handler.settleAll();
        _clear();
        assertEq(vault.lockedShares(), 0, "a withdrawal is stuck");
    }

    /// @notice 16:17, `withdrawalsPaidExactlyAsSettled`: the leader's withdrawal closed part of the position; a later
    ///         deposit's payment on the side resolved it partly filled. The handler had fixed the amount at the
    ///         request; a resolution may cancel part of it (`WithdrawalResolved`).
    function test_resolutionChangesTheAmountOwed_paidAsResolved() public {
        handler.openLong(
            54_031_333_807_173_592_231_010_253_079_129_399_029_077_934_007_153_502_872_656_769_894_106_565_400_734
        );
        handler.leaderWithdraw(135_789_662_243_254_571_859_876_698_971_088_770_418_175_533_423_684);
        handler.openLong(20_381);
        handler.leaderDeposit(669);
        handler.leaderDeposit(
            1_401_656_652_271_689_019_254_986_541_105_390_331_668_208_435_359_912_342_887_737_334_917_388
        );
        _end();
    }

    /// @notice 16:17, `supplyIsAccountedFor`: a depositor's withdrawal with a gain leaves the performance fee's shares
    ///         with the vault until it resolves; the check had the vault hold none.
    function test_vaultHoldsTheFeeSharesOfAnUnresolvedWithdrawal() public {
        handler.leaderDeposit(2500);
        handler.deposit(11_701, 300_000);
        handler.openLong(
            54_031_333_807_173_592_231_010_253_079_129_399_029_077_934_007_153_502_872_656_769_894_106_565_400_734
        );
        handler.leaderWithdraw(135_789_662_243_254_571_859_876_698_971_088_770_418_175_533_423_684);
        handler.withdraw(
            615_087_064_702_862_313_143_237_039_062_391_702_960_692_931_647_758_489_047_314_498,
            3_023_237_601_822_317_762
        );
        _end();
        assertEq(vault.balanceOf(address(vault)), 0, "the vault holds no shares");
    }

    /// @notice 16:37, `navIsConserved`: the leader's near-total exit; its closes fill at the mark and their fee moves
    ///         the NAV like a trade (the handler now books the NAV delta of the landing blocks).
    function test_closesFillsMoveTheNavLikeATrade() public {
        handler.openLong(16_815);
        handler.leaderWithdraw(31_385_327_676_425_770_323_040_571_549_803);
        _end();
    }

    /// @notice 16:37, `entryAndExitKeepSharePrice`: resolutions inside deposits and withdrawals; a cancelled part gives
    ///         the stayers' gain from the request back (the price may fall by exactly that, `drop`), and a claim fixed
    ///         before a fall of the mark comes back as shares at the mark (a rise for the stayers, `rise`).
    function test_resolutionsUndoTheRequestsGiftAndNoMore() public {
        handler.openLong(16_815);
        handler.leaderDeposit(107);
        handler.deposit(500_000_000_000, 999);
        handler.deposit(10_000_000_000_000_000_000, 510_000_000_000);
        handler.withdraw(5_852_442_928_773_648_386, 683_410_300_217_377_820_167_090);
        handler.leaderDeposit(1_946_148_822_550_849_481_082_717);
        handler.leaderWithdraw(67_907_964_073_434_778_897_172_073_616_042_348_731_075_539_195_833);
        handler.closeLong(18_218);
        handler.withdraw(2051, 999_999);
        handler.deposit(10_002, 1051);
        handler.leaderDeposit(1124);
        handler.openLong(50_400_000_000);
        handler.leaderDeposit(1_851_878_756);
        _end();
    }

    /// @notice 17:01 and 17:02, `noDilutionNoOverpayment`: the leader leaves, trades and deposits again; a referral
    ///         deposit pays on the side. The old `stayersPaidForExit` compared measured closing costs with the close
    ///         fee (the removed layer); the resolution's bookkeeping is checked instead.
    function test_leaderExitTradeAndDepositAgain() public {
        handler.leaderDeposit(244_495_559_052_285_333_357_333_079_528_295_183_211_836_400_011_799_781_853_717_810_835);
        handler.openLong(127);
        handler.leaderWithdraw(179_224_045_701_127_771_304_547_244_335_780_880_950_056_807_045_686_134_929_939_792_233);
        handler.openLong(151);
        handler.moveFunds(24);
        handler.referral(1_500_000_000_000_000_000, 17_683, 150);
        _end();
    }

    function test_leaderExitThenMoveFundsAndDeposit() public {
        handler.openLong(1_000_000_000_000);
        handler.leaderWithdraw(2000);
        handler.openLong(500);
        handler.moveFunds(999_999);
        handler.leaderDeposit(16);
        _end();
    }

    /// @notice 17:02, `entryAndExitKeepSharePrice` (the previous agent's replay): closes, the leader's exit and deposits.
    function test_closesThenLeaderExitAndDeposits() public {
        handler.openLong(10);
        handler.closeLong(4879);
        handler.closeLong(3_252_519_879);
        handler.closeLong(10_800);
        handler.leaderDeposit(33);
        handler.leaderWithdraw(
            1_957_149_635_681_801_512_621_161_645_658_031_253_604_025_490_136_453_252_957_417_714_825
        );
        handler.openLong(1_781_159_480_620_945_807_317_117_333_966_113_156_776_481_530_171_897_748_519);
        handler.leaderDeposit(1799);
        handler.leaderDeposit(
            115_792_089_237_316_195_423_570_985_008_687_907_853_269_984_665_640_564_039_457_584_007_913_129_639_933
        );
        _end();
    }

    /// @notice 17:02 and 17:12, `performanceFeeOnlyOnNewProfit`: a depositor's withdrawal with a gain, resolved by a
    ///         later call (the leader's own withdrawal, or at once). The fee's shares reach the FeeRouter at the
    ///         resolution, not at the request: the handler's record of the router's balance moved there.
    function test_feeSharesReachTheRouterAtTheResolution_inAnotherCall() public {
        handler.deposit(9, 31_047_247_986_988_945_317_592_646_129_485_512_322_005_630_943_412_551);
        handler.openLong(249_000);
        handler.pnl(106_228_829_665_507_523_525_380_884_902_991_964_311_945_137_063_766);
        handler.withdraw(90, 27);
        handler.leaderDeposit(
            115_792_089_237_316_195_423_570_985_008_687_907_853_269_984_665_640_564_039_457_584_007_913_129_639_932
        );
        handler.leaderWithdraw(1000);
        assertGt(handler.feesTaken(), 0, "a fee was taken");
        _end();
    }

    function test_feeSharesReachTheRouterAtTheResolution_atOnce() public {
        handler.emergencyClose(1051);
        handler.leaderWithdraw(2000);
        handler.openLong(500);
        handler.leaderDeposit(16);
        handler.deposit(54_303_657_420_219_593_204_308_574_479_945, 13_648_725);
        handler.pnl(500_000_000);
        handler.withdraw(
            67_907_964_073_434_778_897_172_073_616_042_348_731_075_539_195_833, 1_946_148_822_550_849_481_082_717
        );
        _end();
    }

    /// @notice 17:26, `performanceFeeOnlyOnNewProfit`: a withdrawal with a gain resolved partly filled by a later
    ///         deposit. The vault keeps the exact fraction of the fee's shares, the event reports basis points: the
    ///         check's slack is a basis point of the shares held, not of the part kept.
    function test_partlyFilledResolutionMovesTheFilledPartOfTheFee() public {
        handler.leaderDeposit(11_716);
        handler.deposit(500_001, 3600);
        handler.referral(9826, 1421, 9_223_372_036_854_775_808);
        handler.openLong(9229);
        handler.withdraw(19_825, 42);
        handler.withdraw(43_200, 9_100_000_000_000);
        handler.deposit(65_279, 1_200_000_000_000_000_000);
        handler.openLong(9999);
        handler.process(7130);
        handler.deposit(
            78_685_276_060_766_461_236_329_203_640_050_259_940_788_113_426_624_487_617_208_953_503_470_582,
            1_372_414_757_545_619_018_805_248_358_319_948_273_406_937_092_089_703_863_531
        );
        // (Under closes-in-order the second round waits for the first to resolve; the sequence still exercises the
        // resolutions' bookkeeping, partly filled or not.)
        _end();
    }

    /// @notice 17:52, `performanceFeeOnlyOnNewProfit`: a depositor's withdrawal with a gain whose payments on the
    ///         side resolve an earlier one; that one's fee shares leave the vault in the same call as the new ones
    ///         come in. The check on what the vault holds counts the shares the call's resolutions released.
    function test_feeSharesHeldWhileAnotherResolutionReleasesItsOwn() public {
        handler.deposit(24_300_000_000, 107_477_462);
        handler.openLong(11_693_368_838_254_647_996_378_062_305_778_738_110_070_440);
        handler.withdraw(30_000_000_000, 2_525_000_000);
        handler.moveFunds(4119);
        handler.leaderDeposit(75);
        handler.withdraw(3633, 2819);
        handler.moveFunds(634_630);
        handler.withdraw(108, 900);
        _end();
    }

    /// @notice MA-2 (ci seed 0x19fb…dd83, `afterInvariant`: a withdrawal stuck): three withdrawals on one market
    ///         before the first resolved. Fills are read from the positions (W5), so each later round's fill made the
    ///         earlier round read as filled in full: the vault paid two leavers for one fill and the third was owed
    ///         more than the account could free. Now closes go out in request order, one withdrawal's at a time
    ///         (`OpenVaultQueue._payOrClose`, `_nextRound`): every request is accepted at once, the later rounds wait
    ///         for the one ahead to resolve, each is paid exactly once and nobody is stuck.
    function test_closesInOrder_threeLeaversOnOneMarket() public {
        handler.referral(15_000_000, 13, 2_600_000_000);
        handler.leaderDeposit(42_720);
        handler.referral(52, 5963, 999_999);
        handler.openLong(4_079_066_484_749_811_620_638_544_015_364_272_778_653_607_357_434_119_629_922_848);
        handler.withdraw(250_000, 3586);
        handler.withdraw(229, 3_481_756_368_251_948);
        handler.withdraw(999, 10_008);
        assertEq(handler.idCount(), 3, "three requests accepted back to back");
        _end();
        for (uint256 i = 0; i < 3; i++) {
            assertTrue(_paid(vault, handler.ids(i)), "each paid once");
        }
    }

    /// @notice MA-3 (ci seeds 0x19fb…, 0xdead; `leaderKeepsMinimumShare`): a cancelled part minted the leaver's shares
    ///         back after the leader's exit or a deposit sized against the lower supply. The minimum-share checks now
    ///         count the burned shares of unresolved withdrawals on the supply's side (`pendingBurned`).
    function test_pendingBurnedKeepsTheLeaderShare_leaderExitBehindACancelledPart() public {
        handler.leaderDeposit(5834);
        handler.leaderDeposit(1051);
        handler.openLong(99);
        handler.leaderDeposit(8);
        handler.leaderDeposit(9416);
        handler.deposit(259_200, 242_500);
        handler.referral(200, 95, 399);
        handler.deposit(7, 103);
        handler.withdraw(3690, 18_446_744_073_709_551_615);
        handler.withdraw(95, 100);
        handler.leaderWithdraw(961);
        handler.withdraw(2500, 2_425_000_000);
        handler.referral(2_525_000_000, 1, 200);
        handler.referral(30, 19, 80_000_000);
        handler.withdraw(80_000_000, 7);
        handler.deposit(7592, 8);
        handler.leaderWithdraw(293_007_887_781_484_215_450_779_856_697_684);
        _end();
        if (!vault.emergency()) {
            assertGe(vault.balanceOf(leader) * 10_000, vault.totalSupply() * vault.minLeaderShareBps(), "leader share");
        }
    }

    function test_paymentWaitsForTheUnresolvedOneAhead() public {
        handler.leaderDeposit(13);
        handler.openLong(517_440_283);
        handler.leaderWithdraw(12_658);
        handler.deposit(80_000_000, 100);
        handler.referral(2_500_000, 5, 2048);
        handler.withdraw(16_625, 2048);
        handler.deposit(12_192, 1831);
        handler.withdraw(399, 4_000_000_000);
        handler.withdraw(100_000_000, 1000);
        handler.process(1279);
        _end();
    }

    /// @notice ci seed 0xbeef (`afterInvariant`: a withdrawal stuck, 36,029 USDC). A leaver's closes freed the USDC on
    ///         HyperCore after the withdraw call's own funds request; a deposit resolved the withdrawal without asking
    ///         HyperCore for it, and the key then used that free margin for a new position: nothing could pay the
    ///         claim until the overdue stop. Deposits now ask HyperCore for what the queue needs after paying
    ///         (`OpenVaultHolders._deposit`), and the drive's backstop is the overdue stop the model names.
    function test_leaderUsesFreedMargin_depositPullsTheQueuesUsdcFirst() public {
        handler.leaderDeposit(8);
        handler.deposit(6_000_000, 120);
        handler.deposit(999_999, 11);
        handler.openLong(7200);
        handler.withdraw(0, 30);
        handler.moveFunds(100_000);
        handler.deposit(97, 45);
        handler.openLong(10_000_000);
        _end();
        assertTrue(_paid(vault, handler.ids(0)), "paid");
        assertFalse(vault.emergency(), "paid without the backstop: the deposit pulled the USDC first");
    }

    /// @notice Review 20 (`_leaderKeepsMinimumShare`, also on main). The leader queued 80% of their shares, alice
    ///         queued 34,000 shares, and while both waited alice deposited 14,600 more. The contract's rule
    ///         (`_requireLeaderShare`) counts the queued shares as gone, the leader's and alice's: 2,195 free shares
    ///         against 16,800 staying is 13%, so the deposit passed; the invariant compared the leader's balance with
    ///         5% of the whole supply (2,196 < 2,540) once the leader's queued shares were paid and burned. Not a
    ///         contract bug: a queued share leaves at the next payment and nothing cancels it, so the stayers are the
    ///         right base; the invariant now checks the contract's rule. The handler's own check (`leaderShareBroken`)
    ///         never fired.
    function test_leaderShareCountsQueuedSharesAsGone_depositBehindALargeQueue() public {
        handler.referral(2_640_000_000_000, 21_173, 14_000_000_000);
        handler.leaderDeposit(10_050);
        handler.leaderDeposit(121);
        handler.referral(15_000_000_000_000_000, 5963, 8000);
        handler.deposit(4_761_096_859_061_533_242_506_997_914_687_371_400, 51_520_492);
        handler.openLong(10);
        handler.leaderWithdraw(8005);
        handler.withdraw(2060, 2_592_000);
        handler.pnl(15_000_000_000);
        handler.withdraw(50_400_000_000, 10_000_000_000_000_000_000);
        handler.deposit(1_005_000_000, 10_100);
        // The leader's queued shares are paid and burned; alice's large request still waits.
        assertTrue(_paid(vault, handler.ids(0)), "the leader's withdrawal was paid");
        assertGt(vault.lockedShares(), 30_000e18, "alice's request waits");
        uint256 own = vault.balanceOf(leader) - vault.locked(leader);
        uint256 out = vault.totalSupply() - vault.lockedShares();
        assertGe(own * 10_000, out * vault.minLeaderShareBps(), "the leader holds the minimum of the stayers");
        assertLt(
            vault.balanceOf(leader) * 10_000,
            vault.totalSupply() * vault.minLeaderShareBps(),
            "but not of the whole supply while the queue waits (what the old invariant asked)"
        );
        _end();
        own = vault.balanceOf(leader) - vault.locked(leader);
        assertGe(own * 10_000, vault.totalSupply() * vault.minLeaderShareBps(), "once the queue is paid, of all shares");
    }
}
