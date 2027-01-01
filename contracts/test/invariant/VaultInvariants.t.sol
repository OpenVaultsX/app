// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";
import {HyperCore} from "@hyper-evm-lib/test/simulation/HyperCore.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode, VaultParams, Withdrawal} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";
import {VaultHandler} from "./VaultHandler.sol";

/// @notice The campaign's vault, handler and actors (shared with `VaultInvariantRegressions.t.sol`).
abstract contract VaultInvariantBase is VaultTestBase {
    /// @dev Platform fee on deposits (to the FeeRouter) and the leader's minimum share used by this campaign.
    uint32 internal constant PLATFORM_ENTRY_FEE_PPM = 2000;
    uint16 internal constant MIN_LEADER_SHARE_BPS = 500;

    VaultHandler internal handler;
    OpenVault internal vault;
    address[] internal actors;
    address[] internal refs;
    bytes32[] internal codes;

    function setUp() public override {
        super.setUp();
        vm.prank(owner);
        factory.setPlatformEntryFee(PLATFORM_ENTRY_FEE_PPM);
        VaultParams memory params = _params(TradingMode.Agent);
        params.minLeaderShareBps = MIN_LEADER_SHARE_BPS;
        // Two referral codes; the vault is created with the first, so it has a leader referrer.
        refs.push(makeAddr("refA"));
        refs.push(makeAddr("refB"));
        codes.push(bytes32("ref-a"));
        codes.push(bytes32("ref-b"));
        vm.prank(refs[0]);
        referralRouter.register("ref-a");
        vm.prank(refs[1]);
        referralRouter.register("ref-b");
        // Short terms, so the campaign's warps run bindings and discount windows out: 3 days and 1 day.
        vm.prank(owner);
        referralRouter.setReferralTerms(3 days, 1 days);
        vault = _createVault(params, codes[0]);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 5);

        actors.push(alice);
        actors.push(bob);
        actors.push(makeAddr("carol"));
        _fund(actors[2], 100_000e6);
        _approveVault(vault, actors[2]);
        handler = new VaultHandler(vault, hyperCore, usdc, leader, actors, factory, owner, refs, codes);

        bytes4[] memory selectors = new bytes4[](21);
        selectors[0] = VaultHandler.deposit.selector;
        selectors[1] = VaultHandler.withdraw.selector;
        selectors[2] = VaultHandler.process.selector;
        selectors[3] = VaultHandler.moveFunds.selector;
        selectors[4] = VaultHandler.openLong.selector;
        selectors[5] = VaultHandler.closeLong.selector;
        selectors[6] = VaultHandler.pnl.selector;
        selectors[7] = VaultHandler.checkpoint.selector;
        selectors[8] = VaultHandler.advance.selector;
        selectors[9] = VaultHandler.leaderDeposit.selector;
        selectors[10] = VaultHandler.leaderWithdraw.selector;
        selectors[11] = VaultHandler.transferShares.selector;
        selectors[12] = VaultHandler.warp.selector;
        selectors[13] = VaultHandler.rotateKey.selector;
        selectors[14] = VaultHandler.leaderStop.selector;
        selectors[15] = VaultHandler.outsiderStop.selector;
        selectors[16] = VaultHandler.emergencyClose.selector;
        selectors[17] = VaultHandler.outsiderPokes.selector;
        selectors[18] = VaultHandler.process.selector;
        selectors[19] = VaultHandler.referral.selector;
        selectors[20] = VaultHandler.claimReferral.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
        targetContract(address(handler));
    }
}

