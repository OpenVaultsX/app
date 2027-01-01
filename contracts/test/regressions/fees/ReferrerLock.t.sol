// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../../src/OpenVault.sol";
import {NO_EXPOSURE_CAP_BPS} from "../../../src/types/Constants.sol";
import {PlatformTunables, TradingMode, VaultParams} from "../../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../../utils/VaultTestBase.sol";

/// @notice Review 7, finding R7-1 (low-medium), fixed. R6-1's fix (OpenVaultOps._moveTradeFee) wrote the LEADER's lock
///         and a fresh `depositBlock` on the leader referrer with every fee-paying order, on their whole balance (both
///         are per holder, not per share). A referrer who had also deposited in the vault (their own lock long over)
///         was locked again, for `lockupSeconds`, whenever the leader made any deposit (which resets the leader's own
///         lock) and placed one fee-paying IOC; repeated before each expiry, their own deposit never became
///         withdrawable. And every fee-paying IOC (a 10 USD order, a fee of a few thousandths of a cent) renewed the
///         referrer's `depositBlock`, so a leader trading once per `coreCreditBlocks` kept the referrer's withdrawal at
///         `NotReady` for good even with no lock-up. Now the referrer's `lockedUntil` and `depositBlock` are never
///         written by a fee; while the leader is locked the referrer's part goes to the FeeRouter instead (R6-1 stays
///         closed: locked leader value reaches no referrer early). Both tests fail on the code before the fix.
contract ReferrerLockRegressionTest is VaultTestBase {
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
        // The referrer is also a depositor: 1,000 USDC of their own, locked a week from now.
        deal(address(usdc), referrer, 1000e6);
        _approveVault(vault, referrer);
        _deposit(vault, referrer, 1000e6);
    }

    /// @dev The smallest fee-paying order: a 10 USD sized IOC inside the band that never crosses.
    function _tinyFeeOrder(OpenVault v) internal {
        vm.prank(leader);
        v.placeOrder(HYPE_PERP, true, 24.875e8, 0.4e8, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
    }

    function _withdrawAndGetPaid(OpenVault v, address who, uint256 shares) internal returns (uint256 got) {
        uint256 before = usdc.balanceOf(who);
        vm.prank(who);
        uint256 id = v.withdraw(shares, 0, new uint32[](0));
        _settle(v);
        vm.prank(keeper);
        v.processWithdrawal(id, new uint32[](0));
        assertTrue(_paid(v, id), "paid");
        got = usdc.balanceOf(who) - before;
    }

    /// @notice The leader's 1 USDC deposit and tiny IOC, week after week, leave the referrer's own lock and wait as
    ///         they were; the fee goes to the platform while the leader is locked; the referrer leaves when they like.
    function test_fixed_leaderCannotRelockTheReferrersOwnDeposit() public {
        uint256 ownLock = vault.lockedUntil(referrer);
        uint256 ownDepositBlock = vault.depositBlock(referrer);
        uint256 referrerShares = vault.balanceOf(referrer);
        // A week and a day later the referrer's own lock is over: they could leave.
        vm.warp(ownLock + 1 days);
        _nextBlocks(1);
        assertLt(vault.lockedUntil(referrer), block.timestamp, "the referrer's own lock is over");

        uint256 platformBefore = vault.balanceOf(address(feeRouter));
        uint256 movedTotal;
        for (uint256 week = 0; week < 4; week++) {
            // The leader: one 1 USDC deposit (resets the leader's own lock) and one 10 USD IOC that cannot fill.
            vm.prank(leader);
            vault.deposit(10e6, type(uint256).max);
            uint256 leaderBefore = vault.balanceOf(leader);
            _tinyFeeOrder(vault);
            uint256 feeShares = leaderBefore - vault.balanceOf(leader);
            assertGt(feeShares, 0, "the order paid a fee");
            movedTotal += feeShares;
            uint256 leaderLock = vault.lockedUntil(leader);
            assertEq(leaderLock, block.timestamp + 7 days, "the leader is locked a week from now");
            assertEq(vault.lockedUntil(referrer), ownLock, "the referrer's own lock is untouched");
            assertEq(vault.depositBlock(referrer), ownDepositBlock, "and so is their deposit wait");
            assertEq(vault.balanceOf(referrer), referrerShares, "a locked leader's fee brings the referrer nothing");
            // Just before the leader's lock ends, the leader does it again.
            vm.warp(leaderLock - 1);
            _nextBlocks(1);
        }
        assertEq(vault.balanceOf(address(feeRouter)) - platformBefore, movedTotal, "the whole fee went to the platform");
        // Four weeks of it, and the referrer withdraws their own 1,000 USDC whenever they like.
        (, uint256 price) = vault.quotePrices();
        uint256 got = _withdrawAndGetPaid(vault, referrer, referrerShares);
        assertApproxEqAbs(got, referrerShares * price / vault.PRICE_SCALE(), 2, "worth their shares");
    }

    /// @notice With no lock-up the leader is never locked, so the referrer gets their part of every fee, and it
    ///         renews no deposit wait: the referrer can leave in the very block of the leader's order.
    function test_fixed_feeOrdersDoNotRenewTheReferrersDepositWait() public {
        VaultParams memory params = _params(TradingMode.Strict);
        params.lockupSeconds = 0;
        params.maxOrderNotionalBps = 10_000;
        params.maxExposureBps = NO_EXPOSURE_CAP_BPS;
        OpenVault v = _createVault(params, referralRouter.key("friend"));
        _deposit(v, alice, 1000e6);
        deal(address(usdc), referrer, 1000e6);
        _approveVault(v, referrer);
        _deposit(v, referrer, 1000e6);
        uint256 ownShares = v.balanceOf(referrer);
        uint256 ownDepositBlock = v.depositBlock(referrer);
        assertEq(v.lockedUntil(referrer), 0, "no lock-up");
        _nextBlocks(_creditBlocks() + 1);

        uint256 window = _creditBlocks();
        uint256 leaderBefore = v.balanceOf(leader);
        for (uint256 i = 0; i < 20; i++) {
            _tinyFeeOrder(v);
            assertEq(v.depositBlock(referrer), ownDepositBlock, "the wait does not start over");
            assertEq(v.lockedUntil(referrer), 0, "no lock arrives");
            // The leader trades again just inside the window, every time.
            _nextBlocks(window);
        }
        uint256 moved = leaderBefore - v.balanceOf(leader);
        uint256 feeShares = v.balanceOf(referrer) - ownShares;
        assertGt(feeShares, 0, "an unlocked leader's fee pays the referrer");
        assertApproxEqAbs(feeShares * 10_000 / moved, REFERRAL_TRADE_SHARE_BPS, 1, "their share of it");

        // In the block of the leader's last order: the referrer withdraws everything, own shares and the fee's.
        _tinyFeeOrder(v);
        (, uint256 price) = v.quotePrices();
        uint256 all = v.balanceOf(referrer);
        uint256 got = _withdrawAndGetPaid(v, referrer, all);
        assertApproxEqAbs(got, all * price / v.PRICE_SCALE(), 2, "worth the shares");
    }
}
