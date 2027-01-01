// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../../src/OpenVault.sol";
import {IOpenVault} from "../../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../../utils/VaultTestBase.sol";

/// @notice Review 3, I-5 (fixed): prune takes a token or a HIP-3 dex worth strictly less than 10 USD. (L-1 and I-3
///         were about a closing-cost measurement the vault no longer makes.)
contract PruneDustRegressionTest is VaultTestBase {
    uint32 internal constant DEX = 1;
    uint32 internal constant DEX2 = 2;
    uint32 internal constant HIP3 = 110_000; // dex 1, perp index 10000
    uint32 internal constant HIP3_2 = 120_000; // dex 2

    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        _mockDex(DEX, 0);
        _mockDex(DEX2, 0);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), 25e6);
        _allowSpot(HYPE_SPOT);
        vm.startPrank(owner);
        factory.setHip3Dex(DEX, true);
        factory.setHip3Dex(DEX2, true);
        vm.stopPrank();
        VaultParams memory params = _params(TradingMode.Strict);
        params.markets = new uint32[](4);
        (params.markets[0], params.markets[1], params.markets[2], params.markets[3]) =
        (HYPE_PERP, HIP3, HIP3_2, HYPE_SPOT_ASSET);
        vault = _createVault(params);
        _deposit(vault, alice, 20_000e6);
    }

    /// @dev The vault's account on HIP-3 dex `dex`: `usd` of USDC, no position.
    function _mockDex(uint32 dex, int64 usd) internal {
        vm.mockCall(
            HLConstants.ACCOUNT_MARGIN_SUMMARY_PRECOMPILE_ADDRESS,
            abi.encode(dex),
            abi.encode(PrecompileLib.AccountMarginSummary(usd, 0, 0, usd))
        );
    }

    /// @notice I-5: prune takes a token or a HIP-3 dex worth strictly less than 10 USD (the NatSpec's "less than"); at
    ///         exactly 10 USD it stays, and `reactivate` would take it back (at least 10 USD).
    function test_fixed_I5_pruneStrictlyBelowTenUsd() public {
        vm.prank(leader);
        vault.moveDexUsdc(DEX, 10e6, true);
        _mockDex(DEX, 10e6);
        vm.prank(leader);
        vault.trackSpot(HYPE_TOKEN, HYPE_SPOT);
        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, 0.4e8); // 0.4 x 25 = 10 USD
        _nextBlocks(_pruneBlocks() + 1);

        vm.startPrank(keeper);
        vm.expectRevert(IOpenVault.CannotPrune.selector);
        vault.prune(HYPE_SPOT_ASSET);
        vm.expectRevert(IOpenVault.CannotPrune.selector);
        vault.prune(HIP3);
        vm.stopPrank();

        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, 0.39e8);
        _mockDex(DEX, 9.99e6);
        _nextBlocks(1);
        vm.startPrank(keeper);
        vault.prune(HYPE_SPOT_ASSET);
        vault.prune(HIP3);
        vm.stopPrank();
        assertEq(_trackedSpots(vault).length, 0);
        assertEq(_perpDexes(vault).length, 1);
    }
}
