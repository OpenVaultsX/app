// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";

import {StrictRandomBase} from "../invariant/StrictRandomInvariants.t.sol";

/// @notice Review 8: replay of the counterexample the CI-profile campaign found on PR #61 with seed 0xdead (on 8a99d97
///         too): "conservation in a call | kind 5: NAV moved by -46344454996, booked 511860666 | step 53". Step 45
///         deposited and sent 46,856 USDC to HyperCore (block 159); the credit showed the next block and the NAV
///         counted it once (93,129 USDC). No call settled it (`_settleInFlight` runs only in state-changing calls),
///         and at step 48 an oracle move took a few USD off a tracked token: the HyperCore value fell under its
///         landing mark (`_inFlight` needs the value up by ALL of the deposit) and the views counted the deposit
///         again, 139,982 USDC for three blocks (R3-R5, documented). Step 53, a spot buy on market 10302, tracked a
///         token the account held since step 5 (a 499 USD gift): `_checkOrder` settled first (still unseen), then
///         `_openOn` lifted the HyperCore value by the 512 USD of the token, back over the mark, and the NAV dropped by
///         46,856 − 512 inside the call. The handler's across-block check gave that slack; its in-call check did not.
///         The handler now allows the one flip, for exactly the pending amount, and counts it
///         (`inFlightReadLandedInCall`); `OpenVaultOps._checkOrder` no longer sizes an order on USDC that reads unseen
///         from an earlier block (R8_UnseenDepositSizing.t.sol).
contract R8CampaignReproTest is StrictRandomBase {
    function _replay() internal {
        handler.stopAttempt(0, 0);
        handler.cancelOrder(0, 0);
        handler.moveOracle(0, 3753);
        handler.placeOrder(0, 0, 0);
        handler.donate(35, 19_886);
        handler.process(0, 0);
        handler.placeOrder(0, 0, 0);
        handler.closeFor(0, 0);
        handler.withdraw(0, 18_446_744_073_709_551_615, 1);
        handler.moveOracle(32, 24);
        handler.cancelOrder(0, 0);
        handler.closeFor(0, 0);
        handler.process(0, 0);
        handler.chaos(0);
        handler.withdraw(0, 13_838, 1);
        handler.deposit(1, 30, 0);
        handler.withdraw(
            183_696_260_132_811_227_524_959_119_115_313_590_381_537_629_092_225_445_194_411_969,
            421_289_119_515_993_533_113_555_858_399_535_135_824_864_502,
            2_003_108_021_322_922_240_022_420_546
        );
        handler.deposit(
            2_859_274_725_987_034_771_842_592_847_479_451_854_423_232_529_052_996_281_583_743_728,
            4_110_835_847_736_658_688_522_745_400_913_645_584_971_729_116_744_880_394_144,
            4_117_174_877_538
        );
        handler.chaos(160);
        handler.process(65, 1328);
        handler.withdraw(27_254, 40, 13_263);
        handler.distribute(52);
        handler.moveOracle(20_000_000, 22);
        handler.process(
            44_030_919_074_151_044_525_974_619_679_817_035_491_197_722_986_856_744_444_903_854_901_970_191,
            12_506_227_183_272_363_450_020_276_344_080_796_193_953_098_978_130_366_624
        );
        handler.process(
            24_907_145_478_746_460_480_879_863_539_445_499_904_949_876_398_548_791_936_568_963_192,
            5_074_223_834_356_664_908_918_307_833
        );
        handler.withdraw(15, 1000, 6);
        handler.spotTrade(15, 31);
        handler.moveOracle(12, 1000);
        handler.advance(11);
        handler.cancelOrder(
            1_144_443_637_023_851_820_526_496_878_028_481_145_357_638_385_717_927,
            115_792_089_237_316_195_423_570_985_008_687_907_853_269_984_665_640_564_039_457_584_007_913_129_639_935
        );
        handler.pruneOrReactivate(20_997, 6410);
        handler.advance(7);
        handler.placeOrder(86_401, 15_695, 20);
        handler.feeDrainAttempt(14, 12);
        handler.cancelOrder(7351, 57);
        handler.moveOracle(6387, 22_215);
        handler.placeOrder(2_525_000_000, 21_000, 10_331);
        handler.chaos(57);
        handler.process(6281, 1_000_000_000_000_000);
        handler.donate(695_831, 9146);
        handler.process(100_000_000, 300);
        handler.warp(108);
        handler.process(20_218, 10_000);
        handler.process(17, 10_158);
        handler.deposit(12_442, 476_918, 31_536_000);
        handler.setTunables(13);
        handler.closeFor(99, 2048);
        handler.moveOracle(
            30, 33_316_229_680_090_090_140_782_091_007_126_086_681_568_176_238_596_539_106_220_911_223_241_012_583_594
        );
        handler.moveOracle(5, 399);
        handler.withdraw(200, 50, 45);
        handler.builder(14);
        handler.spotTrade(
            19_478_484_332_503_460_412_677_672_603_197_185_620_900_582_417_925_879_637_979_666_656_414_409_509, 57
        );
    }

    /// @notice The 52 steps before the counterexample: the deposit of step 45 landed the next block and reads unseen
    ///         again after the oracle move of step 48 (the NAV counts it twice, nothing settled it).
    function test_theDepositReadsUnseenAgainAfterALoss() public {
        _replay();
        uint256 pending = vault.pendingToCore();
        assertEq(pending, 46_856_315_662, "the deposit's USDC still pending");
        assertLt(vault.pendingToCoreBlock(), block.number, "sent in an earlier block");
        // The perp account holds the credit (39,146 before the send, 86,002 after), the views count the deposit again.
        assertEq(PrecompileLib.accountMarginSummary(0, address(vault)).accountValue, 86_002_982_177, "credit landed");
        assertEq(vault.netAssets(), 139_982_907_394, "counted twice");
        assertEq(handler.violations(), 0, handler.firstViolation());
    }

    /// @notice The counterexample's step: the spot buy tracks the token, the NAV reads the deposit landed (−46,344 in
    ///         the call), which the handler now allows for exactly the pending amount and counts; then the campaign's
    ///         whole liveness drive, no rule broken.
    function test_fixed_campaignCounterexample_trackingATokenReadsTheDepositLandedInsideTheCall() public {
        _replay();
        int256 navBefore = vault.netAssets();
        handler.placeOrder(20_146, 999, 50);
        assertEq(handler.violations(), 0, handler.firstViolation());
        assertEq(handler.inFlightReadLandedInCall(), 1, "the one flip counted");
        // The token joined the NAV (512 USD), the deposit left it once: the account's worth plus HyperEVM cash.
        assertEq(navBefore - vault.netAssets(), 46_856_315_662 - 511_860_666, "the deposit, less the token");
        handler.settleAll();
        assertEq(handler.violations(), 0, handler.firstViolation());
        assertTrue(handler.distributionDone(), "distribution done");
        assertEq(vault.totalOwed(), 0, "nothing owed");
    }
}
