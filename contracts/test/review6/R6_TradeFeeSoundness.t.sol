// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {NO_EXPOSURE_CAP_BPS} from "../../src/types/Constants.sol";
import {PlatformTunables, TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 6: what was checked and found sound about the trading fee paid in the leader's shares.
///         1. The fee stops exactly at the vault's minimum leader share (the `_leaderFreeShares` floor matches the
///            `_update` check); at the floor an opening market order reverts `LeaderStakeTooLow`, a closing one goes
///            out and pays nothing, and the leader cannot be pushed under the floor by any order.
///         2. Through all of it the other holders' deposit and withdrawal quotes do not move by a unit, and a pushed
///            mark (either way) only makes the leader pay more shares, never fewer than the oracle price asks.
///         3. The FeeRouter is a holder: it is on the holders list, pays no performance fee and can redeem its
///            shares for USDC through `redeemVaultShares`.
contract R6_TradeFeeSoundnessTest is VaultTestBase {
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        PlatformTunables memory t = factory.tunables();
        t.platformTradeFeeBps = 10;
        vm.prank(owner);
        factory.setTunables(t);
        VaultParams memory params = _params(TradingMode.Strict);
        params.minLeaderShareBps = 5000;
        params.maxOrderNotionalBps = 10_000;
        params.maxExposureBps = NO_EXPOSURE_CAP_BPS;
        vault = _createVault(params);
        _deposit(vault, alice, 900e6);
    }

    function _opening() internal {
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, 24.875e8, 70e8, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
    }

    function _floor() internal view returns (uint256) {
        return Math.ceilDiv(vault.totalSupply() * vault.minLeaderShareBps(), 10_000);
    }

    function test_feeStopsAtTheMinimumShare_closingStaysFree_quotesUnmoved() public {
        (uint256 depositQuote, uint256 withdrawalQuote) = vault.quotePrices();
        uint256 supply = vault.totalSupply();
        uint256 orders;
        for (; orders < 200; orders++) {
            uint256 heldBefore = vault.balanceOf(leader);
            vm.prank(leader);
            try vault.placeOrder(HYPE_PERP, true, 24.875e8, 70e8, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0) {
                assertGe(vault.balanceOf(leader), _floor(), "never under the floor");
                assertLt(vault.balanceOf(leader), heldBefore, "each market order took shares");
            } catch (bytes memory reason) {
                assertEq(bytes4(reason), IOpenVault.LeaderStakeTooLow.selector, "stops with LeaderStakeTooLow");
                break;
            }
        }
        assertLt(orders, 200, "the leader ran out of free shares");
        assertEq(vault.totalSupply(), supply, "the supply never changed");
        uint256 free = vault.balanceOf(leader) - _floor();
        // The next fee would need more than what is left above the floor.
        uint256 nav = uint256(vault.netAssets());
        uint256 fee = Math.mulDiv(uint256(70e8) * 24.875e8 / 1e10 * 10, vault.balanceOf(leader), 10_000 * supply);
        uint256 need = Math.mulDiv(fee, supply, nav, Math.Rounding.Ceil);
        assertGt(need, free, "what is left above the floor cannot pay one more fee");
        assertGe(vault.balanceOf(leader) * 10_000, supply * 5000, "the _update rule holds too");

        // A closing market order (reduce-only) of the same size still goes out, and takes nothing: its fee would
        // need more than the free shares, so it is waived rather than blocked. (A smaller closing order whose fee
        // the leftover free shares cover still pays it.)
        uint256 held = vault.balanceOf(leader);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, 24.875e8, 70e8, true, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        assertEq(vault.balanceOf(leader), held, "a closing order the free shares cannot pay for pays nothing");

        (uint256 depositAfter, uint256 withdrawalAfter) = vault.quotePrices();
        assertEq(depositAfter, depositQuote, "Alice's deposit price: unmoved");
        assertEq(withdrawalAfter, withdrawalQuote, "Alice's withdrawal price: unmoved");
        assertEq(
            vault.balanceOf(address(feeRouter)), supply - held - vault.balanceOf(alice) - 1e15, "all to the platform"
        );

        // The platform redeems: a holder with no performance fee, paid at the withdrawal price.
        uint256 platformShares = vault.balanceOf(address(feeRouter));
        uint256 before = usdc.balanceOf(address(feeRouter));
        vm.prank(owner);
        uint256 id = feeRouter.redeemVaultShares(vault, platformShares, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));
        _settle(vault);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        assertTrue(_paid(vault, id), "redeemed");
        assertApproxEqAbs(
            usdc.balanceOf(address(feeRouter)) - before,
            platformShares * withdrawalQuote / vault.PRICE_SCALE(),
            2,
            "worth the shares at the withdrawal price"
        );
        assertEq(vault.balanceOf(address(feeRouter)), 0);
    }

    /// @dev A pushed mark, over or under the oracle, makes the leader pay more shares than at the oracle, never fewer.
    function test_pushedMarkNeverLowersTheFee() public {
        VaultParams memory params = _params(TradingMode.Strict);
        params.maxOrderNotionalBps = 10_000;
        params.maxExposureBps = NO_EXPOSURE_CAP_BPS;
        OpenVault v = _createVault(params);
        _deposit(v, alice, 1000e6);
        _openHypeLong(v, 40e8);
        _nextBlocks(_creditBlocks() + 1);

        uint256 atOracle = _sharesTaken(v);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW * 103 / 100);
        uint256 markUp = _sharesTaken(v);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW * 97 / 100);
        uint256 markDown = _sharesTaken(v);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        emit log_named_uint("shares taken, mark at oracle", atOracle);
        emit log_named_uint("shares taken, mark 3% over (long: down = gap)", markUp);
        emit log_named_uint("shares taken, mark 3% under (long: nav lower)", markDown);
        // Mark over the oracle on a long: `down` is the gap, so `nav - down` is the oracle valuation: on HyperCore
        // (account value = margin + unrealised PnL at the mark, knowledge M2) exactly the shares at the oracle; the
        // simulator's account value rises by less than the gap, hence a few more here. Never fewer.
        assertGe(markUp, atOracle, "mark over the oracle: never fewer shares than at the oracle");
        assertGt(markDown, atOracle, "mark under the oracle: the NAV is lower, more shares");
    }

    function _sharesTaken(OpenVault v) internal returns (uint256 taken) {
        uint256 snapshot = vm.snapshotState();
        uint256 before = v.balanceOf(leader);
        vm.prank(leader);
        v.placeOrder(HYPE_PERP, true, 24.875e8, 4e8, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        taken = before - v.balanceOf(leader);
        vm.revertToState(snapshot);
    }
}
