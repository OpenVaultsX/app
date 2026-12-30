// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Permit.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {IReferralRouter} from "./interfaces/IReferralRouter.sol";
import {CoreValuation} from "./libraries/CoreValuation.sol";
import {VaultMath} from "./libraries/VaultMath.sol";
import {FeeKind, Reading, Side} from "./types/VaultTypes.sol";

import {OpenVaultBase} from "./OpenVaultBase.sol";

/// @title OpenVaultHolders
/// @notice The vault's deposits (a holder enters, with or without a referral code), the distribution after a stop
///         (every holder is paid), `claimHeld` and `checkpoint`. OpenVault forwards these calls here by DELEGATECALL,
///         so they run on the vault's own storage and HyperCore account. Both share the platform's part of a fee with
///         the payer's referrer (`_referrerFor`), out of the platform's take.
/// @dev Deployed once and shared by every vault. Kept apart from OpenVault, OpenVaultQueue and OpenVaultStop for the
///      24 KB contract size limit.
contract OpenVaultHolders is OpenVaultBase {
    using SafeERC20 for IERC20;

    /*//////////////////////////////////////////////////////////////
                                Deposits
    //////////////////////////////////////////////////////////////*/

    /// @dev See OpenVault.deposit.
    function deposit(uint256 assets, uint256 maxPrice) external nonReentrant returns (uint256 shares) {
        return _deposit(assets, maxPrice);
    }

    /// @dev See OpenVault.deposit (with a referral code).
    function deposit(uint256 assets, uint256 maxPrice, bytes32 referralCode)
        external
        nonReentrant
        returns (uint256 shares)
    {
        _setReferrer(referralCode);
        return _deposit(assets, maxPrice);
    }

    /// @dev See OpenVault.depositWithPermit.
    function depositWithPermit(uint256 assets, uint256 maxPrice, uint256 deadline, uint8 v, bytes32 r, bytes32 s)
        external
        nonReentrant
        returns (uint256 shares)
    {
        _permit(assets, deadline, v, r, s);
        return _deposit(assets, maxPrice);
    }

    /// @dev See OpenVault.depositWithPermit (with a referral code).
    function depositWithPermit(
        uint256 assets,
        uint256 maxPrice,
        bytes32 referralCode,
        uint256 deadline,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external nonReentrant returns (uint256 shares) {
        _setReferrer(referralCode);
        _permit(assets, deadline, v, r, s);
        return _deposit(assets, maxPrice);
    }

    function _permit(uint256 assets, uint256 deadline, uint8 v, bytes32 r, bytes32 s) internal {
        // A permit someone already used (front-run) fails, but leaves the allowance it set: go on with it.
        try IERC20Permit(address(usdc)).permit(msg.sender, address(this), assets, deadline, v, r, s) {} catch {}
    }

    /// @dev Has the router record the owner of `referralCode` as the caller's referrer in every vault, the first time
    ///      only (a referrer set earlier stays, as Hyperliquid's one-time referrer). A code nobody owns reverts there;
    ///      the caller's own code is ignored (no share for referring oneself, no revert). Nothing to do for code 0.
    function _setReferrer(bytes32 referralCode) internal {
        IReferralRouter(referralRouter).setReferrerFor(msg.sender, referralCode);
    }

    function _deposit(uint256 assets, uint256 maxPrice) internal returns (uint256 shares) {
        _notEmergency();
        _whenActivated();
        if (assets == 0) revert ZeroAmount();
        // A tracked token whose oracle fails counts as zero: shares sold meanwhile would be too cheap.
        if (!CoreValuation.spotOraclesOk(_trackedSpots)) revert OracleUnavailable();
        // One walk: the deposit is priced at the entry side (held perps at the side of mark and oracle worse for the
        // depositor, so shares never sell below fair value on a pushed mark; the tracked token value no sale can take
        // counted, as the holders already in own it), and reverts while the vault is worth nothing at the leaver's
        // side, like a withdrawal (review 6: a vault worth its dust alone took deposits priced on the dust).
        Reading memory r = _read();
        (VaultMath.Assets memory a,) = _sync(r);
        // The platform's fee: nothing while the depositor is within the router's `refereeDiscount` of their referral
        // binding (then no referrer's part either).
        (address referrer, uint64 discountUntil) = _referralOf(msg.sender);
        (uint256 platformFee,, uint256 minted, uint256 price) = VaultMath.mint(
            assets,
            block.timestamp < discountUntil ? 0 : platformEntryFeePpm,
            entryFeeBps,
            _valueAt(a, Side.Entry),
            a.supply
        );
        shares = minted;
        if (price > maxPrice) revert Slippage(maxPrice, price);
        if (price < MIN_DEPOSIT_PRICE) revert VaultInsolvent();
        // The smallest deposit is the smallest withdrawal: a holding too small to withdraw lengthens every
        // distribution round for nothing (outside finding #23).
        if (assets < _tunables().minWithdrawal) revert BelowMinimum(_tunables().minWithdrawal);
        // (Shares burned by unresolved withdrawals count: a cancelled part brings them back.)
        if (msg.sender != leader && balanceOf(leader) * BPS < (a.supply + shares + pendingBurned) * minLeaderShareBps) {
            revert LeaderShareTooLow(minLeaderShareBps);
        }

        usdc.safeTransferFrom(msg.sender, address(this), assets);
        // The platform's fee, less the part of it that goes to the depositor's own referrer (the leader referrer's
        // when the leader deposits; none for a depositor without one).
        if (platformFee > 0) {
            (uint256 part, uint256 rest,) =
                VaultMath.referralSplit(platformFee, uint16(BPS), referralEntryShareBps, referrer != address(0));
            if (part > 0 && _creditReferral(referrer, msg.sender, FeeKind.Entry, part) == 0) rest = platformFee;
            usdc.safeTransfer(feeRouter, rest);
        }
        // The price paid per share, fees included: the performance fee counts only gains above it.
        entryPrice[msg.sender] = _blendedEntry(msg.sender, shares, VaultMath.price(assets, shares));
        _mint(msg.sender, shares);
        _addHolder(msg.sender);
        if (lockupSeconds > 0) lockedUntil[msg.sender] = uint64(block.timestamp + lockupSeconds);
        depositBlock[msg.sender] = uint64(block.number);
        emit Deposited(msg.sender, assets - platformFee, shares, price);
        // The new USDC pays withdrawals waiting for theirs first, HyperCore is asked for what the queue still needs
        // (a resolved withdrawal's closes freed it there; asked now, before anyone trades it away), and the rest
        // becomes margin (nothing goes over in the block USDC was asked back).
        _payInOrder(type(uint256).max, ON_THE_SIDE);
        _requestFunds(totalOwed, false);
        _deployIdle(r.core);
    }

    /*//////////////////////////////////////////////////////////////
                           Held payouts, checkpoint
    //////////////////////////////////////////////////////////////*/

    /// @dev See OpenVault.claimHeld.
    function claimHeld(address to) external nonReentrant {
        uint256 amount = unclaimed[msg.sender];
        if (amount == 0) revert ZeroAmount();
        unclaimed[msg.sender] = 0;
        totalUnclaimed -= amount;
        usdc.safeTransfer(to, amount);
        emit HeldClaimed(msg.sender, to, amount);
    }

    /// @dev See OpenVault.checkpoint.
    function checkpoint() external nonReentrant {
        _sync(_read());
    }

    /*//////////////////////////////////////////////////////////////
                          Distribution after a stop
    //////////////////////////////////////////////////////////////*/

    /// @dev See OpenVault.distribute.
    function distribute(uint256 maxHolders) external nonReentrant returns (uint256 paid) {
        if (!emergency) revert NotEmergency();
        uint256 paidBefore = cumPaid;
        // Withdrawals requested before the stop keep their fixed amounts and are paid first; those whose closing
        // round had not resolved are cancelled (the stop's closes take over) and their owners paid here with
        // everyone else.
        _cancelPending(MAX_PER_CALL);
        _payInOrder(type(uint256).max, MAX_PER_CALL);
        // HyperCore's free USDC comes over for them and for the rounds (it lands a block later).
        _requestFunds(type(uint256).max);
        uint256 i = distributeCursor;
        // A call that cancelled or paid withdrawals keeps that even while positions still hold the first round.
        if ((paidPerShare == 0 || i >= _holders.length) && !_newRound(paidBefore != cumPaid)) return 0;
        i = distributeCursor;
        uint256 index = paidPerShare;
        uint256 end = Math.min(i + maxHolders, _holders.length);
        for (; i < end; i++) {
            address holder = _holders[i];
            uint256 shares = balanceOf(holder);
            uint256 last = holderPaidPerShare[holder];
            if (shares == 0 || last == index) continue;
            holderPaidPerShare[holder] = index;
            // The performance fee on the holder's own gain, as a withdrawal takes it: on what the payout per share has
            // gone past their entry price, computed once on this payout and never above it (review 10, R10-1).
            (uint256 gross, uint256 fee) = VaultMath.distributionPayout(
                shares, index, last, entryPrice[holder], performanceFeeBps, holder == leader || holder == feeRouter
            );
            distributionOwed -= gross;
            _sendOrHold(holder, gross - fee);
            emit Distributed(holder, shares, gross - fee);
            if (fee > 0) _payDistributionFee(holder, fee);
            paid++;
        }
        distributeCursor = i;
    }

    /// @dev Pays the performance fee `fee` (USDC) on `holder`'s distribution payout to the leader and the platform; the
    ///      holder's own referrer, if any, gets their part of the platform's share, in USDC here.
    function _payDistributionFee(address holder, uint256 fee) internal {
        address referrer = _referrerFor(holder);
        (uint256 part, uint256 platformFee, uint256 leaderFee) =
            VaultMath.referralSplit(fee, platformFeeShareBps, referralPerfShareBps, referrer != address(0));
        if (part > 0 && _creditReferral(referrer, holder, FeeKind.Performance, part) == 0) platformFee += part;
        _sendOrHold(feeRouter, platformFee);
        _sendOrHold(leader, leaderFee);
        emit DistributionFeePaid(holder, leaderFee, platformFee);
    }

    /// @dev After a stop: cancels every withdrawal not resolved yet, in request order from `_resolveCursor`, at most
    ///      `limit` ids per call, so `distribute` calls alone resolve every one before the first round.
    function _cancelPending(uint256 limit) internal {
        uint256 id = _resolveCursor;
        uint256 end = Math.min(nextWithdrawalId, id + limit);
        for (; id < end; id++) {
            if (!withdrawals[id].resolved) _resolve(id);
        }
        _resolveCursor = id;
    }

    /// @dev Starts a distribution round when the last one has gone through every holder: the USDC on HyperEVM that
    ///      nobody is owed, shared over all shares. The first waits until nothing above dust is left to close and no
    ///      withdrawal is unresolved (its shares may still come back); what is freed or arrives later is paid in a
    ///      later round. Returns whether a round started.
    /// @param progressed The call cancelled or paid something: returns false rather than reverting `PositionsOpen`,
    ///        so that stands.
    function _newRound(bool progressed) internal returns (bool) {
        bool first = paidPerShare == 0;
        if (
            first
                && (pendingWithdrawals != 0
                    || !CoreValuation.onlyDust(_perpDexes, _trackedSpots, _coreVaults, DUST_USD))
        ) {
            if (progressed) return false;
            revert PositionsOpen();
        }
        uint256 idle = idleAssets();
        (uint256 add, uint256 setAside) = VaultMath.distributionRound(idle, totalSupply());
        if (add == 0 || (!first && idle < DUST_USD)) return false;
        paidPerShare += add;
        distributionOwed += setAside;
        distributeCursor = 0;
        emit DistributionRound(paidPerShare, setAside);
        return true;
    }
}