contract VaultInvariantTest is VaultInvariantBase {
    /// @notice The handler path the invariants depend on: a large withdrawal while most margin is in use closes its
    ///         share of the position, the stayers do not pay for it, and it gets paid.
    function test_handlerReachesAClosingWithdrawal() public {
        handler.deposit(0, 10_000e6);
        // Past the blocks a depositor's shares wait before they can be withdrawn.
        _nextBlocks(_creditBlocks() + 1);
        handler.openLong(2);
        handler.withdraw(0, 3);
        assertEq(handler.closingWithdrawals(), 1, "free margin was short, so the position is to be cut");
        assertGt(handler.closeRounds(), 0);
        _nextBlocks(_creditBlocks() + 1);
        handler.process(0);
        assertFalse(handler.stayersPaidForExit());
        assertFalse(handler.diluted());
        assertFalse(handler.overpaid());
        assertFalse(handler.priceMovedByEntryOrExit());
        handler.settleAll();
        assertEq(vault.lockedShares(), 0);
        assertFalse(handler.paidOutOfOrder());
        assertApproxEqAbs(vault.netAssets(), handler.expectedNav(), 10);
    }

    /// @notice The emergency path: the stop revokes the key, refuses deposits, anyone takes contract-sized closing
    ///         steps, and every withdrawal gets paid.
    function test_handlerReachesTheEmergencyPath() public {
        handler.deposit(0, 10_000e6);
        // Past the blocks a depositor's shares wait before they can be withdrawn.
        _nextBlocks(_creditBlocks() + 1);
        handler.openLong(2);
        handler.withdraw(0, 1);
        for (uint256 seed = 0; !vault.emergency(); seed++) {
            handler.leaderStop(seed);
        }
        handler.deposit(1, 1000e6);
        handler.rotateKey(1);
        handler.emergencyClose(0);
        handler.emergencyClose(0);
        assertEq(handler.emergencyCloses(), 1, "a second step within a minute is refused");
        handler.emergencyClose(2 hours);
        assertEq(handler.emergencyCloses(), 2);
        handler.moveFunds(5000);
        handler.settleAll();
        assertEq(vault.lockedShares(), 0);
        assertTrue(handler.distributionDone(), "every holder paid at the final price");
        assertFalse(handler.depositAfterEmergency());
        assertFalse(handler.agentChangedAfterEmergency());
        assertFalse(handler.emergencyOrderRuleBroken());
        assertFalse(handler.keyRuleBroken());
    }

    /// @notice The shares locked in the queue are the unpaid shares of the records, and the holders' locked shares
    ///         together; nobody holds fewer shares than they have locked.
    function _lockedMatchesUnpaid() internal view {
        uint256 unpaid;
        for (uint256 i = 0; i < handler.idCount(); i++) {
            Withdrawal memory w = vault.withdrawal(handler.ids(i));
            unpaid += w.shares - w.paidShares;
        }
        assertEq(vault.lockedShares(), unpaid, "lockedShares != unpaid shares of the records");
        uint256 perHolder = vault.locked(leader);
        assertLe(vault.locked(leader), vault.balanceOf(leader), "the leader holds less than locked");
        for (uint256 i = 0; i < handler.actorCount(); i++) {
            address actor = handler.actorAt(i);
            perHolder += vault.locked(actor);
            assertLe(vault.locked(actor), vault.balanceOf(actor), "a holder holds less than locked");
        }
        assertEq(perHolder, vault.lockedShares(), "lockedShares != the holders' locked shares");
    }

    /// @notice Every share belongs to someone we know: holders, the leader, the platform, the dead address and the
    ///         vault itself (none).
    function _supplyIsAccountedFor() internal view {
        uint256 sum = vault.balanceOf(leader) + vault.balanceOf(address(feeRouter))
            + vault.balanceOf(vault.DEAD_ADDRESS()) + vault.balanceOf(address(vault));
        for (uint256 i = 0; i < handler.actorCount(); i++) {
            sum += vault.balanceOf(handler.actorAt(i));
        }
        // Referrers hold their part of the platform's performance-fee shares.
        for (uint256 i = 0; i < refs.length; i++) {
            sum += vault.balanceOf(refs[i]);
        }
        assertEq(vault.totalSupply(), sum);
        assertEq(vault.balanceOf(address(vault)), 0, "the vault holds no shares");
    }

    /// @notice Nobody's exit or entry lowers the price for the others, nobody is owed more than their shares were
    ///         worth at the lower of their two prices, and closing for a withdrawer never costs the others more
    ///         than the close fee that withdrawer paid.
    function _noDilutionNoOverpayment() internal view {
        assertFalse(handler.diluted(), "an entry or exit lowered the share price");
        assertFalse(handler.overpaid(), "a withdrawal got more than its shares were worth");
        assertLe(handler.tradingCosts(), 0, "trading never creates value");
    }

    /// @notice NAV equals start + deposits + PnL − owed to withdrawers (close fees and entry fees stay in).
    ///         Within CORE_CREDIT_BLOCKS of a deposit it may be off by at most that deposit (open-risks R5).
    function _navIsConserved() internal view {
        uint256 window = _creditBlocks();
        uint256 slack = block.number <= handler.inFlightBlock() + window ? handler.inFlightBound() : 0;
        if (block.number <= vault.pendingToCoreBlock() + window && vault.pendingToCore() > slack) {
            slack = vault.pendingToCore();
        }
        assertApproxEqAbs(vault.netAssets(), handler.expectedNav(), 10 + slack, "value appeared or vanished");
    }

    // ------------------------------------------------------------------------------------------------------------
    // Extended invariants
    // ------------------------------------------------------------------------------------------------------------

    /// @notice A deposit or a withdrawal on its own never moves the share price (within rounding); only a close fee
    ///         paid by a withdrawer can raise it, and by no more than that fee.
    function _entryAndExitKeepSharePrice() internal view {
        assertFalse(handler.priceMovedByEntryOrExit(), "an entry or exit moved the price for the others");
    }

    /// @notice Outside an emergency the leader always holds at least minLeaderShareBps of the shares that stay: the
    ///         contract's rule (`_requireLeaderShare`) counts the shares locked in the withdrawal queue as gone, the
    ///         leader's and everyone's, since a queued share leaves at the next payment and nothing cancels it. So
    ///         deposits by others, the leader's withdrawals and the leader's transfers never push the leader's free
    ///         shares under the minimum of the free supply; fee shares (the leader's part is the larger) cannot either.
    ///         (Checked against the whole supply until review 20, which a deposit behind a large queued withdrawal
    ///         legitimately breaks: `VaultInvariantRegressions.test_leaderShareCountsQueuedSharesAsGone_*`.)
    function _leaderKeepsMinimumShare() internal view {
        assertFalse(handler.leaderShareBroken(), "an action left the leader below the minimum share");
        if (vault.emergency()) return;
        uint256 own = vault.balanceOf(leader) - vault.locked(leader);
        uint256 out = vault.totalSupply() - vault.lockedShares();
        assertGe(own * 10_000, out * vault.minLeaderShareBps(), "the leader holds less than the minimum share");
    }

    /// @notice Every payment was at the call's price (never above the shares at the exit price, never for nothing;
    ///         `_readPayouts`), the records agree with the payments, payouts go strictly in request order, and
    ///         every record before the pay head is done.
    function _paymentsAtTheCallsPrice() internal view {
        assertFalse(handler.payoutMismatch(), "a payment was off the call's price or the record");
        assertFalse(handler.paidOutOfOrder(), "a withdrawal was paid before an earlier one");
        for (uint256 i = 0; i < handler.idCount(); i++) {
            uint256 id = handler.ids(i);
            Withdrawal memory w = vault.withdrawal(id);
            assertEq(w.shares, handler.requestShares(id), "the record's shares");
            assertEq(w.paidShares, handler.paidShares(id), "the record's paid shares");
            assertEq(w.paidAssets, handler.receivedAssets(id), "the record's paid USDC");
            assertLe(w.paidShares, w.shares, "paid more shares than locked");
        }
        for (uint256 id = 0; id < vault.payHead(); id++) {
            assertTrue(_paid(vault, id), "a withdrawal before the pay head is unpaid");
        }
    }

    /// @notice A processed withdrawal is paid as soon as HyperEVM holds the USDC for it and every one before it, and
    ///         USDC on HyperEVM that is owed to withdrawers is never sent back to HyperCore.
    function _owedUsdcIsPaidNotRedeployed() internal view {
        assertFalse(handler.payableButUnpaid(), "a withdrawal stayed unpaid with the USDC on HyperEVM");
        assertFalse(handler.owedUsdcRedeployed(), "USDC owed to withdrawers was sent to HyperCore");
    }

    /// @notice The FeeRouter only ever gains: its vault shares and USDC never fall, and its USDC is exactly the
    ///         platform's part of the entry fee on every deposit (and of performance fees paid after a stop), after
    ///         the referrers' parts, plus the close fees of the payments (`WithdrawalPaid.fee`).
    function _feeRouterOnlyGains() internal view {
        assertFalse(handler.feeRouterLost(), "the FeeRouter lost shares or USDC");
        assertEq(
            usdc.balanceOf(address(feeRouter)),
            handler.platformFeesPaid() + handler.closeFeesPaid(),
            "FeeRouter USDC != platform fees"
        );
    }

    /// @notice Referrals: every credit in the router is the referrer's share of a platform fee the vault's settings
    ///         give (entry share of the platform entry fee, performance share of the platform's part), with one
    ///         referrer per fee (the holder's own, else the leader's); the router owes exactly what was credited and
    ///         not claimed, holds at least that much, and a referrer set once never changes.
    function _referralLedger() internal view {
        assertFalse(handler.referralMismatch(), "a referral credit or claim did not match");
        assertFalse(handler.referrerChanged(), "a referrer changed once set");
        assertEq(
            referralRouter.totalUsdc(),
            handler.referralUsdcCredited() - handler.referralUsdcClaimed(),
            "router owes != credited - claimed"
        );
        assertGe(usdc.balanceOf(address(referralRouter)), referralRouter.totalUsdc(), "router short of USDC");
        uint256 owed;
        for (uint256 i = 0; i < refs.length; i++) {
            owed += referralRouter.usdcBalance(refs[i]);
        }
        assertEq(owed, referralRouter.totalUsdc(), "sum of balances != total");
    }

    /// @notice Shares never move between addresses: the performance fee cannot be shed or netted by moving them.
    function _sharesNeverTransfer() internal view {
        assertFalse(handler.sharesMoved(), "shares moved between addresses");
    }

    /// @notice Nothing mints fee shares; a depositor's withdrawal moves exactly performanceFeeBps of their own gain
    ///         above their entry price to the leader and the platform, and nothing without a gain.
    function _performanceFeeOnlyOnNewProfit() internal view {
        assertFalse(handler.feeOutsideProfit(), "a performance fee other than the holder's own gain");
    }

    /// @notice Once the emergency stop is on it stays on, the API key is the dead address, deposits always revert and
    ///         the key can never be set again; positions are closed only in contract-sized steps, a minute apart.
    function _emergencyIsFinal() internal view {
        assertFalse(handler.depositAfterEmergency(), "a deposit went through after the stop");
        assertFalse(handler.agentChangedAfterEmergency(), "the key changed after the stop");
        assertFalse(handler.emergencyOrderRuleBroken(), "an emergency close broke the 5% / reduce-only rule");
        if (handler.emergencies() > 0) {
            assertTrue(vault.emergency());
            assertGt(vault.revocations(), 0, "the key was replaced by a fresh address");
        }
    }

    /// @notice Only the leader can stop the vault at will; anyone else only when a withdrawal is overdue (and cannot
    ///         be paid from free USDC) or a drawdown past the limit held for the confirmation delay, and then it
    ///         always works.
    function _emergencyOnlyWithCause() internal view {
        assertFalse(handler.unjustifiedEmergency(), "an outsider stopped the vault without cause");
        assertFalse(handler.justifiedEmergencyRefused(), "a justified stop was refused");
    }

    /// @notice Nobody but the leader (not depositors, the API key, the FeeRouter, the platform owner or a stranger)
    ///         can change any vault setting or trade through the vault; factory changes never reach an existing vault.
    function _outsidersChangeNothing() internal view {
        assertFalse(handler.outsiderChangedSomething(), "an outsider call went through or changed a setting");
        assertEq(vault.leader(), leader);
        assertEq(vault.platformEntryFeePpm(), PLATFORM_ENTRY_FEE_PPM);
        assertEq(vault.platformFeeShareBps(), PLATFORM_FEE_SHARE_BPS);
        assertEq(vault.feeRouter(), address(feeRouter));
    }

    /// @notice An API key address is never registered twice, and a fresh one is always accepted outside an emergency.
    function _apiKeysNeverReused() internal view {
        assertFalse(handler.keyRuleBroken(), "a key was reused or a fresh key refused");
    }

    /// @notice The dead shares burned at creation never move, so the supply can never return to zero.
    function _deadSharesLocked() internal view {
        assertEq(vault.balanceOf(vault.DEAD_ADDRESS()), vault.DEAD_SHARES());
        assertGe(vault.totalSupply(), vault.DEAD_SHARES());
    }

    /// @notice Every rule below, checked after each call of the campaign in one pass (one campaign instead of 17: the
    ///         sequences are the same, the handler's bookkeeping runs once); a failure names the rule in its message.
    function invariant_vaultRules() public view {
        _lockedMatchesUnpaid();
        _supplyIsAccountedFor();
        _noDilutionNoOverpayment();
        _navIsConserved();
        _entryAndExitKeepSharePrice();
        _leaderKeepsMinimumShare();
        _paymentsAtTheCallsPrice();
        _owedUsdcIsPaidNotRedeployed();
        _feeRouterOnlyGains();
        _referralLedger();
        _sharesNeverTransfer();
        _performanceFeeOnlyOnNewProfit();
        _emergencyIsFinal();
        _emergencyOnlyWithCause();
        _outsidersChangeNothing();
        _apiKeysNeverReused();
        _deadSharesLocked();
    }

    /// @notice Afterwards anyone can get every withdrawal paid with no help from the leader.
    function afterInvariant() public {
        handler.settleAll();
        assertFalse(handler.stuckNotOverdue(), "a withdrawal owed that no call pays and no stop can be called for");
        if (!vault.emergency()) assertEq(vault.lockedShares(), 0, "a withdrawal is stuck");
        if (vault.emergency()) {
            assertTrue(handler.distributionDone(), "the distribution after the stop is stuck");
            assertLt(vault.idleAssets(), vault.DUST_USD(), "every holder was paid");
        }
        emit log_named_uint("withdrawals with a share of the positions", handler.closingWithdrawals());
        emit log_named_uint("closing rounds sent", handler.closeRounds());
        emit log_named_uint("closing charges collected (USDC, 6 dp)", handler.totalCloseFees());
        emit log_named_uint(
            "closing rounds' realised cost: NAV fall over their landing blocks (6 dp)", handler.totalCloseCost()
        );
        emit log_named_uint("emergency stops", handler.emergencies());
        emit log_named_uint("overdue stops by the drive", handler.backstopStops());
        emit log_named_uint("performance fees taken", handler.feesTaken());
        emit log_named_uint("key rotations", handler.rotations());
        emit log_named_uint("referrers set", handler.referralsSet());
        emit log_named_uint("referral USDC credited", handler.referralUsdcCredited());
        emit log_named_uint("referral shares paid", handler.referralSharesPaid());
    }
}
