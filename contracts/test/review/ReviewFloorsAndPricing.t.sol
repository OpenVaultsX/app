// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {PlatformTunables, TradingMode} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Independent review, L-2 and Info: the windows that guard against HyperCore running an action late used the
///         platform parameter `coreCreditBlocks` (5-60) alone, read when used, so a low or lowered value cut them short;
///         and at extreme leverage times mark-oracle gap a withdrawal reverted `VaultInsolvent` while a deposit went
///         through. Fixed: `prune` waits at least PRUNE_FLOOR_BLOCKS (30) and a deposit counts in flight for at least
///         IN_FLIGHT_FLOOR_BLOCKS (10), its window fixed when it is sent (`pendingToCoreUntil`); deposits and
///         withdrawals both revert while the vault is worth nothing at the side worse for a leaver.
contract ReviewFloorsAndPricingTest is VaultTestBase {
    function setUp() public override {
        super.setUp();
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
    }

    function _setCreditBlocks(uint16 blocks) internal {
        PlatformTunables memory t = factory.tunables();
        t.coreCreditBlocks = blocks;
        vm.prank(owner);
        factory.setTunables(t);
    }

    /// @dev Ends `count` blocks without HyperCore crediting the USDC sent to it (the deposit wallet holds it back).
    function _blocksWithoutCredit(uint256 count) internal {
        for (uint256 i = 0; i < count; i++) {
            CoreSimulatorLib.nextBlock();
        }
    }

    /// @notice L-2: a deposit sent with the parameter at 30 keeps its 30-block in-flight window after the owner lowers
    ///         the parameter to 5 (was: the count ended 5 blocks after the send, and the NAV dropped by the deposit
    ///         while it was still on its way). Sent with the parameter at 5, the window is the floor, 10 blocks.
    function test_fixed_L2_inFlightWindowFixedWhenSentAndNeverUnderTheFloor() public {
        _setCreditBlocks(30);
        OpenVault vault = _createVault(TradingMode.Strict);
        vm.prank(alice);
        vault.deposit(1000e6, type(uint256).max);
        assertEq(vault.pendingToCoreUntil(), block.number + 30, "fixed when sent");
        int256 nav = vault.netAssets();
        _setCreditBlocks(5);
        _blocksWithoutCredit(12);
        assertEq(vault.netAssets(), nav, "still counted in flight after the parameter was lowered");
        _blocksWithoutCredit(19);
        assertLt(vault.netAssets(), nav - 900e6, "the window ends where it was set");

        OpenVault other = _createVault(TradingMode.Strict);
        vm.prank(bob);
        other.deposit(1000e6, type(uint256).max);
        assertEq(other.pendingToCoreUntil(), block.number + other.IN_FLIGHT_FLOOR_BLOCKS(), "the floor, 10 blocks");
        assertEq(other.IN_FLIGHT_FLOOR_BLOCKS(), 10);
    }

    /// @notice L-2 / H-1: the prune window is the larger of the parameter and PRUNE_FLOOR_BLOCKS: at 60 a market waits
    ///         60 blocks after its last opening order; at 5 it waits 30 (the H-1 regression in ReviewActiveSet shows
    ///         the late fill this stops).
    function test_fixed_L2_pruneWindowIsTheLargerOfParameterAndFloor() public {
        _setCreditBlocks(60);
        OpenVault vault = _createVault(TradingMode.Strict);
        _deposit(vault, alice, 1000e6);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, 24.8e8, 1e8, false, 3, 0);
        _nextBlocks(31);
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.CannotPrune.selector);
        vault.prune(HYPE_PERP);
        _nextBlocks(30);
        vm.prank(keeper);
        vault.prune(HYPE_PERP);

        _setCreditBlocks(5);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, 24.8e8, 1e8, false, 3, 0);
        _nextBlocks(30);
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.CannotPrune.selector);
        vault.prune(HYPE_PERP);
        _nextBlocks(1);
        vm.prank(keeper);
        vault.prune(HYPE_PERP);
    }

    /// @notice Info: a long of ~10x the vault's value with its oracle 12% under the mark: at the side worse for a
    ///         leaver the vault is worth nothing. Was: withdrawals reverted `VaultInsolvent` while deposits went
    ///         through at the mark-plus side. Fixed: both revert, and `quotePrices` returns zero for both.
    function test_fixed_info_depositAndWithdrawalBehaveAlikeWhenWorthNothingAtTheLeaversSide() public {
        OpenVault vault = _createVault(TradingMode.Strict);
        _deposit(vault, alice, 20_000e6);
        _activate(vault, HYPE_PERP, true);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 20);
        bytes memory order = abi.encode(HYPE_PERP, true, uint64(26e8), uint64(8000e8), false, uint8(3), uint128(0));
        vm.prank(address(vault));
        (bool ok,) = CORE_WRITER.call(
            abi.encodeWithSignature("sendRawAction(bytes)", _action(HLConstants.LIMIT_ORDER_ACTION, order))
        );
        require(ok);
        _nextBlocks(_creditBlocks() + 2);
        assertEq(PrecompileLib.position(address(vault), HYPE_PERP).szi, 800_000, "200,000 USD long");

        // Sanity: both sides trade at a 1% gap.
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW * 99 / 100);
        (uint256 depositPrice, uint256 withdrawalPrice) = vault.quotePrices();
        assertGt(withdrawalPrice, 0);
        assertGt(depositPrice, withdrawalPrice);

        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW * 88 / 100);
        (depositPrice, withdrawalPrice) = vault.quotePrices();
        assertEq(depositPrice, 0);
        assertEq(withdrawalPrice, 0);
        vm.prank(bob);
        vm.expectRevert(IOpenVault.VaultInsolvent.selector);
        vault.deposit(1000e6, type(uint256).max);
        uint256 shares = vault.balanceOf(alice) / 10;
        vm.prank(alice);
        vm.expectRevert(IOpenVault.VaultInsolvent.selector);
        vault.withdraw(shares, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));
    }
}
