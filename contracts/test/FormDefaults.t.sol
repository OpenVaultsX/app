// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {OpenVault} from "../src/OpenVault.sol";
import {IOpenVault} from "../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

/// @notice The vault the site's create form sends with its defaults (web/components/CreateVaultForm DEFAULTS and
///         web/lib/types/vault.ts toVaultParams) is accepted and works end to end: deposit, trade, withdraw.
contract FormDefaultsTest is VaultTestBase {
    /// @dev The form's defaults, as basis points: fee on profit 20%, no entry or close fee, 1% close slippage, the
    ///      leader's floor at the platform's minimum (0 by default), drawdown stop off (100%), 1% price band, 50% max
    ///      order, no lockup, no buffer.
    function _formParams(TradingMode mode) internal pure returns (VaultParams memory params) {
        params = _params(mode);
        params.name = "Alpha Basis";
        params.symbol = "ovALPHA";
        params.performanceFeeBps = 2000;
        params.entryFeeBps = 0;
        params.closeFeeBps = 0;
        params.closeSlippageBps = 100;
        params.minLeaderShareBps = 0;
        params.maxDrawdownBps = 10_000;
        params.priceBandBps = 100;
        params.maxOrderNotionalBps = 5000;
        params.lockupSeconds = 0;
        params.liquidityBufferBps = 0;
        if (mode == TradingMode.Agent) params.markets = new uint32[](0);
    }

    function test_publicVault_formDefaults_depositTradeWithdraw() public {
        OpenVault vault = _createVault(_formParams(TradingMode.Strict));
        assertEq(vault.maxDrawdownBps(), 10_000);
        assertEq(vault.closeFeeBps(), 0);

        uint256 shares = _deposit(vault, alice, 1000e6);
        assertGt(shares, 0);

        // A listed-market order within the band goes through the contract.
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, 25.1e8, 1e8, false, 3, 0);

        // Anyone can withdraw their whole stake.
        _withdraw(vault, alice, shares);
        assertEq(vault.balanceOf(alice), 0);
    }

    function test_apiVault_formDefaults_depositWithdraw() public {
        OpenVault vault = _createVault(_formParams(TradingMode.Agent));
        uint256 shares = _deposit(vault, alice, 1000e6);
        _withdraw(vault, alice, shares);
        assertEq(vault.balanceOf(alice), 0);
    }

    /// @dev A 5% floor (set by the leader, or required by the platform) caps the vault by the leader's seed: here
    ///      1000 USDC of leader shares stop deposits at about 20 times that.
    function test_leaderFloor_capsDeposits() public {
        VaultParams memory params = _formParams(TradingMode.Strict);
        params.minLeaderShareBps = 500;
        OpenVault vault = _createVault(params);
        _fund(alice, 30_000e6);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.LeaderShareTooLow.selector, uint16(500)));
        vault.deposit(25_000e6, type(uint256).max);
    }
}
