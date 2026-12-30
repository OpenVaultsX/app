// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {PlatformTunables, TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @title H-1 regression: an unsized order takes nothing from a depositor
/// @notice Audit finding H-1 (commit 066aded): the platform trade fee was charged on every strict order when sent,
///         filled or not, as FeeRouter shares minted against the NAV. A reduce-only perp order is not sized against
///         the NAV, so one order with a notional of about NAV / fee minted almost the whole vault to the FeeRouter.
///         The first fix removed the fee. The fee came back with the referral codes (sent from the HyperCore account
///         to the platform's, `CoreOrders.platformTradeFee`) with the same hole: these tests, run at a fee of 0 then,
///         passed without noticing. Then the fee was capped at the order cap, still charged from every holder.
///
///         Fix: the fee is the leader's alone. It is charged on at most the order cap (`maxOrderNotionalBps` of the
///         NAV), the bound every sized order passes, × the leader's share of the vault (their shares / supply), and
///         the leader's shares worth it move to the FeeRouter at the withdrawal price in the same call (review 5;
///         burnt against a USDC send before): nothing is minted, nothing leaves the vault, the supply and the other
///         holders' price do not move, whatever the order's size.
///
///         These tests send the auditor's orders unchanged and check that the FeeRouter gets exactly the leader's
///         shares worth the fee, only the leader's shares move, and no depositor loses a unit.
contract H1TradeFeeUnsizedOrderTest is VaultTestBase {
    /// @dev 0.8% under the 25 USD oracle: inside the 1% price band, never fills a buy.
    uint64 internal constant PX = 24.8e8;
    uint16 internal constant FEE_BPS = 10;

    address internal browserKey = makeAddr("browserKey");

    function setUp() public override {
        super.setUp();
        CoreSimulatorLib.forceAccountActivation(builder);
        PlatformTunables memory t = factory.tunables();
        t.platformTradeFeeBps = FEE_BPS;
        vm.prank(owner);
        factory.setTunables(t);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
    }

    function _value(OpenVault vault, address holder) internal view returns (uint256) {
        return vault.balanceOf(holder) * vault.sharePrice() / vault.PRICE_SCALE();
    }

    /// @dev The most one order may take off the NAV: the leader's share of the fee rate on the order cap.
    function _bound(OpenVault vault) internal view returns (uint256) {
        uint256 capFee = uint256(vault.netAssets()) * vault.maxOrderNotionalBps() / 10_000 * FEE_BPS / 10_000;
        return Math.mulDiv(capFee, vault.balanceOf(leader), vault.totalSupply());
    }

    /// @dev What the next order charged on `notional` costs and burns.
    function _quote(OpenVault vault, uint256 notional) internal view returns (uint256 fee, uint256 burnt) {
        uint256 supply = vault.totalSupply();
        fee = Math.mulDiv(notional * FEE_BPS, vault.balanceOf(leader), 10_000 * supply);
        burnt = fee == 0 ? 0 : Math.mulDiv(fee, supply, uint256(vault.netAssets()), Math.Rounding.Ceil);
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
        _nextBlocks(_creditBlocks() + 1);
    }

    /// @notice The old 10 bps order, sent with the browser trading key: about 1,000 x the NAV, reduce-only. It is
    ///         accepted (reduce-only perp orders are not sized) and charged on the order cap, 40.5 USDC, of which the
    ///         leader pays their 1.23% share (about 0.50 USDC) from their own shares, not on its notional (80,998
    ///         USDC: the whole vault). Alice and Bob lose nothing. The same order without the reduce-only flag is
    ///         still refused by the 50% order cap.
    function test_fixed_unsizedReduceOnlyOrder_onlyTheLeaderPays() public {
        OpenVault vault = _strictVault();
        vm.prank(leader);
        vault.setTrader(browserKey, uint64(block.timestamp + 179 days));

        Snap memory s0 = _snap(vault);
        assertApproxEqAbs(s0.alice, 50_000e6, 1e6);
        assertApproxEqAbs(s0.bob, 30_000e6, 1e6);

        (uint64 sz, uint256 nav) = _hugeSize(vault, 1000);
        assertApproxEqAbs(nav, 80_999e6, 1e6);
        uint256 bound = _bound(vault);
        assertApproxEqAbs(bound, 0.5e6, 0.01e6, "1.23% of 10 bps of 50% of the NAV");
        (uint256 fee, uint256 burnt) = _quote(vault, nav * 5000 / 10_000);
        assertEq(fee, bound);

        vm.expectRevert(
            abi.encodeWithSelector(IOpenVault.OrderTooLarge.selector, uint256(sz) * PX / 1e10, nav * 5000 / 10_000)
        );
        vm.prank(browserKey);
        vault.placeOrder(HYPE_PERP, true, PX, sz, false, 3, 1);

        vm.expectEmit(true, false, false, true, address(vault));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, nav * 5000 / 10_000, fee, address(feeRouter), burnt);
        vm.prank(browserKey);
        vault.placeOrder(HYPE_PERP, true, PX, sz, true, 3, 1);
        assertEq(uint256(vault.netAssets()), nav, "the NAV is the same: the fee moved shares, not money");
        _nextBlocks(2);

        Snap memory s1 = _snap(vault);
        assertEq(vault.balanceOf(address(feeRouter)), burnt, "the FeeRouter holds the leader's shares worth the fee");
        assertEq(s1.supply, s0.supply, "the supply is the same: nothing minted, nothing burnt");
        assertEq(s1.leaderShares, s0.leaderShares - burnt, "all of them the leader's");
        assertEq(uint256(vault.netAssets()), nav, "the NAV is the same later too");
        assertEq(s1.price, s0.price, "the share price is the same to the wei");
        assertEq(s1.alice, s0.alice, "Alice: nothing");
        assertEq(s1.bob, s0.bob, "Bob: nothing");
        assertGe(s0.leader - s1.leader, bound, "the leader: the fee");
        assertLe(s0.leader - s1.leader, bound + 2, "and no more than the rounding");
        assertEq(usdc.balanceOf(address(feeRouter)), 0, "no USDC to the FeeRouter: it holds shares");
    }

    struct Snap {
        uint256 price;
        uint256 supply;
        uint256 leaderShares;
        uint256 alice;
        uint256 bob;
        uint256 leader;
    }

    function _snap(OpenVault vault) internal view returns (Snap memory s) {
        s.price = vault.sharePrice();
        s.supply = vault.totalSupply();
        s.leaderShares = vault.balanceOf(leader);
        s.alice = _value(vault, alice);
        s.bob = _value(vault, bob);
        s.leader = _value(vault, leader);
    }

    /// @notice The old 1 bp route: the leader takes his own stake out first, then sends a reduce-only order of about
    ///         10,000 x the NAV himself. With no shares his share of the fee is 0: the order goes out (closing is
    ///         never blocked), nothing is sent and nobody loses a unit.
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
        assertEq(_bound(vault), 0, "no stake: no fee");
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, sz, true, 3, 1);
        assertEq(uint256(vault.netAssets()), nav, "nothing taken");
        _nextBlocks(2);

        assertEq(vault.balanceOf(address(feeRouter)), 0, "nothing minted to the FeeRouter");
        assertEq(vault.totalSupply(), supply, "share supply unchanged");
        assertGe(_value(vault, alice), aliceBefore, "Alice: nothing");
        assertGe(_value(vault, bob), bobBefore, "Bob: nothing");
    }

    /// @notice After the same order the share price has not moved, so no drawdown can be sighted; when the leader
    ///         stops the vault, the distribution pays Alice and Bob all of theirs and the FeeRouter the fee's worth
    ///         (the shares the leader paid), out of the leader's part.
    function test_fixed_stopAfterOrderPaysHoldersEverything() public {
        OpenVault vault = _strictVault();
        (uint64 sz,) = _hugeSize(vault, 1000);
        uint256 price = vault.sharePrice();
        uint256 fee = _bound(vault);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, sz, true, 3, 1);
        _nextBlocks(2);
        assertGe(vault.sharePrice(), price, "price: not down");

        vm.prank(keeper);
        vm.expectRevert(IOpenVault.EmergencyConditionNotMet.selector);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));

        uint256 aliceUsdc = usdc.balanceOf(alice);
        uint256 bobUsdc = usdc.balanceOf(bob);
        uint256 aliceValue = _value(vault, alice);
        uint256 bobValue = _value(vault, bob);
        _stop(vault);
        _distributeAll(vault, 10);

        assertApproxEqAbs(usdc.balanceOf(address(feeRouter)), fee, 2, "the FeeRouter is paid the fee's worth, no more");
        assertGe(usdc.balanceOf(alice) - aliceUsdc + 2, aliceValue, "Alice is paid all of hers");
        assertGe(usdc.balanceOf(bob) - bobUsdc + 2, bobValue, "Bob is paid all of his");
        assertApproxEqAbs(usdc.balanceOf(alice) - aliceUsdc, 50_000e6, 1e6, "Alice: her 50,000");
        assertApproxEqAbs(usdc.balanceOf(bob) - bobUsdc, 30_000e6, 1e6, "Bob: his 30,000");
    }

    /// @notice The slower path: 250 post-only orders at a 100% order cap, none of which fills. Resting orders pay no
    ///         fee: Alice's value does not move by a single unit, nor does the supply.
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

        assertEq(_value(vault, alice), before, "Alice's 50,000 untouched after 250 unfilled resting orders");
        assertEq(vault.totalSupply(), supply, "share supply unchanged");
        assertEq(vault.balanceOf(address(feeRouter)), 0, "nothing minted to the FeeRouter");
    }

    /// @notice The fee is a factory tunable with a hard cap of 10 bps; the vault keeps no rate of its own, and nothing
    ///         is ever minted for it.
    function test_fixed_feeIsACappedTunable_noVaultRate() public {
        OpenVault vault = _createVault(TradingMode.Strict);
        assertEq(factory.MAX_PLATFORM_TRADE_FEE_BPS(), 10);
        (bool setOk,) = address(factory).call(abi.encodeWithSignature("setPlatformTradeFee(uint16)", uint16(10)));
        assertFalse(setOk, "no setPlatformTradeFee on the factory");
        (bool readOk,) = address(vault).call(abi.encodeWithSignature("platformTradeFeeBps()"));
        assertFalse(readOk, "no platformTradeFeeBps on the vault");
    }
}
