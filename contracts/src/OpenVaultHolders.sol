// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Permit.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {IReferralRouter} from "./interfaces/IReferralRouter.sol";
import {CoreValuation} from "./libraries/CoreValuation.sol";
import {FeeKind} from "./types/VaultTypes.sol";

import {OpenVaultBase} from "./OpenVaultBase.sol";

/// @title OpenVaultHolders
/// @notice The vault's deposits (a holder enters, with or without a referral code), the distribution after a stop
///         (every holder is paid), `claimHeld` and `checkpoint`. OpenVault forwards these calls here by DELEGATECALL, so they run on the
///         vault's own storage and HyperCore account. Both share the platform's part of a fee with the payer's
///         referrer (`_referrerFor`), out of the platform's take.
/// @dev Deployed once and shared by every vault. Kept apart from OpenVault, OpenVaultQueue and OpenVaultStop for the
///      24 KB contract size limit.
contract OpenVaultHolders is OpenVaultBase {
    using SafeERC20 for IERC20;

    /// @dev Lowest share price a deposit is taken at (1e-6 USDC): below it the price has too few digits, and a loss of
    ///      one unit would cost a new depositor a large part of their money.
    uint256 internal constant MIN_DEPOSIT_PRICE = 1e12;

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

    /// @dev The platform's fee on a deposit of `assets`: `platformEntryFeePpm` of it, or nothing while the depositor is
    ///      within the router's `refereeDiscount` of their referral binding (then no referrer's part either).
    function _platformEntryFee(uint256 assets) internal view returns (uint256) {
        (, uint64 discountUntil) = _referralOf(msg.sender);
        return block.timestamp < discountUntil ? 0 : assets * platformEntryFeePpm / PPM;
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
        // The NAV walk also gives the tracked token value no sale can take (`stuck`, as a withdrawal's does).
        (int256 core,,, uint256 stuck) = CoreValuation.valueAndClosable(_perpDexes, _trackedSpots, _coreVaults);
        (uint256 nav, uint256 supply,) = _syncAt(core);
        // Closing costs held back from withdrawals count in full, as if they all stayed: the conservative side for
        // the holders already in, since part comes back to the leavers as refunds. A deposit priced below it could be
        // timed just before a kept hold settles and take part of it; priced at it, the depositor pays at most their
        // share of what is later refunded, which `quotePrices` shows. Held perps count at the side worse for the
        // depositor (longs at the higher of mark and oracle, shorts at the lower), so shares never sell below fair
        // value on a pushed mark (strict mode; an Agent-mode vault holds no active list). Like a withdrawal and
        // `quotePrices`, it reverts while the vault is worth nothing at the side worse for a leaver: the mark skew and
        // the tracked token value no sale can take both off the NAV (`CoreValuation.quoteSkew`'s `down`; review 6: a
        // vault worth its dust alone took deposits priced on the dust). The price itself counts the dust (the `up`
        // side), as before.
        uint256 up;
        {
            uint256 down;
            (up, down,) = CoreValuation.markSkew(_active);
            if (nav <= down + stuck) revert VaultInsolvent();
        }
        nav += totalHeld + up;
        uint256 price = Math.mulDiv(nav, PRICE_SCALE, supply);
        if (price > maxPrice) revert Slippage(maxPrice, price);
        if (price < MIN_DEPOSIT_PRICE) revert VaultInsolvent();
        uint256 platformFee = _platformEntryFee(assets);
        uint256 net = assets - platformFee;
        // The leader's entry fee stays in the vault for those already in: shares are priced as if it were there.
        uint256 entryFee = net * entryFeeBps / BPS;
        shares = Math.mulDiv(net - entryFee, supply, nav + entryFee);
        if (msg.sender != leader && balanceOf(leader) * BPS < (supply + shares) * minLeaderShareBps) {
            revert LeaderShareTooLow(minLeaderShareBps);
        }

        usdc.safeTransferFrom(msg.sender, address(this), assets);
        // The platform's fee, less the part of it that goes to the depositor's own referrer (the leader referrer's
        // when the leader deposits; none for a depositor without one).
        if (platformFee > 0) {
            address referrer = _referrerFor(msg.sender);
            uint256 part = _referralPart(referrer, platformFee, referralEntryShareBps);
            if (part > 0) part = _creditReferral(referrer, msg.sender, FeeKind.Entry, part);
            usdc.safeTransfer(feeRouter, platformFee - part);
        }
        // The price paid per share, fees included: the performance fee counts only gains above it.
        entryPrice[msg.sender] = _blendedEntry(msg.sender, shares, Math.mulDiv(assets, PRICE_SCALE, shares));
        _mint(msg.sender, shares);
        _addHolder(msg.sender);
        if (lockupSeconds > 0) lockedUntil[msg.sender] = uint64(block.timestamp + lockupSeconds);
        depositBlock[msg.sender] = uint64(block.number);
        emit Deposited(msg.sender, net, shares, price);
        // The new USDC pays withdrawals waiting for theirs first; the rest becomes margin.
        _payInOrder(type(uint256).max, ON_THE_SIDE);
        _deployIdle(core);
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
        _sync();
    }

    /*//////////////////////////////////////////////////////////////
                          Distribution after a stop
    //////////////////////////////////////////////////////////////*/

    /// @dev See OpenVault.distribute.
    function distribute(uint256 maxHolders) external nonReentrant returns (uint256 paid) {
        if (!emergency) revert NotEmergency();
        (uint256 heldBefore, uint256 paidBefore) = (totalHeld, cumPaid);
        _settleHolds();
        // Withdrawals requested before the stop keep their fixed amounts and are paid first, refunds of the closing
        // costs they held back with them.
        _payInOrder(type(uint256).max, MAX_PER_CALL);
        uint256 i = distributeCursor;
        // A call that settled holds or paid withdrawals keeps that even while positions still hold the first round.
        if ((paidPerShare == 0 || i >= _holders.length) && !_newRound(heldBefore != totalHeld || paidBefore != cumPaid))
        {
            return 0;
        }
        i = distributeCursor;
        uint256 index = paidPerShare;
        uint256 end = Math.min(i + maxHolders, _holders.length);
        for (; i < end; i++) {
            address holder = _holders[i];
            uint256 shares = balanceOf(holder);
            uint256 last = holderPaidPerShare[holder];
            if (shares == 0 || last == index) continue;
            holderPaidPerShare[holder] = index;
            uint256 gross = Math.mulDiv(shares, index - last, PRICE_SCALE);
            // The performance fee on the holder's own gain, as a withdrawal takes it: on what the payout per share has
            // gone past their entry price.
            uint256 fee = _gainFee(holder, shares, index) - _gainFee(holder, shares, last);
            distributionOwed -= gross;
            _sendOrHold(holder, gross - fee);
            emit Distributed(holder, shares, gross - fee);
            if (fee > 0) {
                uint256 platformFee = fee * platformFeeShareBps / BPS;
                // The holder's own referrer, if any, gets their part of the platform's share, in USDC here.
                address referrer = _referrerFor(holder);
                uint256 part = _referralPart(referrer, platformFee, referralPerfShareBps);
                if (part > 0) part = _creditReferral(referrer, holder, FeeKind.Performance, part);
                _sendOrHold(feeRouter, platformFee - part);
                _sendOrHold(leader, fee - platformFee);
                emit PerformanceFeeTaken(holder, fee - platformFee, platformFee - part, index);
            }
            paid++;
        }
        distributeCursor = i;
    }

    /// @dev After a stop: settles the closing costs withdrawals still hold back, in request order from `_holdCursor`, at
    ///      most ON_THE_SIDE per call among the next 4 × MAX_PER_CALL ids (each settlement writes a refund record; a
    ///      look at an id that holds nothing is one storage read), so `distribute` calls alone resolve every hold. A
    ///      stop spoils every window still open: no baseline is taken after it, and its first closing step (sent
    ///      with the stop itself) counts in `closeSends`, which every measured round compares with its baseline's
    ///      count plus its own sending calls. So each keeps the fixed estimate (a round that sent nothing keeps
    ///      nothing), and none is measured: no settlement here walks the positions. One whose round's last call went
    ///      out in this block waits for a later call, and so do those after it.
    function _settleHolds() internal {
        uint256 id = _holdCursor;
        uint256 end = Math.min(nextWithdrawalId, id + 4 * MAX_PER_CALL);
        uint256 settled;
        for (; id < end && settled < ON_THE_SIDE; id++) {
            if (_closeCost[id].held == 0) continue;
            if (!_settleCost(id)) break;
            settled++;
        }
        _holdCursor = id;
    }

    /// @dev Starts a distribution round when the last one has gone through every holder: the USDC on HyperEVM that
    ///      nobody is owed, shared over all shares. The first waits until nothing above dust is left to close; each
    ///      asks HyperCore for its free USDC, so what is freed or arrives later is paid in a later round. Returns
    ///      whether a round started.
    /// @param progressed The call settled or paid something: returns false rather than reverting `PositionsOpen`, so
    ///        that stands.
    function _newRound(bool progressed) internal returns (bool) {
        bool first = paidPerShare == 0;
        if (first && !CoreValuation.onlyDust(_perpDexes, _trackedSpots, _coreVaults, DUST_USD)) {
            if (progressed) return false;
            revert PositionsOpen();
        }
        // After a stop a measurement settles at once (kept unmeasured if the stop spoiled it), freeing funds requests.
        _settleOpen();
        _requestFunds(type(uint256).max);
        uint256 idle = idleAssets();
        uint256 supply = totalSupply();
        uint256 add = Math.mulDiv(idle, PRICE_SCALE, supply);
        if (add == 0 || (!first && idle < DUST_USD)) return false;
        paidPerShare += add;
        uint256 setAside = Math.mulDiv(add, supply, PRICE_SCALE);
        distributionOwed += setAside;
        distributeCursor = 0;
        emit DistributionRound(paidPerShare, setAside);
        return true;
    }

    /// @dev Performance fee in USDC on `holder`'s `shares` paid `price` each: performanceFeeBps of the gain above
    ///      their entry price. The leader and the platform pay none on their own shares.
    function _gainFee(address holder, uint256 shares, uint256 price) internal view returns (uint256) {
        uint256 entry = entryPrice[holder];
        if (performanceFeeBps == 0 || price <= entry || holder == leader || holder == feeRouter) return 0;
        return Math.mulDiv(shares, (price - entry) * performanceFeeBps, PRICE_SCALE * BPS);
    }
}
