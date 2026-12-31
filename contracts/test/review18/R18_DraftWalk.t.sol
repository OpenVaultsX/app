// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 18: draft public vaults. A draft's `listMarkets` removes the creation block as the bound on the
///         number of listed spot pairs; every listed pair can then be pushed into the tracked list by anyone's gift
///         and `reactivate` (past MAX_ACTIVE at 1% of the NAV each), and every walk reads all of them.
contract R18DraftWalkTest is VaultTestBase {
    uint64 internal constant FIRST_SPOT = 300;
    uint256 internal constant SMALL_BLOCK = 3_000_000;
    address internal griefer = makeAddr("griefer");

    function _registerSpot(uint64 index) internal {
        uint64[] memory spots = new uint64[](1);
        spots[0] = index;
        hyperCore.registerTokenInfo(
            index,
            PrecompileLib.TokenInfo({
                name: "TOKEN",
                spots: spots,
                deployerTradingFeeShare: 0,
                deployer: address(0),
                evmContract: address(0),
                szDecimals: 2,
                weiDecimals: 8,
                evmExtraWeiDecimals: 0
            })
        );
        hyperCore.registerSpotInfo(uint32(index), PrecompileLib.SpotInfo({name: "TOKEN", tokens: [index, uint64(0)]}));
        CoreSimulatorLib.setSpotPx(uint32(index), 25e6);
    }

    function _spots(uint32 from, uint32 count) internal pure returns (uint32[] memory list) {
        list = new uint32[](count);
        for (uint32 i = 0; i < count; i++) {
            list[i] = 10_000 + uint32(FIRST_SPOT) + from + i;
        }
    }

    function _setupSpots(uint32 n) internal {
        for (uint32 i = 0; i < n; i++) {
            _registerSpot(FIRST_SPOT + i);
            _allowSpot(FIRST_SPOT + i);
        }
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
    }

    function _draft(uint32 spots, uint32 batch) internal returns (OpenVault vault) {
        VaultParams memory p = _params(TradingMode.Strict);
        p.markets = new uint32[](1);
        p.markets[0] = HYPE_PERP;
        vm.prank(leader);
        vault = OpenVault(payable(factory.createVault{value: CREATION_FEE}(p, SEED)));
        _approveVault(vault, alice);
        _nextBlocks(2);
        for (uint32 from = 0; from < spots; from += batch) {
            vm.prank(leader);
            vault.listMarkets(_spots(from, batch));
        }
    }

    /// @dev Anyone: sends each listed token worth just over max(DUST_USD, 1% of the NAV) and `reactivate`s it.
    ///      Returns what the gifts cost (USD, 6 decimals).
    function _giftAll(OpenVault vault, uint32 n) internal returns (uint256 cost) {
        for (uint32 i = 0; i < n; i++) {
            int256 nav = vault.netAssets();
            uint256 usd = uint256(nav) / 99; // a bit over 1%
            if (usd < 11e6) usd = 11e6;
            // 1 token (1e8 wei) = 25 USD at the HYPE oracle.
            uint64 wei_ = uint64(usd * 1e8 / 25e6) + 1;
            CoreSimulatorLib.forceSpotBalance(address(vault), FIRST_SPOT + i, wei_);
            cost += uint256(wei_) * 25e6 / 1e8;
            _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
            vm.prank(griefer);
            vault.reactivate(10_000 + uint32(FIRST_SPOT) + i);
        }
    }

    /// @notice A draft lists 120 spot pairs in five small batches (valid input, each fits a small block); an outsider
    ///         pushes all 120 into the tracked list (gifts to the leader of about 1% of the NAV each); `start` and
    ///         every later deposit then walk 120 tokens. Before this feature a strict vault could list at most the
    ///         ~15 pairs that fit the creation block, so the tracked list (and every walk) was bounded by that.
    function test_R18_1_unboundedSpotList_walkPastSmallBlock() public {
        uint32 n = 120;
        _setupSpots(n);
        OpenVault vault = _draft(n, 24);
        assertEq(_markets(vault).length, n + 1);
        uint256 cost = _giftAll(vault, n);
        emit log_named_decimal_uint("gifts (USD)", cost, 6);
        assertEq(_trackedSpots(vault).length, n, "all tracked, past MAX_ACTIVE");
        _nextBlocks(1);

        vm.cool(address(vault));
        vm.prank(leader);
        uint256 g = gasleft();
        vault.start();
        g = gasleft() > g ? 0 : g - gasleft();
        emit log_named_uint("start gas (simulator)", g);

        _fund(alice, 1000e6);
        vm.cool(address(vault));
        vm.prank(alice);
        uint256 d = gasleft();
        vault.deposit(1000e6, type(uint256).max);
        d = d - gasleft();
        emit log_named_uint("deposit gas (simulator)", d);
        assertGt(d, SMALL_BLOCK, "a deposit no longer fits a small block");
    }
}
