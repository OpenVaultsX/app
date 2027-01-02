// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 20, R20-2 (Medium, open): `CoreOrders._sellUntracked` lowers the floor by UNTRACKED_PEAK_DECAY_BPS
///         at every call priced under it, whether or not the IOC it then sends fills (fills are not read, W5). So a
///         buyer who holds a thin book's spot price down does not have to buy a quarter of the token at each step to
///         walk the floor down, as review 19 assumed ("a book held down for k steps sells about k% lower"): they call
///         `sellUntrackedSpot` once a minute into an empty book, nothing sells, the floor falls 1% a step, and after
///         about 68 steps (20 × 0.99^k × (1 − band) ≤ 10) the vault sells a quarter a minute into their bids at half
///         the price it saw. The cost is holding the spot price down for about an hour per halving, against any real
///         buyer of the token: nothing on a book nobody else trades. Kept as a passing test while the attack applies;
///         the choice between this and a floor that never follows a real fall (the review-19 problem) is the owner's
///         (docs/SECURITY_REVIEW.md, review 20).
contract PeakDecayAttackTest is VaultTestBase {
    function setUp() public override {
        super.setUp();
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
    }

    function _hype(OpenVault vault) internal view returns (uint64) {
        return PrecompileLib.spotBalance(address(vault), HYPE_TOKEN).total;
    }

    function _spotUsdc(OpenVault vault) internal view returns (uint256) {
        return PrecompileLib.spotBalance(address(vault), 0).total / 100;
    }

    /// @dev One `sellUntrackedSpot` step after EMERGENCY_STEP_DELAY; returns whether an order went out.
    function _sellStep(OpenVault vault) internal returns (bool sent) {
        vm.warp(block.timestamp + vault.EMERGENCY_STEP_DELAY());
        _nextBlocks(1);
        try vault.sellUntrackedSpot(HYPE_TOKEN, HYPE_SPOT) {
            sent = true;
        } catch {}
        _nextBlocks(2);
    }

    /// @notice 1000 untracked HYPE seen at 20 USD: the attacker holds the book at 10 USD, cranks 68 sales that fill
    ///         nothing, then takes nearly all of it at 10 USD within about two hours.
    function test_accepted_R20_2_unfilledStepsDecayTheFloor_tokenBoughtAtHalfPrice() public {
        OpenVault vault = _createVault(TradingMode.Agent);
        _deposit(vault, alice, 1000e6);
        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, 1000e8);
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), 20e6);
        _stop(vault);
        vault.sellUntrackedSpot(HYPE_TOKEN, HYPE_SPOT);
        _nextBlocks(1);
        assertEq(_hype(vault), 750e8, "a quarter sold at 20 USD");
        assertEq(vault.untrackedPeakPx(HYPE_TOKEN), 20e8);
        uint256 usdcBefore = _spotUsdc(vault);
        uint256 start = block.timestamp;

        // The attacker holds the book at 10 USD and cranks the sale into it: nothing fills, the floor decays.
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), 10e6);
        uint256 steps;
        while (_hype(vault) == 750e8 && steps < 100) {
            _sellStep(vault);
            steps++;
        }
        assertLt(_hype(vault), 750e8, "the vault sold into the pushed book");
        assertLt(block.timestamp - start, 75 minutes, "within about an hour");
        assertLe(vault.untrackedPeakPx(HYPE_TOKEN), uint256(10e8) * 10_000 / 9500 + 1e6, "the floor came down");
        // The rest goes the same way, a quarter a minute.
        for (uint256 i = 0; i < 20 && _hype(vault) > 1e8; i++) {
            _sellStep(vault);
        }
        uint256 sold = 750e8 - _hype(vault);
        uint256 fetched = _spotUsdc(vault) - usdcBefore;
        assertGt(sold, 740e8, "nearly all of it sold");
        assertLt(fetched, sold * 11e6 / 1e8, "for about half of the 20 USD it traded at");
        assertLt(block.timestamp - start, 2 hours);
        emit log_named_uint("steps with nothing sold", steps);
        emit log_named_uint("HYPE sold (1e8)", sold);
        emit log_named_uint("USDC fetched (1e6)", fetched);
    }
}
