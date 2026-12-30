// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {NO_EXPOSURE_CAP_BPS} from "../../src/types/Constants.sol";
import {PlatformTunables, TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 6, finding L-1 (low), fixed; the fix reworked in review 7 (R7-1). The trading fee moves the leader's
///         shares with `ERC20._update`, past the lock-up and the `depositBlock` wait, to the FeeRouter and the leader
///         referrer. The referrer got no lock and no `depositBlock`, so the leader referrer could withdraw the shares
///         in the very block they arrived: a leader whose own shares were locked (their latest deposit within
///         `lockupSeconds`) could turn locked shares into USDC in an accomplice's hands by spamming market orders
///         that never fill (an IOC 0.5% off the mark inside the band), `referralTradeShareBps` of every fee at once.
///         Review 6 passed the leader's lock and a deposit's wait on to the referrer; both are per holder, so that
///         let the leader lock an innocent referrer's own deposit (review 7). Now, while the leader is locked, the
///         whole fee goes to the FeeRouter and the referrer gets nothing; an unlocked leader's fee pays the referrer
///         shares with no lock and no wait (OpenVaultOps._moveTradeFee). Every test here fails on the code before
///         review 6's fix.
contract R6_ReferrerExitBypassesLeaderLockTest is VaultTestBase {
    OpenVault internal vault;
    address internal referrer = makeAddr("referrer");

    function setUp() public override {
        super.setUp();
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        PlatformTunables memory t = factory.tunables();
        t.platformTradeFeeBps = 10;
        vm.prank(owner);
        factory.setTunables(t);
        vm.prank(referrer);
        referralRouter.register("friend");
        VaultParams memory params = _params(TradingMode.Strict);
        params.lockupSeconds = 7 days;
        params.maxOrderNotionalBps = 10_000;
        params.maxExposureBps = NO_EXPOSURE_CAP_BPS;
        vault = _createVault(params, referralRouter.key("friend"));
        assertEq(vault.leaderReferrer(), referrer);
        _deposit(vault, alice, 1000e6);
        // The leader's own deposit locks every share they hold for a week.
        _deposit(vault, leader, 1000e6);
    }

    function _feeOrder(OpenVault v) internal {
        // A sized opening IOC 0.5% under the mark: inside the 1% band, never crosses, pays the fee on ~2,000 USD.
        vm.prank(leader);
        v.placeOrder(HYPE_PERP, true, 24.875e8, 80e8, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
    }

    function _withdrawReverts(address who, bytes memory reason) internal {
        vm.prank(who);
        vm.expectRevert(reason);
        vault.withdraw(1e18, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));
    }

    function _withdrawAndGetPaid(OpenVault v, address who, uint256 shares) internal returns (uint256 got) {
        uint256 before = usdc.balanceOf(who);
        vm.prank(who);
        uint256 id = v.withdraw(shares, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));
        _settle(v);
        vm.prank(keeper);
        v.processWithdrawal(id);
        assertTrue(_paid(v, id), "paid");
        got = usdc.balanceOf(who) - before;
    }

    function test_fixed_lockedLeader_theWholeFeeGoesToThePlatform_theReferrerGetsNothing() public {
        uint256 until = vault.lockedUntil(leader);
        assertGt(until, block.timestamp, "the leader is locked");
        _withdrawReverts(leader, abi.encodeWithSelector(IOpenVault.SharesLocked.selector, until));
        assertEq(vault.lockedUntil(referrer), 0, "the referrer holds nothing yet");

        (uint256 depositQuote, uint256 withdrawalQuote) = vault.quotePrices();
        uint256 leaderBefore = vault.balanceOf(leader);
        for (uint256 i = 0; i < 30; i++) {
            _feeOrder(vault);
        }
        uint256 moved = leaderBefore - vault.balanceOf(leader);
        assertGt(moved, 0, "the orders paid fees");
        assertEq(vault.balanceOf(referrer), 0, "nothing of a locked leader's fees reaches the referrer");
        assertEq(vault.balanceOf(address(feeRouter)), moved, "every fee share went to the platform");
        assertEq(vault.lockedUntil(referrer), 0, "the referrer's lock is not written");
        assertEq(vault.depositBlock(referrer), 0, "nor their deposit wait");
        (uint256 depositAfter, uint256 withdrawalAfter) = vault.quotePrices();
        assertEq(depositAfter, depositQuote, "the holders' deposit price did not move");
        assertEq(withdrawalAfter, withdrawalQuote, "nor their withdrawal price");

        // The day before the leader's lock ends: still nothing for the referrer.
        vm.warp(until - 1 days);
        _nextBlocks(1);
        _feeOrder(vault);
        assertEq(vault.balanceOf(referrer), 0, "still nothing, the day before the lock ends");

        // Once the leader's lock ends the referrer gets their part of every fee and cashes it out at the withdrawal
        // price, as any holder, with no wait.
        vm.warp(until);
        _nextBlocks(1);
        leaderBefore = vault.balanceOf(leader);
        uint256 platformBefore = vault.balanceOf(address(feeRouter));
        _feeOrder(vault);
        moved = leaderBefore - vault.balanceOf(leader);
        uint256 toReferrer = vault.balanceOf(referrer);
        assertGt(toReferrer, 0, "an unlocked leader's fee pays the referrer");
        assertApproxEqAbs(toReferrer * 10_000 / moved, REFERRAL_TRADE_SHARE_BPS, 1, "the referrer's share of it");
        assertEq(toReferrer + vault.balanceOf(address(feeRouter)) - platformBefore, moved, "and the platform the rest");
        (, withdrawalQuote) = vault.quotePrices();
        uint256 got = _withdrawAndGetPaid(vault, referrer, toReferrer);
        assertApproxEqAbs(got, toReferrer * withdrawalQuote / vault.PRICE_SCALE(), 2, "worth the shares");
        assertLe(
            toReferrer, vault.balanceOf(address(feeRouter)) - platformBefore, "the platform keeps at least as much"
        );
    }

    /// @dev A referrer who deposited themselves: a locked leader's fee leaves their own lock and wait as they are.
    function test_fixed_referrersOwnLaterLockStays() public {
        uint256 leaderUntil = vault.lockedUntil(leader);
        vm.warp(block.timestamp + 1 days);
        deal(address(usdc), referrer, 100e6);
        _approveVault(vault, referrer);
        _deposit(vault, referrer, 100e6);
        uint256 own = vault.lockedUntil(referrer);
        assertGt(own, leaderUntil, "the referrer's own lock ends after the leader's");
        uint256 depositedAt = vault.depositBlock(referrer);
        uint256 held = vault.balanceOf(referrer);

        _feeOrder(vault);
        assertEq(vault.balanceOf(referrer), held, "a locked leader's fee brings the referrer nothing");
        assertEq(vault.lockedUntil(referrer), own, "their own lock stays");
        assertEq(vault.depositBlock(referrer), depositedAt, "and their own deposit wait");
    }

    /// @dev The referrer's own earlier lock is not raised to the leader's: they leave when their own lock ends.
    function test_fixed_referrersOwnEarlierLockIsNotRaisedToTheLeaders() public {
        // A referrer who deposited before the leader's latest deposit: locked, but for less long.
        VaultParams memory params = _params(TradingMode.Strict);
        params.lockupSeconds = 7 days;
        params.maxOrderNotionalBps = 10_000;
        params.maxExposureBps = NO_EXPOSURE_CAP_BPS;
        OpenVault v = _createVault(params, referralRouter.key("friend"));
        _deposit(v, alice, 1000e6);
        deal(address(usdc), referrer, 100e6);
        _approveVault(v, referrer);
        _deposit(v, referrer, 100e6);
        uint256 own = v.lockedUntil(referrer);
        vm.warp(block.timestamp + 2 days);
        _deposit(v, leader, 1000e6);
        uint256 leaderUntil = v.lockedUntil(leader);
        assertGt(leaderUntil, own, "the leader's lock ends after the referrer's");

        uint256 held = v.balanceOf(referrer);
        _feeOrder(v);
        assertEq(v.balanceOf(referrer), held, "a locked leader's fee brings the referrer nothing");
        assertEq(v.lockedUntil(referrer), own, "the referrer's own lock is not raised");
        _nextBlocks(_creditBlocks() + 1);
        vm.warp(own);
        assertLt(block.timestamp, leaderUntil, "the leader is still locked");
        _withdrawAndGetPaid(v, referrer, held);
    }

    /// @dev An unlocked leader's fee shares bring no lock and no deposit wait: the referrer may leave in the same block.
    function test_fixed_unlockedLeader_feeSharesComeWithNoLockAndNoWait() public {
        vm.warp(vault.lockedUntil(leader));
        _nextBlocks(1);
        _feeOrder(vault);
        uint256 toReferrer = vault.balanceOf(referrer);
        assertGt(toReferrer, 0, "the referrer got fee shares");
        assertEq(vault.lockedUntil(referrer), 0, "no lock");
        assertEq(vault.depositBlock(referrer), 0, "no deposit wait");
        (, uint256 price) = vault.quotePrices();
        uint256 got = _withdrawAndGetPaid(vault, referrer, toReferrer);
        assertApproxEqAbs(got, toReferrer * price / vault.PRICE_SCALE(), 2, "worth the shares, in the fee's block");
    }
}
