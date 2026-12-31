// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {StrictRandomBase} from "../invariant/StrictRandomInvariants.t.sol";

/// @notice Review 3: replay of the counterexample a bounded deep run of the random campaign found (seed
///         0x52335f72657633): "liveness: a withdrawal is stuck". Nothing was stuck: the campaign's liveness drive gave
///         up after 30 pay rounds and this queue needed 31. The drive now pays until nothing is owed (bounded,
///         `StrictRandomHandler.PAY_ROUNDS`); kept as a regression of that harness fix.
contract R3CampaignReproTest is StrictRandomBase {
    function _replay() internal {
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
    function test_fixed_campaignCounterexample_paidByTheLongerDrive() public {
        _replay();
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
}
