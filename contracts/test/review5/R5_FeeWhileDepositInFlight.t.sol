// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Vm} from "forge-std/Vm.sol";

import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {PlatformTunables, TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 5, finding 1b (fixed: the fee is paid in shares). `_inFlight` rests on "no USDC leaves HyperCore
///         while some is on its way in" (OpenVaultBase): `withdrawFromCore` and `_requestFunds` both wait. The trading
///         fee's send did not. So a fee sent in a deposit's block landed with the deposit, the account rose by less
///         than the deposit, and `_inFlight` kept the deposit counted for the whole `coreCreditBlocks` window while
///         the account already held it: every order in the window was sized against a NAV up by the deposit and every
///         fee's burn was priced at it, so the leader burnt fewer shares than the fee was worth and the other holders
///         carried the rest.
///
///         Now nothing leaves HyperCore for a fee: the deposit shows landed in the next block, the NAV `placeOrder`
///         reads is the account's worth, deposits and withdrawals go through, the order cap is read off the true NAV,
///         and the fee's shares are worth the fee at the true price. Alice's value is the same to the unit.
contract R5_FeeWhileDepositInFlightTest is VaultTestBase {
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        CoreSimulatorLib.forceAccountActivation(builder);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        PlatformTunables memory t = factory.tunables();
        t.platformTradeFeeBps = 10;
        vm.prank(owner);
        factory.setTunables(t);
        VaultParams memory params = _params(TradingMode.Strict);
        params.maxOrderNotionalBps = 10_000;
        vault = _createVault(params);
        _deposit(vault, alice, 1000e6);
        _nextBlocks(_creditBlocks() + 1);
    }

    function _feeOrder() internal returns (uint256 gasUsed) {
        vm.prank(leader);
        uint256 g = gasleft();
        vault.placeOrder(HYPE_PERP, true, 24.875e8, type(uint64).max, true, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        gasUsed = g - gasleft();
    }

    function _value(address holder) internal view returns (uint256) {
        return vault.balanceOf(holder) * vault.sharePrice() / vault.PRICE_SCALE();
    }

    function test_fixed_feeInTheDepositsBlock_depositLands_feePricedOnTheTrueNav() public {
        uint256 nav0 = uint256(vault.netAssets()); // about 2000: the seed and Alice's 1000
        uint256 price0 = vault.sharePrice();
        uint256 aliceValue0 = _value(alice);

        // Block N: the leader deposits as much as the vault holds (on its way to HyperCore) and sends one fee order.
        _fund(leader, nav0);
        vm.prank(leader);
        vault.deposit(nav0, type(uint256).max);
        uint256 gasUsed = _feeOrder();
        emit log_named_uint("placeOrder gas with the fee", gasUsed);
        assertLt(gasUsed, 1_200_000, "in the simulator about 1M: a few per 3M small block, about 30 per 30M big block");
        assertEq(vault.sharePrice(), price0, "the fee moved no price in its block");

        // Block N+1: the deposit landed and nothing left with it: the account is up by all of it, so the deposit is
        // no longer in flight and the NAV is the account's worth.
        _nextBlocks(1);
        uint256 reported = uint256(vault.netAssets());
        uint256 trueNav = _trueNav();
        assertApproxEqAbs(reported, trueNav, 2, "the NAV placeOrder reads is the vault's real worth");

        // Deposits and withdrawals go through (nothing reads as unseen)...
        vm.prank(alice);
        uint256 id = vault.withdraw(20e18, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));
        assertGt(vault.withdrawal(id).assets, 0, "Alice's withdrawal is quoted and accepted");

        // ...and the next fee is priced on the true NAV: the order cap is the vault's real worth, the shares moved
        // are worth the fee at the true price, and Alice carries nothing.
        _feeOnTheTrueNav();

        // Past the window Alice's price is where it started.
        _nextBlocks(_creditBlocks() + 1);
        assertGe(vault.sharePrice() + 1, price0, "Alice's price did not fall");
        assertGe(_value(alice) + vault.withdrawal(id).assets + 2, aliceValue0, "Alice is whole, her withdrawal counted");
    }

    /// @dev One fee order with the deposit landed: the cap and the fee's shares are read off the vault's real worth.
    function _feeOnTheTrueNav() internal {
        uint256 supplyBefore = vault.totalSupply();
        uint256 leaderBefore = vault.balanceOf(leader);
        uint256 aliceBefore = _value(alice);
        uint256 navBefore = uint256(vault.netAssets());
        vm.recordLogs();
        _feeOrder();
        (uint256 notional, uint256 fee) = _feeEvent(vm.getRecordedLogs());
        assertApproxEqAbs(notional, _trueNav(), 2, "the order cap (100% of the NAV here) is the vault's real worth");
        assertEq(uint256(vault.netAssets()), navBefore, "the fee left the NAV where it was");
        assertEq(vault.totalSupply(), supplyBefore, "and the supply");
        uint256 moved = leaderBefore - vault.balanceOf(leader);
        uint256 movedWorth =
            Math.mulDiv(moved, Math.mulDiv(_trueNav(), vault.PRICE_SCALE(), supplyBefore), vault.PRICE_SCALE());
        assertGe(movedWorth + 2, fee, "the leader's shares moved are worth the fee at the true price");
        assertLe(movedWorth, fee + 2, "and no more than a unit over");
        assertEq(_value(alice), aliceBefore, "paid by the other holders: 0");
        emit log_named_uint("fee charged", fee);
        emit log_named_uint("leader's shares moved, worth at the true price", movedWorth);
    }

    /// @dev The notional and fee of the PlatformTradeFeePaid event in `logs`.
    function _feeEvent(Vm.Log[] memory logs) internal pure returns (uint256 notional, uint256 fee) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == IOpenVault.PlatformTradeFeePaid.selector) {
                (notional, fee,,) = abi.decode(logs[i].data, (uint256, uint256, address, uint256));
            }
        }
    }

    /// @dev The account's worth plus HyperEVM cash, with nothing counted twice: what the shares are really worth.
    function _trueNav() internal returns (uint256) {
        uint256 core = uint256(hyperCore.readSpotBalance(address(vault), 0).total) / 100
            + hyperCore.readWithdrawable(address(vault)).withdrawable;
        return core + usdc.balanceOf(address(vault)) - vault.totalOwed();
    }
}
