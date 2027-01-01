// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @dev Stand-in for HyperCore's perp asset info precompile as the Hyperliquid docs describe a call on an invalid
///      asset: it returns an error and consumes all gas passed into the call frame. For the one refused input it
///      executes INVALID (burns all gas it was given); every other input is delegated to the simulator's own
///      precompile code, so all other reads stay as the simulator answers them.
contract H10PerpAssetInfoRefuses {
    address internal immutable SIM;
    bytes32 internal immutable REFUSED;

    constructor(address sim, uint32 perp) {
        SIM = sim;
        REFUSED = keccak256(abi.encode(perp));
    }

    fallback(bytes calldata data) external returns (bytes memory) {
        if (keccak256(data) == REFUSED) {
            assembly {
                invalid()
            }
        }
        (bool ok, bytes memory out) = SIM.delegatecall(data);
        if (!ok) {
            assembly {
                revert(add(out, 32), mload(out))
            }
        }
        return out;
    }
}

/// @title H-10 regression: a strict vault cannot list a perp id HyperCore does not know
/// @notice Finding (commit 066aded): the factory accepted any main-dex perp id below 10000 in a strict vault's market
///         list without asking HyperCore whether it exists. Every strict close and every stop reads each listed
///         market's position, so if HyperCore refuses that read for the unknown id, closing withdrawals,
///         `processWithdrawal`, `triggerEmergency` and `emergencyClose` all revert for good.
///
///         Fix: `OpenVaultBase._addMarket` reads `PrecompileLib.perpAssetInfo(asset)` for every main-dex perp id when
///         the vault is created, so an id HyperCore does not know makes `createVault` revert and no vault with it
///         can exist. (The market list was also capped at MAX_MARKETS = 6 for M-9; the cap is gone since walks read
///         only the markets the vault holds and closes go CLOSES_PER_CALL markets per call.)
///
///         Scenario kept from the PoC: a strict vault listing [HYPE, 9999] with a 20% drawdown stop. It now ends at
///         step 0: creation reverts, the leader keeps the seed and the creation fee, and the factory counts no new
///         vault. The controls show that the same vault without 9999 closes and stops as it should, and that the
///         simulator (which answers any id) still creates the vault and nothing breaks.
/// @dev    HyperCore behaviour assumed (Hyperliquid docs, "Interacting with HyperCore"): a precompile called with an
///         invalid asset returns an error and consumes all gas passed into the call frame. The simulator answers an
///         empty record for any perp id, so the tests add this one fact by hand: a `vm.mockCallRevert` on the perp
///         asset info precompile for 9999, or a stand-in precompile that burns all gas for that input.
contract H10UnknownPerpIdTest is VaultTestBase {
    /// @dev No such perp on the main dex (mainnet lists about 230).
    uint32 internal constant NO_SUCH_PERP = 9999;
    uint64 internal constant PX = 25e8;

    function _strictParams(bool withUnknown) internal pure returns (VaultParams memory params) {
        params = _params(TradingMode.Strict);
        params.maxDrawdownBps = 2000; // the vault promises a stop at -20%
        if (withUnknown) {
            params.markets = new uint32[](2);
            params.markets[0] = HYPE_PERP;
            params.markets[1] = NO_SUCH_PERP;
        }
    }

    /// @dev HyperCore refuses the asset info read for the unknown id (cheap revert).
    function _assetInfoReverts() internal {
        vm.mockCallRevert(HLConstants.PERP_ASSET_INFO_PRECOMPILE_ADDRESS, abi.encode(NO_SUCH_PERP), "invalid asset");
    }

    /// @dev HyperCore refuses the asset info read for the unknown id and burns all gas passed to it.
    function _assetInfoBurnsAllGas() internal {
        address simCopy = makeAddr("perp-asset-info-sim-copy");
        vm.etch(simCopy, HLConstants.PERP_ASSET_INFO_PRECOMPILE_ADDRESS.code);
        H10PerpAssetInfoRefuses refuses = new H10PerpAssetInfoRefuses(simCopy, NO_SUCH_PERP);
        vm.etch(HLConstants.PERP_ASSET_INFO_PRECOMPILE_ADDRESS, address(refuses).code);
    }

    /// @dev The leader opens a 9,500 USD HYPE long through the vault's own order path, at 1x so the simulator's
    ///      account value follows the price one to one.
    function _leaderOpensLong(OpenVault vault) internal {
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 1);
        for (uint256 i = 0; i < 2; i++) {
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, true, PX, 190e8, false, 3, 0); // 4,750 USD each, under the 50% cap
            _nextBlocks(1);
        }
        _nextBlocks(_creditBlocks() + 1);
    }

    /// @dev A 100 USD HYPE long at 5x.
    function _leaderOpensSmallLong(OpenVault vault) internal {
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 5);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, 4e8, false, 3, 0);
        _nextBlocks(_creditBlocks() + 1);
    }

    function _priceFalls25(OpenVault vault) internal {
        uint64 down = HYPE_ORACLE_RAW * 75 / 100;
        _mockOraclePx(HYPE_PERP, down);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, down);
        _nextBlocks(1);
        assertLt(vault.sharePrice() * 10_000, vault.checkpointPrice() * 8000, "below the 20% drawdown limit");
    }

    /// @notice Main scenario: HyperCore refuses 9999, so the strict vault listing [HYPE, 9999] is never created. The
    ///         leader keeps the 1,000 USDC seed and the 10 HYPE creation fee, and the factory counts no vault.
    function test_fixed_unknownPerpIdRefusedAtCreation() public {
        _assetInfoReverts();
        uint256 count = factory.vaultCount();
        uint256 usdcBefore = usdc.balanceOf(leader);
        uint256 ethBefore = leader.balance;

        vm.prank(leader);
        vm.expectRevert(PrecompileLib.PrecompileLib__PerpAssetInfoPrecompileFailed.selector);
        factory.createVault{value: CREATION_FEE}(_strictParams(true), SEED);

        assertEq(factory.vaultCount(), count, "no vault created");
        assertEq(usdc.balanceOf(leader), usdcBefore, "seed kept");
        assertEq(leader.balance, ethBefore, "creation fee kept");
    }

    /// @notice The position of the unknown id in the list does not matter: listed first, it is refused the same way.
    function test_fixed_unknownPerpIdRefusedWhereverListed() public {
        _assetInfoReverts();
        VaultParams memory params = _strictParams(true);
        params.markets[0] = NO_SUCH_PERP;
        params.markets[1] = HYPE_PERP;
        vm.prank(leader);
        vm.expectRevert(PrecompileLib.PrecompileLib__PerpAssetInfoPrecompileFailed.selector);
        factory.createVault{value: CREATION_FEE}(params, SEED);
    }

    /// @notice With the read burning all gas (as the docs describe), creation reverts at any gas: 10M and 28M alike.
    function test_fixed_unknownPerpIdBurningAllGasRefusedAtAnyGas() public {
        _assetInfoBurnsAllGas();
        uint256 count = factory.vaultCount();
        VaultParams memory params = _strictParams(true);

        vm.prank(leader);
        vm.expectRevert();
        factory.createVault{value: CREATION_FEE, gas: 10_000_000}(params, SEED);
        vm.prank(leader);
        vm.expectRevert();
        factory.createVault{value: CREATION_FEE, gas: 28_000_000}(params, SEED);
        assertEq(factory.vaultCount(), count, "no vault created");

        // Ids HyperCore knows still pass through the stand-in: the vault without 9999 is created.
        OpenVault vault = _createVault(_strictParams(false));
        assertEq(factory.vaultCount(), count + 1);
        assertTrue(vault.isMarket(HYPE_PERP));
    }

    /// @notice M-9, rule since the list caps were removed (docs/history/no-list-caps-2026-12.md): a strict vault may list any
    ///         number of markets (was at most MAX_MARKETS = 6). Every id is still read at creation, so the unknown one
    ///         is refused in a long list too; a known list of 60 is accepted, and nothing in it is active (walked)
    ///         until the vault trades it (see M9_MarketsFitASmallBlock for the walks).
    function test_fixed_longMarketListAcceptedEveryIdRead() public {
        VaultParams memory params = _strictParams(false);
        params.markets = new uint32[](60);
        params.markets[0] = HYPE_PERP;
        for (uint32 i = 1; i < 60; i++) {
            params.markets[i] = i;
        }
        OpenVault vault = _createVault(params);
        assertEq(_markets(vault).length, 60);
        (uint32[] memory active,) = vault.activeMarkets(HYPE_PERP);
        assertEq(active.length, 0, "listing walks nothing");

        _assetInfoReverts();
        params.markets[59] = NO_SUCH_PERP;
        vm.prank(leader);
        vm.expectRevert(PrecompileLib.PrecompileLib__PerpAssetInfoPrecompileFailed.selector);
        factory.createVault{value: CREATION_FEE}(params, SEED);
    }

    /// @notice Control: the same vault without the unknown id lets Alice close out half and stops on the same
    ///         drawdown.
    function test_control_sameVaultWithoutUnknownIdStops() public {
        OpenVault vault = _createVault(_strictParams(false));
        uint256 aliceShares = _deposit(vault, alice, 9000e6);
        _leaderOpensLong(vault);
        uint32[] memory markets = _markets(vault);
        vm.prank(alice);
        uint256 id = vault.withdraw(aliceShares / 2, 0, markets); // closes her share: accepted
        assertTrue(_processUntilPaid(vault, id, markets, 6), "paid");
        _priceFalls25(vault);
        vm.prank(keeper);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        _sightUntil(vault, block.timestamp + vault.PRICE_CONFIRM_DELAY());
        assertTrue(vault.emergency(), "stopped");
    }

    /// @notice Control for the assumption: the simulator answers 9999 (an empty record and a zero position), so the
    ///         vault is created and the unknown id breaks nothing. The fix rests on HyperCore refusing the read.
    function test_control_simulatorAnswersUnknownIdNothingBreaks() public {
        OpenVault vault = _createVault(_strictParams(true));
        assertTrue(vault.isMarket(NO_SUCH_PERP), "the simulator knows every id");
        uint256 aliceShares = _deposit(vault, alice, 9000e6);
        _leaderOpensSmallLong(vault);
        uint32[] memory none = new uint32[](0);
        vm.prank(alice);
        vault.withdraw(aliceShares, 0, none);
        _nextBlocks(2);
        vm.prank(leader);
        vault.triggerEmergency(0, none, none, new uint64[](0));
        assertTrue(vault.emergency(), "stopped");
    }
}
