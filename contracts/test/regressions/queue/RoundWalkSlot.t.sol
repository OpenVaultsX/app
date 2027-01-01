// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../../src/OpenVault.sol";
import {IOpenVault} from "../../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../../utils/VaultTestBase.sol";

/// @notice Review 3: `_walk` (RoundWalk, slot 71 of OpenVaultBase) is written by OpenVaultQueue (through
///         CoreOrders.closeRound), read by OpenVaultStop (`prune` refuses while it is set) and by OpenVault itself
///         (`openRound`): all four contracts must agree on the slot. Reads the raw slot while a round is partly sent
///         and after it is out.
contract RoundWalkSlotRegressionTest is VaultTestBase {
    uint256 internal constant WALK_SLOT = 71;

    function test_R3_walkLivesInItsSlotForEveryModule() public {
        PrecompileLib.PerpAssetInfo memory info = PrecompileLib.PerpAssetInfo({
            coin: "TEST", marginTableId: 52, szDecimals: 2, maxLeverage: 10, onlyIsolated: false
        });
        uint32[] memory markets = new uint32[](13);
        for (uint32 i = 0; i < 13; i++) {
            if (i > 0) hyperCore.registerPerpAssetInfo(HYPE_PERP + i, info);
            markets[i] = HYPE_PERP + i;
        }
        VaultParams memory params = _params(TradingMode.Strict);
        params.markets = markets;
        OpenVault vault = _createVault(params);
        _deposit(vault, alice, 20_000e6);
        for (uint32 i = 0; i < 12; i++) {
            _open(vault, HYPE_PERP + i, HYPE_ORACLE_RAW, 26e8, 4e8, true);
        }
        // A 13th active market, flat (prunable once the round is out).
        _mockOraclePx(HYPE_PERP + 12, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP + 12, HYPE_ORACLE_RAW);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP + 12, true, 24.8e8, 1e8, false, 3, 0);
        _nextBlocks(_pruneBlocks() + 1);
        assertEq(uint256(vm.load(address(vault), bytes32(WALK_SLOT))), 0, "no round partly sent");

        _useAllMargin(vault);
        uint256 shares = vault.balanceOf(alice) / 2;
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        _nextBlocks(1);
        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));

        uint256 raw = uint256(vm.load(address(vault), bytes32(WALK_SLOT)));
        assertGt(uint128(raw), 0, "Queue wrote the round's fraction into the slot");
        assertEq(uint32(raw >> 128), 8, "8 perps walked (8 orders)");
        assertEq(uint32(raw >> 160), 0, "no token walked");
        (uint256 open, uint32 perpsWalked,) = vault.openRound();
        assertEq(open, uint128(raw), "OpenVault reads the same slot");
        assertEq(perpsWalked, 8);
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.CannotPrune.selector);
        vault.prune(HYPE_PERP + 12); // Stop reads the same slot

        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));
        assertEq(uint256(vm.load(address(vault), bytes32(WALK_SLOT))), 0, "cleared once the round is out");
        vm.prank(keeper);
        vault.prune(HYPE_PERP + 12);
    }
}
