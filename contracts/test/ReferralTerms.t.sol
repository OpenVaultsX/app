// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Vm} from "forge-std/Vm.sol";

import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../src/OpenVault.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {IOpenVault} from "../src/interfaces/IOpenVault.sol";
import {IReferralRouter} from "../src/interfaces/IReferralRouter.sol";
import {PRICE_SCALE} from "../src/types/Constants.sol";
import {PlatformTunables, ReferralShares, TradingMode, VaultParams} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

/// @notice The router's terms: a binding lasts `referralDuration` (then the platform keeps its whole part again and a
///         new code may bind; while active a later code changes nothing), a referred depositor pays no platform entry
///         fee for `refereeDiscount` (the referrer earns nothing on the waived fee; the leader's entry fee is
///         unchanged), the leader referrer's binding at creation sets the vault's `leaderReferrerUntil`, and the
///         leader referrer's share of a strict vault's trading fee goes to them on HyperCore only while their account
///         exists.
contract ReferralTermsTest is VaultTestBase {
    uint32 internal constant ENTRY_FEE_PPM = 1000; // 0.1%
    uint32 internal constant DISCOUNT = 30 days;
    bytes32 internal constant LEADER_CODE = bytes32("leader-friend");
    bytes32 internal constant DEPOSITOR_CODE = bytes32("alice-friend");

    address internal leaderRef = makeAddr("leaderRef");
    address internal aliceRef = makeAddr("aliceRef");

    function setUp() public override {
        super.setUp();
        vm.prank(owner);
        factory.setPlatformEntryFee(ENTRY_FEE_PPM);
        vm.prank(leaderRef);
        referralRouter.register("leader-friend");
        vm.prank(aliceRef);
        referralRouter.register("alice-friend");
    }

    function _terms(uint32 duration, uint32 discount) internal {
        vm.prank(owner);
        referralRouter.setReferralTerms(duration, discount);
    }

    function _referredVault(TradingMode mode) internal returns (OpenVault vault) {
        vm.prank(leader);
        vault = OpenVault(payable(factory.createVault{value: CREATION_FEE}(_params(mode), SEED, LEADER_CODE)));
        _nextBlocks(1);
        _start(vault);
        _approveVault(vault, alice);
        _approveVault(vault, bob);
        _nextBlocks(2);
    }

    function _fee(uint256 assets) internal pure returns (uint256) {
        return assets * ENTRY_FEE_PPM / 1_000_000;
    }

    /// @dev `Deposited.assets` (after the platform fee) and `price` of `user`'s deposit in the recorded logs.
    function _deposited(Vm.Log[] memory logs, address user) internal pure returns (uint256 net, uint256 price) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] != IOpenVault.Deposited.selector) continue;
            if (address(uint160(uint256(logs[i].topics[1]))) != user) continue;
            (net,, price) = abi.decode(logs[i].data, (uint256, uint256, uint256));
        }
    }

    /*//////////////////////////////////////////////////////////////
                                 Terms
    //////////////////////////////////////////////////////////////*/

    function test_terms_boundsAndOwnerOnly() public {
        assertEq(referralRouter.referralDuration(), REFERRAL_DURATION);
        assertEq(referralRouter.refereeDiscount(), REFEREE_DISCOUNT);
        vm.prank(alice);
        vm.expectRevert();
        referralRouter.setReferralTerms(10 days, 0);
        vm.startPrank(owner);
        vm.expectRevert(IReferralRouter.InvalidTerms.selector);
        referralRouter.setReferralTerms(1 days - 1, 0);
        vm.expectRevert(IReferralRouter.InvalidTerms.selector);
        referralRouter.setReferralTerms(1825 days + 1, 0);
        vm.expectRevert(IReferralRouter.InvalidTerms.selector);
        referralRouter.setReferralTerms(10 days, 365 days + 1);
        vm.expectEmit(false, false, false, true, address(referralRouter));
        emit IReferralRouter.ReferralTermsSet(10 days, 2 days);
        referralRouter.setReferralTerms(10 days, 2 days);
        vm.stopPrank();
        assertEq(referralRouter.referralDuration(), 10 days);
        assertEq(referralRouter.refereeDiscount(), 2 days);
    }

    /*//////////////////////////////////////////////////////////////
                                 Expiry
    //////////////////////////////////////////////////////////////*/

    function test_binding_runsOut_thenPlatformKeepsAll_andANewCodeBinds() public {
        OpenVault vault = _createVault(TradingMode.Agent);
        vm.prank(alice);
        vault.deposit(1000e6, type(uint256).max, DEPOSITOR_CODE);
        uint64 since = uint64(block.timestamp);
        (address ref, uint64 until, uint64 discountUntil) = referralRouter.referralOf(alice);
        assertEq(ref, aliceRef);
        assertEq(until, since + REFERRAL_DURATION);
        assertEq(discountUntil, 0, "discount off in the base");
        assertEq(referralRouter.usdcBalance(aliceRef), _fee(1000e6) * REFERRAL_ENTRY_SHARE_BPS / 10_000);

        // A later code changes nothing while the binding is active.
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(alice);
        vault.deposit(100e6, type(uint256).max, LEADER_CODE);
        assertEq(referralRouter.referrerOf(alice), aliceRef, "the active binding stays");

        // Just before the end it still earns; from the end the platform keeps the whole fee. (Blocks also move the
        // clock a second each, so the wait comes before the warp.)
        _nextBlocks(_creditBlocks() + 1);
        vm.warp(since + REFERRAL_DURATION - 1);
        uint256 refBefore = referralRouter.usdcBalance(aliceRef);
        _deposit(vault, alice, 1000e6);
        assertEq(referralRouter.usdcBalance(aliceRef) - refBefore, _fee(1000e6) * REFERRAL_ENTRY_SHARE_BPS / 10_000);
        _nextBlocks(_creditBlocks() + 1);
        vm.warp(since + REFERRAL_DURATION);
        assertEq(referralRouter.referrerOf(alice), address(0), "expired");
        (ref, until, discountUntil) = referralRouter.referralOf(alice);
        assertEq(ref, address(0));
        assertEq(until, 0);
        uint256 treasuryBefore = usdc.balanceOf(address(feeRouter));
        refBefore = referralRouter.usdcBalance(aliceRef);
        _deposit(vault, alice, 1000e6);
        assertEq(usdc.balanceOf(address(feeRouter)) - treasuryBefore, _fee(1000e6), "whole fee to the platform");
        assertEq(referralRouter.usdcBalance(aliceRef), refBefore);

        // Once expired, a new code binds again for a fresh period (here the leader's code: a new referrer).
        _nextBlocks(_creditBlocks() + 1);
        vm.expectEmit(true, true, false, true, address(referralRouter));
        emit IReferralRouter.ReferrerSet(
            alice, leaderRef, LEADER_CODE, address(vault), uint64(block.timestamp + REFERRAL_DURATION)
        );
        vm.prank(alice);
        vault.deposit(1000e6, type(uint256).max, LEADER_CODE);
        assertEq(referralRouter.referrerOf(alice), leaderRef);
        assertEq(referralRouter.referredAt(alice), uint64(block.timestamp));
    }

    /// @notice A shorter duration set by the owner reaches existing bindings at once (read live).
    function test_terms_changeReachesExistingBindings() public {
        vm.prank(alice);
        referralRouter.setReferrer(DEPOSITOR_CODE);
        vm.warp(block.timestamp + 10 days);
        assertEq(referralRouter.referrerOf(alice), aliceRef);
        _terms(5 days, 0);
        assertEq(referralRouter.referrerOf(alice), address(0), "ran out under the new duration");
        _terms(20 days, 0);
        assertEq(referralRouter.referrerOf(alice), aliceRef, "and is back under a longer one");
    }

    /// @notice The vault's leader referrer is the leader's active binding at creation and lasts as long as it does:
    ///         the leader's own deposits share their platform entry fee with them until then, and a depositor without
    ///         a referrer of their own never does (changed: the leader referrer earns from the leader's fees alone).
    function test_leaderReferrer_followsTheLeadersBinding() public {
        OpenVault vault = _referredVault(TradingMode.Agent);
        _approveVault(vault, leader);
        assertEq(vault.leaderReferrer(), leaderRef);
        (, uint64 until,) = referralRouter.referralOf(leader);
        assertEq(vault.leaderReferrerUntil(), until, "the leader's binding, set by the code at creation");
        assertEq(referralRouter.hypeBalance(leaderRef), CREATION_FEE * REFERRAL_CREATION_SHARE_BPS / 10_000);

        uint256 refBefore = referralRouter.usdcBalance(leaderRef);
        uint256 treasuryBefore = usdc.balanceOf(address(feeRouter));
        _deposit(vault, alice, 1000e6);
        assertEq(referralRouter.usdcBalance(leaderRef), refBefore, "a depositor's fee: nothing to the leader referrer");
        assertEq(usdc.balanceOf(address(feeRouter)) - treasuryBefore, _fee(1000e6));
        _deposit(vault, leader, 1000e6);
        assertEq(
            referralRouter.usdcBalance(leaderRef) - refBefore,
            _fee(1000e6) * REFERRAL_ENTRY_SHARE_BPS / 10_000,
            "the leader's own fee: the leader referrer's part"
        );
        vm.warp(until);
        _nextBlocks(_creditBlocks() + 1);
        refBefore = referralRouter.usdcBalance(leaderRef);
        treasuryBefore = usdc.balanceOf(address(feeRouter));
        _deposit(vault, leader, 1000e6);
        assertEq(referralRouter.usdcBalance(leaderRef), refBefore, "the leader referrer's time is up");
        assertEq(usdc.balanceOf(address(feeRouter)) - treasuryBefore, _fee(1000e6));

        // A leader already bound creates a second vault without a code: the same referrer and the same end.
        vm.prank(leader);
        OpenVault second =
            OpenVault(payable(factory.createVault{value: CREATION_FEE}(_params(TradingMode.Agent), SEED)));
        assertEq(second.leaderReferrer(), address(0), "the leader's binding ran out: none");
        vm.prank(leader);
        referralRouter.setReferrer(DEPOSITOR_CODE);
        vm.prank(leader);
        OpenVault third = OpenVault(payable(factory.createVault{value: CREATION_FEE}(_params(TradingMode.Agent), SEED)));
        assertEq(third.leaderReferrer(), aliceRef, "a fresh binding, no code needed");
        assertEq(third.leaderReferrerUntil(), uint64(block.timestamp + REFERRAL_DURATION));
    }

    /*//////////////////////////////////////////////////////////////
                              Referee discount
    //////////////////////////////////////////////////////////////*/

    function test_discount_noPlatformFeeInsideTheWindow_normalAfter_leaderFeeUnchanged() public {
        _terms(REFERRAL_DURATION, DISCOUNT);
        VaultParams memory params = _params(TradingMode.Agent);
        params.entryFeeBps = 50; // the leader's 0.5%
        vm.prank(leader);
        OpenVault vault = OpenVault(payable(factory.createVault{value: CREATION_FEE}(params, SEED)));
        _nextBlocks(1);
        _start(vault);
        _approveVault(vault, alice);
        _approveVault(vault, bob);
        _nextBlocks(2);

        // Bob, no referrer: the platform fee as usual.
        uint256 treasuryBefore = usdc.balanceOf(address(feeRouter));
        uint256 bobShares = _deposit(vault, bob, 1000e6);
        assertEq(usdc.balanceOf(address(feeRouter)) - treasuryBefore, _fee(1000e6));

        // Alice with a code: no platform fee (`Deposited.assets` is the whole deposit), the referrer earns nothing on
        // it, and the leader's entry fee applies all the same (fewer shares than the net USDC at the price buys).
        _nextBlocks(_creditBlocks() + 1);
        treasuryBefore = usdc.balanceOf(address(feeRouter));
        vm.recordLogs();
        vm.prank(alice);
        uint256 aliceShares = vault.deposit(1000e6, type(uint256).max, DEPOSITOR_CODE);
        assertEq(usdc.balanceOf(address(feeRouter)), treasuryBefore, "no platform fee");
        assertEq(referralRouter.usdcBalance(aliceRef), 0, "nothing on a waived fee");
        (,, uint64 discountUntil) = referralRouter.referralOf(alice);
        assertEq(discountUntil, uint64(block.timestamp + DISCOUNT));
        (uint256 net, uint256 price) = _deposited(vm.getRecordedLogs(), alice);
        assertEq(net, 1000e6, "nothing taken off for the platform");
        // The leader's 0.5% still applies to the whole net amount (bob paid it on his net, after the platform fee).
        assertApproxEqRel(aliceShares, (net * 9950 / 10_000) * PRICE_SCALE / price, 0.005e18, "the leader's fee");
        assertGt(aliceShares, bobShares * 995 / 1000, "bob's shares, less the price lift his own entry fee gave");

        // After the window the fee returns, and the referrer's part with it.
        vm.warp(discountUntil);
        _nextBlocks(_creditBlocks() + 1);
        treasuryBefore = usdc.balanceOf(address(feeRouter));
        _deposit(vault, alice, 1000e6);
        uint256 part = _fee(1000e6) * REFERRAL_ENTRY_SHARE_BPS / 10_000;
        assertEq(usdc.balanceOf(address(feeRouter)) - treasuryBefore, _fee(1000e6) - part);
        assertEq(referralRouter.usdcBalance(aliceRef), part);
    }

    /// @notice The discount is the referee's alone: the leader referrer's vault gives none to holders without a
    ///         binding of their own, and turning the discount off ends it for everyone at once.
    function test_discount_onlyForTheReferee_andOffAtOnce() public {
        _terms(REFERRAL_DURATION, DISCOUNT);
        OpenVault vault = _referredVault(TradingMode.Agent);
        uint256 treasuryBefore = usdc.balanceOf(address(feeRouter));
        _deposit(vault, bob, 1000e6);
        assertGt(usdc.balanceOf(address(feeRouter)) - treasuryBefore, 0, "bob has no binding: he pays");

        vm.prank(alice);
        referralRouter.setReferrer(DEPOSITOR_CODE);
        _terms(REFERRAL_DURATION, 0);
        treasuryBefore = usdc.balanceOf(address(feeRouter));
        _deposit(vault, alice, 1000e6);
        assertGt(usdc.balanceOf(address(feeRouter)) - treasuryBefore, 0, "discount off: she pays");
    }

    /*//////////////////////////////////////////////////////////////
                           Trading fee share (strict)
    //////////////////////////////////////////////////////////////*/

    function _setTradeFee(uint16 bps) internal {
        PlatformTunables memory t = factory.tunables();
        t.platformTradeFeeBps = bps;
        vm.prank(owner);
        factory.setTunables(t);
    }

    /// @dev The fee `v`'s next market order of `notional` pays: the leader's share of the vault of `bps` on it.
    function _leaderFee(OpenVault v, uint256 notional, uint16 bps) internal view returns (uint256) {
        return Math.mulDiv(notional * bps, v.balanceOf(leader), 10_000 * v.totalSupply());
    }

    /// @dev CoreWriter actions `vault_` sent in the recorded logs.
    function _actionsFrom(Vm.Log[] memory logs, address vault_) internal pure returns (uint256 n) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == RawAction.selector && address(uint160(uint256(logs[i].topics[1]))) == vault_) n++;
        }
    }

    /// @dev The shares `v`'s next market order of `notional` moves: the fee's worth at the withdrawal price (here the
    ///      mark price: no skew, no tokens), rounded up; and the referrer's part of them.
    function _feeShares(OpenVault v, uint256 fee) internal view returns (uint256 shares, uint256 part) {
        (, uint256 price) = v.quotePrices();
        assertEq(price, v.sharePrice(), "mark at oracle, no tokens: the withdrawal price is the share price");
        shares = Math.mulDiv(fee, v.totalSupply(), uint256(v.netAssets()), Math.Rounding.Ceil);
        part = shares * REFERRAL_TRADE_SHARE_BPS / 10_000;
    }

    /// @notice The leader referrer's part of a trading fee comes as vault shares (ReferralSharesPaid, with the leader
    ///         as the payer), moved from the leader with the platform's part in the order's call; nothing is sent on
    ///         HyperCore, nothing burnt. The referrer holds them as a depositor who bought at that price. Once the
    ///         binding runs out the platform gets the whole fee again.
    function test_tradeFee_referrerShareAsShares_whileTheBindingLasts() public {
        _setTradeFee(10);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        OpenVault vault = _referredVault(TradingMode.Strict);
        _deposit(vault, alice, 1000e6);
        _nextBlocks(_creditBlocks() + 1);
        // 4 HYPE at 25 USD = 100 USD; 10 bps = 0.10 USDC, of which the leader pays their share of the vault (about
        // half here) in their own shares at the withdrawal price; the referrer's 25% of those shares.
        uint256 fee = _leaderFee(vault, 100e6, 10);
        assertApproxEqRel(fee, 0.05e6, 0.01e18, "about half of 0.10 USDC");
        (uint256 shares, uint256 part) = _feeShares(vault, fee);
        (, uint256 price) = vault.quotePrices();
        assertGt(part, 0);
        assertEq(part, shares / 4, "25% of the fee's shares");
        uint256 leaderBefore = vault.balanceOf(leader);
        uint256 routerBefore = vault.balanceOf(address(feeRouter));
        uint256 supply = vault.totalSupply();
        int256 nav = vault.netAssets();
        assertEq(vault.balanceOf(leaderRef), 0, "the referrer holds nothing yet");

        vm.recordLogs();
        vm.expectEmit(true, true, false, true, address(vault));
        emit IOpenVault.ReferralSharesPaid(leaderRef, leader, part, price);
        vm.expectEmit(true, false, false, true, address(vault));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, 100e6, fee, address(feeRouter), shares - part);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, 25e8, 4e8, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        assertEq(_actionsFrom(vm.getRecordedLogs(), address(vault)), 1, "the order alone: no send on HyperCore");
        assertEq(vault.balanceOf(leaderRef), part, "the referrer's part, as shares");
        assertEq(vault.entryPrice(leaderRef), price, "bought at the withdrawal price");
        assertEq(vault.balanceOf(address(feeRouter)) - routerBefore, shares - part, "the platform's part");
        assertEq(leaderBefore - vault.balanceOf(leader), shares, "all of them the leader's");
        assertEq(vault.totalSupply(), supply, "nothing burnt");
        assertEq(vault.netAssets(), nav, "nothing left the vault");
        _nextBlocks(1);
        assertEq(vault.netAssets(), nav, "nor later");

        // The leader referrer's binding ran out: the platform gets the whole fee again.
        vm.warp(vault.leaderReferrerUntil());
        _nextBlocks(_creditBlocks() + 1);
        fee = _leaderFee(vault, 100e6, 10);
        (shares,) = _feeShares(vault, fee);
        routerBefore = vault.balanceOf(address(feeRouter));
        uint256 refBefore = vault.balanceOf(leaderRef);
        vm.expectEmit(true, false, false, true, address(vault));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, 100e6, fee, address(feeRouter), shares);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, 25e8, 4e8, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        assertEq(vault.balanceOf(leaderRef), refBefore, "nothing more to the referrer");
        assertEq(vault.balanceOf(address(feeRouter)) - routerBefore, shares, "the whole fee to the platform");
    }

    /*//////////////////////////////////////////////////////////////
                                 Shares
    //////////////////////////////////////////////////////////////*/

    /// @notice The four shares the factory holds, each capped at 100% of the platform's part but the trading fee's,
    ///         capped at 50% (paid in the leader's shares, which a referrer who is the leader's accomplice gets back).
    function test_shares_fourKinds_cappedAndSnapshotted() public {
        (uint16 c, uint16 e, uint16 p, uint16 tr) = factory.referralShares();
        assertEq(c, REFERRAL_CREATION_SHARE_BPS);
        assertEq(e, REFERRAL_ENTRY_SHARE_BPS);
        assertEq(p, REFERRAL_PERF_SHARE_BPS);
        assertEq(tr, REFERRAL_TRADE_SHARE_BPS);
        OpenVault vault = _referredVault(TradingMode.Strict);
        assertEq(vault.referralTradeShareBps(), REFERRAL_TRADE_SHARE_BPS, "snapshotted into the vault");
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "referralTradeShareBps"));
        factory.setReferralShares(ReferralShares({creationBps: 0, entryBps: 0, perfBps: 0, tradeBps: 5001}));
        assertEq(factory.MAX_REFERRAL_TRADE_SHARE_BPS(), 5000, "the trading fee's share is capped at half");
    }
}
