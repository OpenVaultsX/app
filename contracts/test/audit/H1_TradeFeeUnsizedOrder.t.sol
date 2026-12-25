// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @title H-1 regression: an unsized order no longer mints anything to the FeeRouter
/// @notice Audit finding H-1 (commit 066aded): the platform trade fee was charged on every strict order when sent,
///         filled or not, as FeeRouter shares minted against the NAV. A reduce-only perp order is not sized against
///         the NAV, so one order with a notional of about NAV / fee minted almost the whole vault to the FeeRouter.
///
///         Fix: the platform trade fee is gone (no `setPlatformTradeFee`, no `platformTradeFeeBps`, no
///         `TradeFeeTaken`). A reduce-only perp order is still not sized, and HyperCore rejects one with no position,
///         but nothing is minted on HyperEVM when it is sent.
///
///         These tests send the auditor's orders unchanged and check that the FeeRouter gets no shares, the supply
///         does not move and every holder keeps exactly what their shares were worth.
contract H1TradeFeeUnsizedOrderTest is VaultTestBase {
    /// @dev 0.8% under the 25 USD oracle: inside the 1% price band, never fills a buy.
    uint64 internal constant PX = 24.8e8;

    address internal browserKey = makeAddr("browserKey");

    function setUp() public override {
        super.setUp();
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
    }

    function _value(OpenVault vault, address holder) internal view returns (uint256) {
        return vault.balanceOf(holder) * vault.sharePrice() / vault.PRICE_SCALE();
    }

    /// @dev Order size (1e8 * HYPE) whose notional is `times` x the NAV less 1 USDC: the size whose old trade fee at
    ///      10_000 / `times` bps was the whole NAV less 1 USDC.
    function _hugeSize(OpenVault vault, uint256 times) internal view returns (uint64 sz, uint256 nav) {
        nav = uint256(vault.netAssets());
        uint256 raw = (nav - 1e6) * times * 1e10 / PX;
        assertLt(raw, type(uint64).max, "fits the order size field");
        sz = uint64(raw);
    }

    /// @dev Strict vault with Alice 50,000 and Bob 30,000 deposited (NAV about 80,999).
    function _strictVault() internal returns (OpenVault vault) {
        vault = _createVault(TradingMode.Strict);
        assertTrue(factory.isVault(address(vault)));
        _deposit(vault, alice, 50_000e6);
        _deposit(vault, bob, 30_000e6);
    }

    /// @notice The old 10 bps order, sent with the browser trading key: about 1,000 x the NAV, reduce-only. It is
    ///         accepted (reduce-only perp orders are not sized) but mints nothing; the share supply, the NAV and both
    ///         holders' values stay exactly as they were. The same order without the reduce-only flag is still refused
    ///         by the 50% order cap.
    function test_fixed_unsizedReduceOnlyOrderMintsNothing() public {
        OpenVault vault = _strictVault();
        vm.prank(leader);
        vault.setTrader(browserKey, uint64(block.timestamp + 179 days));

        uint256 aliceBefore = _value(vault, alice);
        uint256 bobBefore = _value(vault, bob);
        uint256 supply = vault.totalSupply();
        assertApproxEqAbs(aliceBefore, 50_000e6, 1e6);
        assertApproxEqAbs(bobBefore, 30_000e6, 1e6);

        (uint64 sz, uint256 nav) = _hugeSize(vault, 1000);
        assertApproxEqAbs(nav, 80_999e6, 1e6);

        vm.expectRevert(
            abi.encodeWithSelector(IOpenVault.OrderTooLarge.selector, uint256(sz) * PX / 1e10, nav * 5000 / 10_000)
        );
        vm.prank(browserKey);
        vault.placeOrder(HYPE_PERP, true, PX, sz, false, 3, 1);

        vm.prank(browserKey);
        vault.placeOrder(HYPE_PERP, true, PX, sz, true, 3, 1);
        _nextBlocks(2);

        assertEq(vault.balanceOf(address(feeRouter)), 0, "nothing minted to the FeeRouter");
        assertEq(vault.totalSupply(), supply, "share supply unchanged");
        assertEq(uint256(vault.netAssets()), nav, "NAV unchanged");
        assertEq(_value(vault, alice), aliceBefore, "Alice keeps all of her 50,000");
        assertEq(_value(vault, bob), bobBefore, "Bob keeps all of his 30,000");
        assertEq(usdc.balanceOf(address(feeRouter)), 0, "no USDC to the FeeRouter either");
    }

    /// @notice The old 1 bp route: the leader takes his own stake out first, then sends a reduce-only order of about
    ///         10,000 x the NAV himself. The depositors keep everything.
    function test_fixed_leaderExitsFirstThenOrderTakesNothing() public {
        OpenVault vault = _strictVault();

        uint256 leaderUsdcBefore = usdc.balanceOf(leader);
        uint256 leaderStake = _value(vault, leader);
        uint256 id = _withdraw(vault, leader, vault.balanceOf(leader));
        assertTrue(_paid(vault, id), "leader's exit paid");
        assertEq(vault.balanceOf(leader), 0, "leader holds no shares");
        assertApproxEqAbs(usdc.balanceOf(leader) - leaderUsdcBefore, leaderStake, 1e6, "leader got his stake back");

        uint256 aliceBefore = _value(vault, alice);
        uint256 bobBefore = _value(vault, bob);
        uint256 supply = vault.totalSupply();
        (uint64 sz, uint256 nav) = _hugeSize(vault, 10_000);
        assertApproxEqAbs(nav, 80_000e6, 1e6);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, sz, true, 3, 1);
        _nextBlocks(2);

        assertEq(vault.balanceOf(address(feeRouter)), 0, "nothing minted to the FeeRouter");
        assertEq(vault.totalSupply(), supply, "share supply unchanged");
        assertEq(uint256(vault.netAssets()), nav, "NAV unchanged");
        assertEq(_value(vault, alice), aliceBefore, "Alice keeps all of her 50,000");
        assertEq(_value(vault, bob), bobBefore, "Bob keeps all of his 30,000");
    }

    /// @notice After the same order the share price has not fallen, so no drawdown can be sighted; when the leader
    ///         stops the vault, the distribution pays Alice and Bob in full and the FeeRouter nothing.
    function test_fixed_stopAfterOrderPaysHoldersInFull() public {
        OpenVault vault = _strictVault();
        (uint64 sz,) = _hugeSize(vault, 1000);
        uint256 price = vault.sharePrice();
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, sz, true, 3, 1);
        _nextBlocks(2);
        assertEq(vault.sharePrice(), price, "share price unchanged");

        vm.prank(keeper);
        vm.expectRevert(IOpenVault.EmergencyConditionNotMet.selector);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));

        uint256 aliceUsdc = usdc.balanceOf(alice);
        uint256 bobUsdc = usdc.balanceOf(bob);
        _stop(vault);
        _distributeAll(vault, 10);

        assertEq(usdc.balanceOf(address(feeRouter)), 0, "the FeeRouter is paid nothing");
        assertApproxEqAbs(usdc.balanceOf(alice) - aliceUsdc, 50_000e6, 3e6, "Alice is paid her 50,000");
        assertApproxEqAbs(usdc.balanceOf(bob) - bobUsdc, 30_000e6, 2e6, "Bob is paid his 30,000");
    }

    /// @notice The slower path: 250 post-only orders at a 100% order cap, none of which fills. Before the fix they
    ///         took Alice's 50,000 to 38,944.91; now her value does not move by a single unit.
    function test_fixed_sizedOrdersThatNeverFillTakeNothing() public {
        VaultParams memory params = _params(TradingMode.Strict);
        params.maxOrderNotionalBps = 10_000;
        OpenVault vault = _createVault(params);
        _deposit(vault, alice, 50_000e6);
        uint256 before = _value(vault, alice);
        uint256 supply = vault.totalSupply();

        for (uint256 i = 0; i < 250; i++) {
            uint256 notional = uint256(vault.netAssets()) * 9990 / 10_000;
            vm.startPrank(leader);
            vault.placeOrder(HYPE_PERP, true, PX, uint64(notional * 1e10 / PX), false, 1, uint128(i + 1));
            // A resting opening order counts against the exposure cap until cancelled. (Was cancelled in the same
            // block: since the exposure-release rule a cancel releases only an order PRUNE_FLOOR_BLOCKS and 30 s old.)
            vm.roll(block.number + vault.PRUNE_FLOOR_BLOCKS());
            vm.warp(block.timestamp + vault.CANCEL_RELEASE_SECONDS());
            vault.cancelOrder(HYPE_PERP, uint128(i + 1));
            vm.stopPrank();
        }
        _nextBlocks(2);

        assertEq(_value(vault, alice), before, "Alice's 50,000 untouched after 250 unfilled orders");
        assertEq(vault.totalSupply(), supply, "share supply unchanged");
        assertEq(vault.balanceOf(address(feeRouter)), 0, "nothing minted to the FeeRouter");
    }

    /// @notice The fee's setter and its stored rate are gone from the factory and the vault: an owner cannot turn it
    ///         back on for new vaults.
    function test_fixed_tradeFeeSetterAndRateRemoved() public {
        OpenVault vault = _createVault(TradingMode.Strict);
        vm.prank(owner);
        (bool setOk,) = address(factory).call(abi.encodeWithSignature("setPlatformTradeFee(uint16)", uint16(10)));
        assertFalse(setOk, "no setPlatformTradeFee on the factory");
        (bool readOk,) = address(vault).call(abi.encodeWithSignature("platformTradeFeeBps()"));
        assertFalse(readOk, "no platformTradeFeeBps on the vault");
    }
}
