// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";

import {OpenVault} from "../src/OpenVault.sol";
import {IOpenVault} from "../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

/// @notice Rules-on-chain (strict) vaults at the edges of their checks: price band, size cap, markets, modes.
contract StrictEdgeCasesTest is VaultTestBase {
    /// @dev HYPE at 25 USD in CoreWriter units (1e8 × human); band 1% → 24.75 .. 25.25; NAV 999 → cap 499.5 USD.
    uint64 internal constant PX = 25e8;
    uint64 internal constant LOW = 2475e6;
    uint64 internal constant HIGH = 2525e6;

    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        vault = _createVault(TradingMode.Strict);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
    }

    function _place(uint64 px, uint64 sz, bool reduceOnly, uint8 tif) internal {
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, px, sz, reduceOnly, tif, 0);
    }

    // --- price band ---------------------------------------------------------------------------------------------

    function test_band_edgesAreInclusive() public {
        _place(LOW, 1e8, false, 3);
        _place(HIGH, 1e8, false, 3);
    }

    function test_band_oneUnitOutsideIsRefused() public {
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.PriceOutOfBand.selector, HIGH + 1, uint256(PX)));
        vault.placeOrder(HYPE_PERP, true, HIGH + 1, 1e8, false, 3, 0);
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.PriceOutOfBand.selector, LOW - 1, uint256(PX)));
        vault.placeOrder(HYPE_PERP, false, LOW - 1, 1e8, false, 3, 0);
    }

    function test_band_appliesToReduceOnlyToo() public {
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.PriceOutOfBand.selector, HIGH * 2, uint256(PX)));
        vault.placeOrder(HYPE_PERP, false, HIGH * 2, 1e8, true, 3, 0);
    }

    function test_band_noOraclePriceRefusesEverything() public {
        _mockOraclePx(HYPE_PERP, 0);
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.PriceOutOfBand.selector, PX, uint256(0)));
        vault.placeOrder(HYPE_PERP, true, PX, 1e8, false, 3, 0);
    }

    // --- size cap -----------------------------------------------------------------------------------------------

    function test_cap_exactlyAtTheCapPasses() public {
        // 19.98 HYPE × 25 = 499.5 USD = 50% of 999.
        _place(PX, 1998e6, false, 3);
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.OrderTooLarge.selector, 499.75e6, 499.5e6));
        vault.placeOrder(HYPE_PERP, true, PX, 1999e6, false, 3, 0);
    }

    function test_cap_followsTheVaultsValue() public {
        _setPerpBalance(vault, 500e6); // the vault lost half: cap 250 USD
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.OrderTooLarge.selector, 300e6, 250e6));
        vault.placeOrder(HYPE_PERP, true, PX, 12e8, false, 3, 0);
    }

    function test_cap_insolventVaultCannotOpen() public {
        _setPerpBalance(vault, 0);
        vm.prank(leader);
        vm.expectRevert();
        vault.placeOrder(HYPE_PERP, true, PX, 1e8, false, 3, 0);
    }

    function test_cap_reduceOnlyIsNotCapped() public {
        _place(PX, 100e8, true, 3); // 2,500 USD, reduce-only: can only close
    }

    /// @dev Documents the current rule: the cap is per order, so several orders together can exceed it.
    function test_cap_isPerOrderNotPerPosition() public {
        _place(PX, 1998e6, false, 3);
        _place(PX, 1998e6, false, 3);
        _place(PX, 1998e6, false, 3); // 3 × 499.5 USD in one block
    }

    // --- markets, modes, roles ----------------------------------------------------------------------------------

    function test_unlistedMarketIsRefusedEvenReduceOnly() public {
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.MarketNotAllowed.selector, uint32(0)));
        vault.placeOrder(0, false, PX, 1e8, true, 3, 0);
    }

    function test_onlyTheLeaderPlacesOrders() public {
        vm.prank(alice);
        vm.expectRevert(IOpenVault.NotLeader.selector);
        vault.placeOrder(HYPE_PERP, true, PX, 1e8, false, 3, 0);
    }

    function test_stoppedVaultTakesNoOrdersButCanCancel() public {
        vm.prank(leader);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        vm.prank(leader);
        vm.expectRevert(IOpenVault.EmergencyActive.selector);
        vault.placeOrder(HYPE_PERP, true, PX, 1e8, false, 3, 0);
        vm.prank(leader);
        vault.cancelOrder(HYPE_PERP, 7);
    }

    /// @dev Documents the current rule: resting orders (Gtc/Alo) are accepted; the band is checked only when placed.
    function test_restingOrdersAreAccepted() public {
        vm.startPrank(leader);
        vault.placeOrder(HYPE_PERP, true, LOW, 1e8, false, 2, 1);
        vault.placeOrder(HYPE_PERP, true, LOW, 1e8, false, 1, 2);
        // A resting order that may open needs a client id of its own (the exposure cap releases it by that id).
        vm.expectRevert(IOpenVault.CloidRequired.selector);
        vault.placeOrder(HYPE_PERP, true, LOW, 1e8, false, 1, 2);
        vm.stopPrank();
    }

    // --- property ----------------------------------------------------------------------------------------------

    /// @notice An opening order goes through exactly when its price is inside the band and its notional within the cap.
    function testFuzz_orderAcceptedIffInBandAndUnderCap(uint64 px, uint64 sz) public {
        px = uint64(bound(px, 1e8, 50e8));
        sz = uint64(bound(sz, 1, 1000e8));
        bool inBand = px >= LOW && px <= HIGH;
        bool underCap = uint256(sz) * px / 1e10 <= 499.5e6;
        vm.prank(leader);
        (bool ok,) = address(vault).call(abi.encodeCall(vault.placeOrder, (HYPE_PERP, true, px, sz, false, 3, 0)));
        assertEq(ok, inBand && underCap);
    }
}
