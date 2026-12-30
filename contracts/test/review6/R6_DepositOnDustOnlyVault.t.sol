// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 6, finding L-3 (low), fixed. Since review 4 a withdrawal, `quotePrices` and the trading fee leave
///         the tracked token value no sale can take (`CoreValuation.unsellable`) out of the price and revert
///         `VaultInsolvent` when nothing else is left (`nav <= down`, `down` = mark skew + unsellable). A deposit
///         checked only the mark skew (OpenVaultHolders._deposit: `markSkew`, not `quoteSkew`), so a vault whose
///         whole worth was unsellable dust showed `quotePrices() == (0, 0)` and refused every withdrawal, yet took a
///         deposit, at a price made of the dust alone; the depositor's shares were then worth their deposit less the
///         dust's share of it, which the earlier holders gained. The site's `maxPrice` from `quotePrices` (0) stopped
///         a site user; a direct caller with `maxPrice = max` was not stopped. Bounded by the dust (under 10 USD per
///         token). Now `_deposit` tests `quoteSkew` as the others do; the deposit price still counts the dust.
contract R6_DepositOnDustOnlyVaultTest is VaultTestBase {
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), 25e6);
        _allowSpot(HYPE_SPOT);
        VaultParams memory params = _params(TradingMode.Strict);
        params.markets = new uint32[](2);
        (params.markets[0], params.markets[1]) = (HYPE_PERP, HYPE_SPOT_ASSET);
        vault = _createVault(params);
        // The leader lost everything but a gift of 0.2 HYPE (5 USD, under the 10 USD order minimum: no sale can take it).
        CoreSimulatorLib.forcePerpBalance(address(vault), 0);
        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, 0.2e8);
        vm.prank(leader);
        vault.trackSpot(HYPE_TOKEN, HYPE_SPOT);
        // Past the deposit wait of any holder, so a withdrawal is judged on the price, not the wait.
        _nextBlocks(_creditBlocks() + 1);
        assertEq(uint256(vault.netAssets()), 5e6, "worth the dust alone");
    }

    /// @dev Fails on the code before the fix: the deposit went through, priced on the 5 USD of dust.
    function test_fixed_depositRefusedWhereWithdrawalsAndQuotesSayInsolvent() public {
        (uint256 depositQuote, uint256 withdrawalQuote) = vault.quotePrices();
        assertEq(depositQuote, 0, "quotePrices: no deposit price");
        assertEq(withdrawalQuote, 0, "quotePrices: no withdrawal price");
        vm.prank(leader);
        vm.expectRevert(IOpenVault.VaultInsolvent.selector);
        vault.withdraw(1e18, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));

        // A direct deposit of 100 USDC with no price limit is refused the same way.
        uint256 supplyBefore = vault.totalSupply();
        vm.prank(bob);
        vm.expectRevert(IOpenVault.VaultInsolvent.selector);
        vault.deposit(100e6, type(uint256).max);
        assertEq(vault.totalSupply(), supplyBefore, "no shares minted");
        assertEq(vault.balanceOf(bob), 0);
        assertEq(PrecompileLib.spotBalance(address(vault), HYPE_TOKEN).total, 0.2e8, "the dust stays");
    }

    /// @dev With anything sellable beside the dust the deposit goes through, at the price `quotePrices` shows: the
    ///      dust counts in it (the conservative side for the holders already in), as before the fix.
    function test_depositPricedWithTheDustWhenTheVaultHasValueBesideIt() public {
        CoreSimulatorLib.forcePerpBalance(address(vault), 1000e6);
        _nextBlocks(_creditBlocks() + 1);
        assertEq(uint256(vault.netAssets()), 1005e6, "1,000 USDC and 5 USD of dust");
        (uint256 depositQuote, uint256 withdrawalQuote) = vault.quotePrices();
        uint256 supply = vault.totalSupply();
        assertEq(depositQuote, 1005e6 * vault.PRICE_SCALE() / supply, "the deposit quote counts the dust");
        assertEq(withdrawalQuote, 1000e6 * vault.PRICE_SCALE() / supply, "the withdrawal quote does not");

        vm.recordLogs();
        vm.prank(bob);
        uint256 shares = vault.deposit(100e6, depositQuote);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 price;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == IOpenVault.Deposited.selector && logs[i].emitter == address(vault)) {
                (,, price) = abi.decode(logs[i].data, (uint256, uint256, uint256));
            }
        }
        assertEq(price, depositQuote, "deposited at the quoted price");
        assertGt(shares, 0);
    }
}
