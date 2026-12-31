// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";

import {StrictRandomBase} from "../invariant/StrictRandomInvariants.t.sol";

/// @notice Review 4: replay of the counterexample the CI-profile campaign found on PR #61 (seed 0x19fb1edc…dd83):
///         "liveness: a withdrawal is stuck | owed 6,006.60 USDC" after 120 pay rounds, on origin/main as well. An
///         outsider sent the vault 0.2 of a listed token (5 USD at its oracle, under HyperCore's 10 USD order
///         minimum; `donate` kind 2), the trading key's spot buy tracked the token (so it counted in the NAV), then
///         every holder withdrew everything. The last leaver (the leader) was priced on the whole NAV, the 5 USD of
///         token included, but no closing round could sell it (`CoreOrders._sellSpot` sends no order under the
///         minimum): 6,001.60 USDC on HyperEVM against 6,006.60 owed, retry rounds that sent nothing, for good. Fixed
///         in `OpenVaultQueue._exitQuote` / `quotePrices`: a withdrawal is priced without what no sale can take
///         (`CoreValuation.unsellable`), so the last leaver is paid in full in one round and the dust stays on
///         HyperCore. StrictRandomRegressions.test_fixed_unsellableTokenIsNotPricedToTheLeaver is the standalone test.
contract R4CampaignReproTest is StrictRandomBase {
    function _replay() internal {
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
    function test_fixed_campaignCounterexample_unsellableTokenDoesNotStrandTheLastLeaver() public {
        _replay();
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
