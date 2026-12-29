// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {NO_EXPOSURE_CAP_BPS} from "../../src/types/Constants.sol";
import {PlatformTunables, TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 6, finding L-1 (low), fixed. The trading fee moves the leader's shares with `ERC20._update`, past
///         the lock-up and the `depositBlock` wait, to the FeeRouter and the leader referrer. The referrer got no lock
///         and no `depositBlock`, so the leader referrer could withdraw the shares in the very block they arrived: a
///         leader whose own shares were locked (their latest deposit within `lockupSeconds`) could turn locked shares
///         into USDC in an accomplice's hands by spamming market orders that never fill (an IOC 0.5% off the mark
///         inside the band), `referralTradeShareBps` of every fee at once. Now the shares arrive under the leader's
///         lock (the referrer's own, if later) and a deposit's wait (OpenVaultOps._moveTradeFee). Every test here
///         fails on the code before the fix.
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

    function _feeOrder() internal {
        // A sized opening IOC 0.5% under the mark: inside the 1% band, never crosses, pays the fee on ~2,000 USD.
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, 24.875e8, 80e8, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
    }

    function _withdrawReverts(address who, bytes memory reason) internal {
        vm.prank(who);
        vm.expectRevert(reason);
        vault.withdraw(1e18, 0, new uint32[](0));
    }

    function test_fixed_feeSharesReachTheReferrerUnderTheLeadersLockAndADepositsWait() public {
        uint256 until = vault.lockedUntil(leader);
        assertGt(until, block.timestamp, "the leader is locked");
        _withdrawReverts(leader, abi.encodeWithSelector(IOpenVault.SharesLocked.selector, until));
        assertEq(vault.lockedUntil(referrer), 0, "the referrer holds nothing yet");

        (uint256 depositQuote, uint256 withdrawalQuote) = vault.quotePrices();
        uint256 leaderBefore = vault.balanceOf(leader);
        for (uint256 i = 0; i < 30; i++) {
            _feeOrder();
        }
        uint256 moved = leaderBefore - vault.balanceOf(leader);
        uint256 toReferrer = vault.balanceOf(referrer);
        uint256 toPlatform = vault.balanceOf(address(feeRouter));
        assertEq(toReferrer + toPlatform, moved, "every fee share went to the referrer or the platform");
        assertApproxEqAbs(toReferrer * 10_000 / moved, REFERRAL_TRADE_SHARE_BPS, 1, "the referrer's share of it");
        assertEq(vault.lockedUntil(referrer), until, "the shares arrive under the leader's lock");
        assertEq(vault.depositBlock(referrer), block.number, "and wait as a deposit's do");
        (uint256 depositAfter, uint256 withdrawalAfter) = vault.quotePrices();
        assertEq(depositAfter, depositQuote, "the holders' deposit price did not move");
        assertEq(withdrawalAfter, withdrawalQuote, "nor their withdrawal price");

        // Same block: locked, as the leader is. Past the deposit wait, before the lock ends: still locked.
        _withdrawReverts(referrer, abi.encodeWithSelector(IOpenVault.SharesLocked.selector, until));
        _nextBlocks(_creditBlocks() + 1);
        vm.warp(until - 1);
        _withdrawReverts(referrer, abi.encodeWithSelector(IOpenVault.SharesLocked.selector, until));

        // Once the leader's lock ends the referrer cashes out at the withdrawal price, as any holder.
        vm.warp(until);
        uint256 usdcBefore = usdc.balanceOf(referrer);
        vm.prank(referrer);
        uint256 id = vault.withdraw(toReferrer, 0, new uint32[](0));
        _settle(vault);
        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));
        assertTrue(_paid(vault, id), "paid");
        uint256 got = usdc.balanceOf(referrer) - usdcBefore;
        assertApproxEqAbs(got, toReferrer * withdrawalQuote / vault.PRICE_SCALE(), 2, "worth the shares");
        assertLe(toReferrer, toPlatform, "the platform keeps at least as much as the referrer gets");
    }

    /// @dev The referrer's own later lock is kept: the fee's shares never shorten it, and never go past it.
    function test_fixed_referrersOwnLaterLockStays() public {
        uint256 leaderUntil = vault.lockedUntil(leader);
        vm.warp(block.timestamp + 1 days);
        deal(address(usdc), referrer, 100e6);
        _approveVault(vault, referrer);
        _deposit(vault, referrer, 100e6);
        uint256 own = vault.lockedUntil(referrer);
        assertGt(own, leaderUntil, "the referrer's own lock ends after the leader's");
        uint256 depositedAt = vault.depositBlock(referrer);

        _feeOrder();
        assertGt(vault.balanceOf(referrer), 0, "the referrer got fee shares");
        assertEq(vault.lockedUntil(referrer), own, "their own, later lock stays");
        assertGt(vault.depositBlock(referrer), depositedAt, "the fee's shares renew the deposit wait");
    }

    /// @dev The referrer's own earlier lock is raised to the leader's, exactly: not a second longer than the leader's.
    function test_fixed_referrersEarlierLockIsRaisedToTheLeaders_notBeyond() public {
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

        vm.prank(leader);
        v.placeOrder(HYPE_PERP, true, 24.875e8, 80e8, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        assertEq(v.lockedUntil(referrer), leaderUntil, "raised to the leader's lock, not beyond");
        _nextBlocks(_creditBlocks() + 1);
        vm.warp(leaderUntil);
        uint256 held = v.balanceOf(referrer);
        vm.prank(referrer);
        v.withdraw(held, 0, new uint32[](0));
    }

    /// @dev An unlocked leader's fee shares bring no lock, but the deposit wait still bars a same-block exit.
    function test_fixed_unlockedLeader_noLockButTheDepositWait() public {
        vm.warp(vault.lockedUntil(leader));
        _feeOrder();
        uint256 toReferrer = vault.balanceOf(referrer);
        assertGt(toReferrer, 0, "the referrer got fee shares");
        assertLe(vault.lockedUntil(referrer), block.timestamp, "no lock to inherit");
        uint256 readyBlock = vault.depositBlock(referrer) + _creditBlocks();
        assertEq(vault.depositBlock(referrer), block.number, "the deposit wait starts now");
        _withdrawReverts(referrer, abi.encodeWithSelector(IOpenVault.NotReady.selector, readyBlock + 1));
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(referrer);
        uint256 id = vault.withdraw(toReferrer, 0, new uint32[](0));
        _settle(vault);
        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));
        assertTrue(_paid(vault, id), "paid once the wait is over");
    }
}
