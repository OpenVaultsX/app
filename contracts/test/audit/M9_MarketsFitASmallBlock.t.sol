// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Regression for audit M-9 (issue #1): a strict vault closes every market in one transaction, and with 14-16
///         markets holding positions the withdrawal, the stop and `emergencyClose` did not fit a small HyperEVM block
///         (3M gas, knowledge W9). MAX_MARKETS is now 6; this measures the three calls with a position in each.
/// @dev The simulator's gas is not the chain's. Its CoreWriter keeps a queue in storage (~290k an action against the
///      ~25k a real one burns, W9) and its precompiles are contract calls (cheaper than the real 2000 + 65 per byte).
///      Taking both out of the trace of the 6-market withdrawal and putting the real costs back gives about 2.15M
///      (74 precompile reads, 8 CoreWriter actions); the stop about 1.3M. Against the simulator's own figures the
///      calls must stay under SIM_BUDGET, the simulator gas at which that estimate reaches 2.5M.
contract M9MarketsFitASmallBlockTest is VaultTestBase {
    /// @dev Simulator gas at which the estimated chain gas reaches 2.5M of a 3M small block (see above).
    uint256 internal constant SIM_BUDGET = 4_100_000;
    uint32 internal constant FIRST_PERP = 150;

    OpenVault internal vault;
    uint32[] internal perps;

    function setUp() public override {
        super.setUp();
        // Five more perps like HYPE, so the vault lists MAX_MARKETS of them.
        PrecompileLib.PerpAssetInfo memory info = PrecompileLib.PerpAssetInfo({
            coin: "TEST", marginTableId: 52, szDecimals: 2, maxLeverage: 10, onlyIsolated: false
        });
        for (uint32 i = 0; i < 6; i++) {
            uint32 perp = FIRST_PERP + i;
            if (i > 0) hyperCore.registerPerpAssetInfo(perp, info);
            perps.push(perp);
        }
        VaultParams memory params = _params(TradingMode.Strict);
        params.markets = perps;
        params.lockupSeconds = 0;
        vault = _createVault(params);
        assertEq(perps.length, vault.MAX_MARKETS(), "measured at the largest market list");
        _deposit(vault, alice, 20_000e6);
        // A position in every market: 6 x 2,500 USD on ~21,000 of NAV.
        for (uint256 i = 0; i < perps.length; i++) {
            _open(vault, perps[i], HYPE_ORACLE_RAW, 26e8, 100e8, true);
        }
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
    }

    function _assertFits(string memory what, uint256 gas) internal {
        emit log_named_uint(string.concat(what, " gas (simulator)"), gas);
        assertLt(gas, SIM_BUDGET, string.concat(what, " fits a small block"));
    }

    function test_fixed_closingWithdrawalOverAllMarketsFitsASmallBlock() public {
        uint256 shares = vault.balanceOf(alice);
        vm.prank(alice);
        uint256 gas = gasleft();
        vault.withdraw(shares, 0, perps);
        gas -= gasleft();
        _assertFits("withdrawal closing every market", gas);
    }

    function test_fixed_stopOverAllMarketsFitsASmallBlock() public {
        vm.prank(leader);
        uint256 gas = gasleft();
        vault.triggerEmergency(0, perps, new uint32[](0), new uint64[](0));
        gas -= gasleft();
        _assertFits("stop closing every market", gas);

        vm.warp(block.timestamp + vault.EMERGENCY_STEP_DELAY());
        // Positions back, as if the first closes did not fill.
        for (uint256 i = 0; i < perps.length; i++) {
            CoreSimulatorLib.setMarkPx(perps[i], HYPE_ORACLE_RAW);
        }
        gas = gasleft();
        vault.emergencyClose(perps);
        gas -= gasleft();
        _assertFits("emergencyClose over every market", gas);
    }
}
