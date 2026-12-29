// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";

import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../src/OpenVault.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {IOpenVault} from "../src/interfaces/IOpenVault.sol";
import {PlatformTunables, TradingMode} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

/// @notice The platform's trading fee on a strict vault's orders: `tunables().platformTradeFeeBps` of a market order's
///         notional (a resting order's too with `chargeLimitOrders`), sent from the vault's HyperCore account to the
///         platform's (the builder's) in the same call as the order, off the NAV at once; nothing on the vault's own
///         closes for a withdrawal or the stop; the cap; a change reaches existing vaults.
contract PlatformTradeFeeTest is VaultTestBase {
    uint16 internal constant FEE_BPS = 5;
    uint64 internal constant PX = 25e8;
    uint64 internal constant SZ = 4e8;
    /// @dev 4 HYPE at 25 USD = 100 USD; 5 bps of it.
    uint256 internal constant NOTIONAL = 100e6;
    uint256 internal constant FEE = NOTIONAL * FEE_BPS / 10_000;

    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        // The platform's HyperCore account exists (an EOA with perp value, docs/DEPLOY.md): no activation fee is
        // charged to the vault on the first send.
        CoreSimulatorLib.forceAccountActivation(builder);
        _setTradeFee(FEE_BPS, false);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        vault = _createVault(TradingMode.Strict);
        _deposit(vault, alice, 1000e6);
        _nextBlocks(_creditBlocks() + 1);
    }

    function _setTradeFee(uint16 bps, bool limitOrders) internal {
        PlatformTunables memory t = factory.tunables();
        t.platformTradeFeeBps = bps;
        t.chargeLimitOrders = limitOrders;
        vm.prank(owner);
        factory.setTunables(t);
    }

    function _order(uint8 tif, bool reduceOnly, uint128 cloid) internal {
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, SZ, reduceOnly, tif, cloid);
    }

    /// @dev The two actions a fee send is: perp -> spot for `fee`, then a spot send of it to `to`.
    function _classTransfer(uint256 fee) internal pure returns (bytes memory) {
        return _action(HLConstants.USD_CLASS_TRANSFER_ACTION, abi.encode(uint64(fee), false));
    }

    function _spotSend(address to, uint256 fee) internal pure returns (bytes memory) {
        return _action(HLConstants.SPOT_SEND_ACTION, abi.encode(to, uint64(0), uint64(fee * 100)));
    }

    /// @dev Spot sends `vault` sent to `to` in the recorded logs.
    function _sendsTo(Vm.Log[] memory logs, address vault_, address to) internal pure returns (uint256 n) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] != RawAction.selector || address(uint160(uint256(logs[i].topics[1]))) != vault_) {
                continue;
            }
            bytes memory data = abi.decode(logs[i].data, (bytes));
            if (uint8(data[3]) != uint8(HLConstants.SPOT_SEND_ACTION)) continue;
            bytes memory args = new bytes(data.length - 4);
            for (uint256 j = 4; j < data.length; j++) {
                args[j - 4] = data[j];
            }
            (address dest,,) = abi.decode(args, (address, uint64, uint64));
            if (dest == to) n++;
        }
    }

    function test_marketOrder_paysTheFee_sentInTheSameCall() public {
        int256 navBefore = vault.netAssets();
        uint64 builderSpot = hyperCore.readSpotBalance(builder, 0).total;
        vm.expectEmit(true, false, false, true, CORE_WRITER);
        emit RawAction(address(vault), _classTransfer(FEE));
        vm.expectEmit(true, false, false, true, CORE_WRITER);
        emit RawAction(address(vault), _spotSend(builder, FEE));
        vm.expectEmit(true, false, false, true, address(vault));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, NOTIONAL, FEE, builder);
        _order(HLConstants.LIMIT_ORDER_TIF_IOC, false, 0);
        // Off the NAV in this block already, before HyperCore has run the send.
        assertEq(vault.netAssets(), navBefore - int256(FEE), "the fee leaves the NAV at once");
        _nextBlocks(1);
        assertEq(hyperCore.readSpotBalance(builder, 0).total - builderSpot, FEE * 100, "the platform got it");
        // Once the account shows it gone, it is not taken off twice (the position's own PnL aside: price unchanged).
        assertApproxEqAbs(vault.netAssets(), navBefore - int256(FEE), 2, "counted once");
    }

    function test_restingOrders_freeByDefault_chargedWithTheFlag() public {
        vm.recordLogs();
        _order(HLConstants.LIMIT_ORDER_TIF_GTC, false, 1);
        _order(HLConstants.LIMIT_ORDER_TIF_ALO, false, 2);
        assertEq(_sendsTo(vm.getRecordedLogs(), address(vault), builder), 0, "resting orders: no fee");

        _setTradeFee(FEE_BPS, true);
        vm.recordLogs();
        _order(HLConstants.LIMIT_ORDER_TIF_GTC, false, 3);
        _order(HLConstants.LIMIT_ORDER_TIF_ALO, false, 4);
        assertEq(_sendsTo(vm.getRecordedLogs(), address(vault), builder), 2, "with the flag: both charged");
    }

    function test_reduceOnlyMarketOrder_paysTheFee() public {
        _openHypeLong(vault, SZ);
        vm.recordLogs();
        _order(HLConstants.LIMIT_ORDER_TIF_IOC, true, 0);
        assertEq(_sendsTo(vm.getRecordedLogs(), address(vault), builder), 1);
    }

    function test_rateZero_orNoBuilder_sendsNothing() public {
        _setTradeFee(0, true);
        vm.recordLogs();
        _order(HLConstants.LIMIT_ORDER_TIF_IOC, false, 0);
        assertEq(_sendsTo(vm.getRecordedLogs(), address(vault), builder), 0, "rate 0");

        // A vault without a platform builder has nobody to pay.
        vm.prank(owner);
        factory.setBuilder(address(0), 0);
        OpenVault plain = _createVault(TradingMode.Strict);
        _setTradeFee(FEE_BPS, false);
        vm.recordLogs();
        vm.prank(leader);
        plain.placeOrder(HYPE_PERP, true, PX, SZ, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        assertEq(_sendsTo(vm.getRecordedLogs(), address(plain), builder), 0, "no builder: nothing sent");
    }

    /// @notice A change of the tunable reaches a vault created before it, from its next order.
    function test_rateChange_reachesExistingVaults() public {
        _setTradeFee(10, false);
        vm.expectEmit(true, false, false, true, address(vault));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, NOTIONAL, NOTIONAL * 10 / 10_000, builder);
        _order(HLConstants.LIMIT_ORDER_TIF_IOC, false, 0);
    }

    function test_cap_enforcedInSetTunablesAndTheConstructor() public {
        PlatformTunables memory t = factory.tunables();
        t.platformTradeFeeBps = 11;
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "platformTradeFeeBps"));
        factory.setTunables(t);
        t.platformTradeFeeBps = 10;
        vm.prank(owner);
        factory.setTunables(t);
        assertEq(factory.tunables().platformTradeFeeBps, 10);
        assertEq(factory.MAX_PLATFORM_TRADE_FEE_BPS(), 10);
    }

    /// @notice The vault's own closes pay no fee: a withdrawal's closing round and the stop's closes send orders from
    ///         the same account, with no send to the platform.
    function test_closesForAWithdrawalAndTheStop_payNoFee() public {
        _openHypeLong(vault, 20e8);
        _nextBlocks(1);
        uint256 shares = vault.balanceOf(alice);
        vm.recordLogs();
        vm.prank(alice);
        vault.withdraw(shares, 0, new uint32[](0));
        assertEq(_sendsTo(vm.getRecordedLogs(), address(vault), builder), 0, "a withdrawal's closes: no fee");
        _nextBlocks(1);
        vm.recordLogs();
        _stop(vault);
        assertEq(_sendsTo(vm.getRecordedLogs(), address(vault), builder), 0, "the stop's closes: no fee");
    }

    /// @notice An API vault's orders go through the Hyperliquid API, not `placeOrder`: nothing here applies to it.
    function test_agentVault_unaffected() public {
        OpenVault api = _createVault(TradingMode.Agent);
        vm.prank(leader);
        vm.expectRevert(IOpenVault.WrongMode.selector);
        api.placeOrder(HYPE_PERP, true, PX, SZ, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
    }
}
