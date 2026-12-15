// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {OpenVault} from "../src/OpenVault.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {IOpenVault} from "../src/interfaces/IOpenVault.sol";
import {TradingMode} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

/// @notice The platform's fee on a strict vault's orders (a builder fee cannot ride on CoreWriter orders): off by
///         default, paid as FeeRouter shares worth the fee, fixed per vault at creation.
contract PlatformTradeFeeTest is VaultTestBase {
    /// @dev 1 HYPE at 25.1 USD: 25.1 USDC of notional (6 decimals).
    uint64 internal constant PX = 25.1e8;
    uint64 internal constant ONE = 1e8;
    uint256 internal constant NOTIONAL = 25.1e6;

    function _order(OpenVault vault, uint64 sz, bool reduceOnly) internal {
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, sz, reduceOnly, 3, 0);
    }

    function _strictVaultWithFee(uint16 bps) internal returns (OpenVault vault) {
        vm.prank(owner);
        factory.setPlatformTradeFee(bps);
        vault = _createVault(TradingMode.Strict);
        _deposit(vault, alice, 1000e6);
    }

    /// @dev What the FeeRouter's shares are worth at the vault's price now.
    function _routerValue(OpenVault vault) internal view returns (uint256) {
        return vault.balanceOf(address(feeRouter)) * vault.sharePrice() / vault.PRICE_SCALE();
    }

    function test_offByDefault() public {
        assertEq(factory.platformTradeFeeBps(), 0);
        OpenVault vault = _createVault(TradingMode.Strict);
        _deposit(vault, alice, 1000e6);
        uint256 supply = vault.totalSupply();
        _order(vault, ONE, false);
        assertEq(vault.platformTradeFeeBps(), 0);
        assertEq(vault.balanceOf(address(feeRouter)), 0);
        assertEq(vault.totalSupply(), supply);
    }

    function test_feeOnOrder_mintsSharesWorthTheFee() public {
        OpenVault vault = _strictVaultWithFee(1);
        uint256 nav = uint256(vault.netAssets());
        uint256 fee = NOTIONAL / 10_000;

        vm.expectEmit(address(vault));
        emit IOpenVault.TradeFeeTaken(NOTIONAL, fee, fee * vault.totalSupply() / (nav - fee));
        _order(vault, ONE, false);

        // The NAV is unchanged; the FeeRouter's new shares are worth the fee, everyone else's lost it pro rata.
        assertEq(uint256(vault.netAssets()), nav);
        assertApproxEqAbs(_routerValue(vault), fee, 1);
    }

    function test_feeScalesWithNotionalAndRate() public {
        OpenVault vault = _strictVaultWithFee(10);
        _order(vault, 10 * ONE, false);
        // 251 USDC of notional at 0.1%.
        assertApproxEqAbs(_routerValue(vault), 0.251e6, 1);
    }

    function test_reduceOnlyOrderPaysToo() public {
        OpenVault vault = _strictVaultWithFee(5);
        _order(vault, ONE, true);
        assertApproxEqAbs(_routerValue(vault), NOTIONAL * 5 / 10_000, 1);
    }

    function test_feeAddsUpOverOrders() public {
        OpenVault vault = _strictVaultWithFee(2);
        for (uint256 i = 0; i < 5; i++) {
            _order(vault, ONE, false);
        }
        assertApproxEqAbs(_routerValue(vault), 5 * NOTIONAL * 2 / 10_000, 5);
    }

    function test_existingVaultKeepsItsRate() public {
        OpenVault before = _createVault(TradingMode.Strict);
        _deposit(before, alice, 1000e6);
        vm.prank(owner);
        factory.setPlatformTradeFee(3);
        assertEq(before.platformTradeFeeBps(), 0);
        _order(before, ONE, false);
        assertEq(before.balanceOf(address(feeRouter)), 0);

        OpenVault later = _createVault(TradingMode.Strict);
        assertEq(later.platformTradeFeeBps(), 3);
    }

    function test_onlyOwnerWithinCap() public {
        vm.prank(alice);
        vm.expectRevert();
        factory.setPlatformTradeFee(1);

        uint16 cap = factory.MAX_PLATFORM_TRADE_FEE_BPS();
        vm.startPrank(owner);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "platformTradeFeeBps"));
        factory.setPlatformTradeFee(cap + 1);
        factory.setPlatformTradeFee(cap);
        vm.stopPrank();
        assertEq(factory.platformTradeFeeBps(), cap);
    }

    /// @dev The FeeRouter's fee shares join the holders a stop pays.
    function test_feeSharesArePaidOnStop() public {
        OpenVault vault = _strictVaultWithFee(10);
        _order(vault, 10 * ONE, false);
        uint256 owed = _routerValue(vault);
        _stop(vault);
        _distributeAll(vault, 10);
        assertEq(vault.balanceOf(address(feeRouter)), 0);
        assertApproxEqAbs(usdc.balanceOf(address(feeRouter)), owed, 2);
    }
}
