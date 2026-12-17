// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Permit.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";

import {CoreOrders} from "./libraries/CoreOrders.sol";
import {CoreValuation} from "./libraries/CoreValuation.sol";
import {CloseCost, TradingMode, Withdrawal} from "./types/VaultTypes.sol";

import {OpenVaultBase} from "./OpenVaultBase.sol";

/// @title OpenVaultQueue
/// @notice The vault's deposits, withdrawals and the distribution after a stop. OpenVault forwards these calls here
///         by DELEGATECALL, so they run on the vault's own storage. A deposit mints its shares at once; a withdrawal
///         fixes its amount at once and is paid in request order: in the same call when HyperEVM holds the USDC,
///         otherwise by any later call once the USDC asked from HyperCore lands (a block later).
/// @dev Deployed once and shared by every vault. Kept apart from OpenVault for the 24 KB contract size limit.
contract OpenVaultQueue is OpenVaultBase {
    using SafeERC20 for IERC20;

    /// @dev Withdrawals a deposit pays on the side with the USDC it brings, before the rest goes to HyperCore.
    uint256 internal constant ON_THE_SIDE = 5;
    /// @dev Lowest share price a deposit is taken at (1e-6 USDC): below it the price has too few digits, and a loss of
    ///      one unit would cost a new depositor a large part of their money.
    uint256 internal constant MIN_DEPOSIT_PRICE = 1e12;
    /// @dev `CloseCost.sentBlock` of closes sent in a window that cannot be measured: the worst case is kept.
    uint64 internal constant UNMEASURED = type(uint64).max;
    /// @dev Strict mode: deposits and withdrawals wait while a market the vault holds trades its mark further than this
    ///      from the oracle, since the share price values positions at the mark.
    uint256 internal constant MARK_BAND_BPS = 100;

    /*//////////////////////////////////////////////////////////////
                                Deposits
    //////////////////////////////////////////////////////////////*/

    /// @dev See OpenVault.deposit.
    function deposit(uint256 assets, uint256 maxPrice) external nonReentrant returns (uint256 shares) {
        return _deposit(assets, maxPrice);
    }

    /// @dev See OpenVault.depositWithPermit.
    function depositWithPermit(uint256 assets, uint256 maxPrice, uint256 deadline, uint8 v, bytes32 r, bytes32 s)
        external
        nonReentrant
        returns (uint256 shares)
    {
        // A permit someone already used (front-run) fails, but leaves the allowance it set: go on with it.
        try IERC20Permit(address(usdc)).permit(msg.sender, address(this), assets, deadline, v, r, s) {} catch {}
        return _deposit(assets, maxPrice);
    }

    function _deposit(uint256 assets, uint256 maxPrice) internal returns (uint256 shares) {
        _notEmergency();
        _whenActivated();
        if (assets == 0) revert ZeroAmount();
        // A tracked token whose oracle fails counts as zero: shares sold meanwhile would be too cheap.
        if (!CoreValuation.spotOraclesOk(_trackedSpots)) revert OracleUnavailable();
        _requireMarksNearOracle();
        (uint256 nav, uint256 supply,) = _sync();
        // Closing costs held back from withdrawals mostly stay in the vault: a deposit pays for its share of them.
        nav += totalHeld;
        uint256 price = Math.mulDiv(nav, PRICE_SCALE, supply);
        if (price > maxPrice) revert Slippage(maxPrice, price);
        if (price < MIN_DEPOSIT_PRICE) revert VaultInsolvent();
        uint256 platformFee = assets * platformEntryFeeBps / BPS;
        uint256 net = assets - platformFee;
        // The leader's entry fee stays in the vault for those already in: shares are priced as if it were there.
        uint256 entryFee = net * entryFeeBps / BPS;
        shares = Math.mulDiv(net - entryFee, supply, nav + entryFee);
        if (msg.sender != leader && balanceOf(leader) * BPS < (supply + shares) * minLeaderShareBps) {
            revert LeaderShareTooLow(minLeaderShareBps);
        }

        usdc.safeTransferFrom(msg.sender, address(this), assets);
        if (platformFee > 0) usdc.safeTransfer(feeRouter, platformFee);
        // The price paid per share, fees included: the performance fee counts only gains above it.
        entryPrice[msg.sender] = _blendedEntry(msg.sender, shares, Math.mulDiv(assets, PRICE_SCALE, shares));
        _mint(msg.sender, shares);
        _addHolder(msg.sender);
        if (lockupSeconds > 0) lockedUntil[msg.sender] = uint64(block.timestamp + lockupSeconds);
        depositBlock[msg.sender] = uint64(block.number);
        emit Deposited(msg.sender, net, shares, price);
        // The new USDC pays withdrawals waiting for theirs first; the rest becomes margin.
        _payInOrder(type(uint256).max, ON_THE_SIDE);
        _deployIdle();
    }

    /*//////////////////////////////////////////////////////////////
                               Withdrawals
    //////////////////////////////////////////////////////////////*/

    /// @dev See OpenVault.withdraw.
    function withdraw(uint256 shares, uint256 minAssets, uint32[] calldata markets)
        external
        nonReentrant
        returns (uint256 id)
    {
        // After a stop every holder is paid the same amount per share by `distribute`.
        _notEmergency();
        _whenActivated();
        if (shares == 0) revert ZeroAmount();
        if (block.timestamp < lockedUntil[msg.sender]) revert SharesLocked(lockedUntil[msg.sender]);
        // Not while the holder's own deposit may still be on its way to HyperCore.
        uint256 readyBlock = depositBlock[msg.sender] + CORE_CREDIT_BLOCKS;
        if (block.number <= readyBlock) revert NotReady(readyBlock + 1);
        _requireMarksNearOracle();
        (, uint256 supply, uint256 price) = _sync();
        shares -= _payPerformanceFee(shares, price);
        uint256 gross = Math.mulDiv(shares, price, PRICE_SCALE);
        if (gross < MIN_WITHDRAWAL && shares != balanceOf(msg.sender)) revert BelowMinimum(MIN_WITHDRAWAL);
        uint256 closeNotional = _closeNotional(shares, gross, supply, price);
        (uint256 fee, uint256 held) = _closeCharge(closeNotional, gross);
        uint256 assets = gross - fee - held;
        if (assets < minAssets) revert Slippage(assets, minAssets);

        // The leader's minimum share applies to the burn (_update).
        _burn(msg.sender, shares);
        id = _record(msg.sender, shares, price, assets);
        emit Withdrawn(id, msg.sender, shares, assets, closeNotional, fee + held, price);
        if (held > 0) {
            // Owed to nobody yet: the closes' actual cost stays in the vault, the rest goes back to the withdrawer.
            _closeCost[id].held = uint128(held);
            totalOwed += held;
            totalHeld += held;
        }

        _payOrClose(id, markets, closeNotional > 0, supply);
    }

    /// @dev What a withdrawal pays for closing `closeNotional` of positions for itself, out of `gross`: the leader's
    ///      close fee, kept by the vault, and the worst-case slippage and taker fee, held back until the closes'
    ///      actual cost is measured (Strict mode). An Agent-mode vault's key trades any market at any time, so the
    ///      cost cannot be told apart from its trades: it pays the base taker fee and no slippage.
    function _closeCharge(uint256 closeNotional, uint256 gross) internal view returns (uint256 fee, uint256 held) {
        bool strict = mode == TradingMode.Strict;
        fee = Math.min(closeNotional * (closeFeeBps + (strict ? 0 : TAKER_FEE_BPS)) / BPS, gross);
        if (strict) held = Math.min(closeNotional * (closeSlippageBps + TAKER_FEE_BPS) / BPS, gross - fee);
    }

    /// @dev Strict mode: the marks of the markets the vault holds are within MARK_BAND_BPS of their oracles.
    function _requireMarksNearOracle() internal view {
        if (mode == TradingMode.Strict) CoreOrders.requireMarksNearOracle(_markets, MARK_BAND_BPS);
    }

    /// @dev Moves the performance fee on the caller's gain, as shares, to the leader and the platform; returns it.
    function _payPerformanceFee(uint256 shares, uint256 price) internal returns (uint256 fee) {
        fee = _performanceFeeShares(msg.sender, shares, price);
        if (fee == 0) return 0;
        uint256 platformShares = fee * platformFeeShareBps / BPS;
        // Past the no-transfer rule in _update; the lock was checked by withdraw and the caller is not the leader.
        if (platformShares > 0) {
            ERC20._update(msg.sender, feeRouter, platformShares);
            _addHolder(feeRouter);
        }
        ERC20._update(msg.sender, leader, fee - platformShares);
        emit PerformanceFeeTaken(msg.sender, fee - platformShares, platformShares, price);
    }

    /// @dev Pays withdrawal `id` now if HyperEVM holds the USDC (in request order); otherwise starts closing its
    ///      share of positions when it must, and asks HyperCore for the USDC the queue needs.
    function _payOrClose(uint256 id, uint32[] calldata markets, bool closes, uint256 supply) internal {
        _payInOrder(id, MAX_PER_CALL);
        Withdrawal storage withdrawal = withdrawals[id];
        if (closes && !withdrawal.paid) {
            uint256 shares = withdrawal.shares;
            (withdrawal.closeNum, withdrawal.closeDen, withdrawal.round) =
            (SafeCast.toUint128(shares), SafeCast.toUint128(supply), 1);
            withdrawal.roundAt = uint64(block.timestamp);
            _sendCloses(id, markets, 1, shares, supply);
        }
        // Paid at once with no closes sent (nothing is charged), or closes that cannot be measured (the worst case).
        if (_settleCost(id)) _payInOrder(nextWithdrawalId - 1, MAX_PER_CALL);
        _requestFunds(totalOwed);
    }

    /// @dev Notional of positions a withdrawal of `shares` (worth `gross`) closes: none, unless it is over what free
    ///      USDC can pay after earlier withdrawals, or with the holder's other withdrawals that closed nothing this
    ///      UNCLOSED_WINDOW over UNCLOSED_WITHDRAWAL_BPS of their own position. Then its share of every position.
    function _closeNotional(uint256 shares, uint256 gross, uint256 supply, uint256 price) internal returns (uint256) {
        uint256 cash = _freeCash();
        uint256 free = cash > totalOwed ? cash - totalOwed : 0;
        if (block.timestamp >= unclosedSince[msg.sender] + UNCLOSED_WINDOW) {
            (unclosedOut[msg.sender], unclosedSince[msg.sender]) = (0, uint64(block.timestamp));
        }
        // The holder's own allowance, so nobody can use it up for others: their position when the window started
        // (what they hold now, these shares included, plus what they took out without closing since). The leader always
        // closes their share, so they cannot leave on free USDC just before stopping the vault.
        uint256 out = unclosedOut[msg.sender];
        uint256 position = Math.mulDiv(balanceOf(msg.sender), price, PRICE_SCALE) + out;
        if (msg.sender != leader && gross <= free && (out + gross) * BPS <= position * UNCLOSED_WITHDRAWAL_BPS) {
            unclosedOut[msg.sender] = out + gross;
            return 0;
        }
        return Math.mulDiv(CoreValuation.closableValue(_perpDexes, _trackedSpots), shares, supply);
    }

    /// @dev Records a withdrawal owed `assets` to `owner`, last in the payment order.
    function _record(address owner, uint256 shares, uint256 price, uint256 assets) internal returns (uint256 id) {
        id = nextWithdrawalId++;
        Withdrawal storage withdrawal = withdrawals[id];
        withdrawal.owner = owner;
        withdrawal.requestedAt = uint64(block.timestamp);
        withdrawal.shares = shares;
        withdrawal.price = price;
        withdrawal.assets = assets;
        totalOwed += assets;
        cumOwed += assets;
        withdrawal.cumAssets = cumOwed;
    }

    /// @dev See OpenVault.processWithdrawal.
    function processWithdrawal(uint256 id, uint32[] calldata markets) external nonReentrant {
        if (id >= nextWithdrawalId) revert UnknownWithdrawal();
        Withdrawal storage withdrawal = withdrawals[id];
        // Its closes' actual cost first: a refund is a new withdrawal record, paid in the same pass.
        _payInOrder(_settleCost(id) ? nextWithdrawalId - 1 : id, MAX_PER_CALL);
        // Not enough on HyperEVM: close what free USDC can no longer cover. Already paid (here or by someone else's
        // call): no error for whoever pressed.
        if (!withdrawal.paid && withdrawal.cumAssets - cumPaid > _freeCash() && markets.length > 0) {
            _closeFor(id, markets, false);
        }
        // Then ask HyperCore for the free USDC the queue still needs; it lands a block later and any later call pays.
        _requestFunds(totalOwed);
    }

    /// @dev Settles what withdrawal `id` held back for closing (if anything): its closes' actual cost stays in the
    ///      vault and the rest is owed back to its owner as a new withdrawal record. The cost is measured only
    ///      while nothing but these closes changed the perp accounts, so it can never include someone else's
    ///      trading: from the request block, the realised USD of every perp dex (plus USD the contract moved to
    ///      spot, both as of a block's start) must have grown by what the closes would add at the request block's
    ///      mark, less the cost; every position of the vault must be exactly where the closes, filled in full, leave
    ///      it; no strict order was sent within CORE_CREDIT_BLOCKS before or since, nor any other closes, perp USD
    ///      moves or deposits to HyperCore since; and no funding hour has passed (funding is paid every hour,
    ///      knowledge M6). Closes that cannot be measured keep the whole worst case, so a withdrawer gains nothing by
    ///      making them so, except when the leader's orders did it and the withdrawer is someone else; with none sent
    ///      nothing is kept. Returns whether it settled.
    function _settleCost(uint256 id) internal returns (bool) {
        CloseCost storage hold = _closeCost[id];
        uint256 held = hold.held;
        if (held == 0) return false;
        uint256 sentBlock = hold.sentBlock;
        uint256 cost = sentBlock == 0 ? 0 : held;
        if (sentBlock != 0 && sentBlock != UNMEASURED) {
            if (block.number == sentBlock) return false;
            (uint256 out, uint256 outBlock) = _perpOutBefore();
            if (
                lastOrderBlock + CORE_CREDIT_BLOCKS < sentBlock && closeSends == hold.closeSends
                    && block.timestamp / 1 hours == hold.sentAt / 1 hours && outBlock <= sentBlock
                    && pendingToCoreBlock < sentBlock
            ) {
                if (CoreOrders.positionsHash(_markets) == hold.positions) {
                    int256 spent = hold.expected - (CoreValuation.rawUsd(_perpDexes) + int256(out) - hold.rawBase);
                    cost = spent > 0 ? Math.min(uint256(spent), held) : 0;
                } else if (block.number < sentBlock + CORE_CREDIT_BLOCKS) {
                    // The closes may still be on their way (knowledge W5): measure later.
                    return false;
                }
            }
            // The leader's own orders spoiled the window: they cannot make someone else's exit pay the worst case.
            if (lastOrderBlock + CORE_CREDIT_BLOCKS >= sentBlock && withdrawals[id].owner != leader) cost = 0;
        }
        delete _closeCost[id];
        totalOwed -= held;
        totalHeld -= held;
        uint256 refund = held - cost;
        uint256 refundId;
        if (refund > 0) {
            Withdrawal storage withdrawal = withdrawals[id];
            refundId = _record(withdrawal.owner, 0, withdrawal.price, refund);
            withdrawals[refundId].tried = true;
        }
        emit CloseCostSettled(id, cost, refund, refundId);
        return true;
    }

    /// @dev See OpenVault.closeFor.
    function closeFor(uint256 id, uint32[] calldata markets) external nonReentrant {
        _closeFor(id, markets, true);
    }

    /// @param strict Revert when there is nothing to close or a retry is not due yet (closeFor); otherwise return.
    function _closeFor(uint256 id, uint32[] calldata markets, bool strict) internal {
        Withdrawal storage withdrawal = withdrawals[id];
        uint256 free = _freeCash();
        uint256 owed = withdrawal.cumAssets - cumPaid;
        if (withdrawal.owner == address(0) || withdrawal.paid || owed <= free) {
            if (strict) revert NothingToClose();
            return;
        }
        // A withdrawal closes for its own part of what is missing, so many small ones cannot each close the whole
        // shortfall in one block.
        uint256 missing = Math.min(owed - free, withdrawal.assets);

        // Round 0: made without closing, but the free USDC it counted on is gone (the leader traded it, or it went
        // to earlier withdrawals). It closes what is missing like a retry, with no further fee. A strict vault sends
        // a whole round at once; an Agent-mode one market by market, as listed.
        uint32 round = withdrawal.round;
        // An Agent-mode round counts as done only for a call that lists markets, so calls listing none cannot widen
        // the band round after round without closing anything.
        bool roundDone =
            round == 0 || (_restClosedInRound[id] == round && (mode == TradingMode.Strict || markets.length > 0));
        for (uint256 i = 0; roundDone && round != 0 && mode == TradingMode.Agent && i < markets.length; i++) {
            roundDone = _closedInRound[id][markets[i]] == round;
        }
        if (roundDone) {
            // Everything listed was sent this round and USDC is still missing: after the orders had time to land,
            // close what is missing (plus a margin) from every position by the same fraction.
            uint256 readyAt = withdrawal.roundAt + CLOSE_RETRY_DELAY;
            int256 core = CoreValuation.coreValue(_perpDexes, _trackedSpots, _coreVaults);
            uint256 closable = core > int256(_coreFree()) ? uint256(core) - _coreFree() : 0;
            if ((round != 0 && block.timestamp < readyAt) || closable == 0) {
                if (!strict) return;
                if (closable == 0) revert NothingToClose();
                revert NotReady(readyAt);
            }
            round++;
            withdrawal.round = round;
            withdrawal.closeNum = uint128(Math.min(missing * (BPS + CLOSE_RETRY_BUFFER_BPS) / BPS, closable));
            withdrawal.closeDen = uint128(closable);
            withdrawal.roundAt = 0;
        }
        if (withdrawal.roundAt == 0) withdrawal.roundAt = uint64(block.timestamp);
        _sendCloses(id, markets, round, withdrawal.closeNum, withdrawal.closeDen);
    }

    /// @dev Closes `num / den` of every market not yet closed for `id` in `round`, and of the spot and HyperCore vault
    ///      balances once per round: in a strict vault its own markets, all at once, whatever the caller lists; in an
    ///      Agent-mode vault (markets open) the listed ones. Each retry round widens the price band by
    ///      `closeSlippageBps`, up to CLOSE_SLIPPAGE_CAP_BPS, so a band too narrow for the book cannot stall it.
    function _sendCloses(uint256 id, uint32[] calldata markets, uint32 round, uint256 num, uint256 den) internal {
        uint256 band = Math.min(uint256(closeSlippageBps) * round, CLOSE_SLIPPAGE_CAP_BPS);
        uint256 closed;
        bool tried;
        if (mode == TradingMode.Strict) {
            if (_restClosedInRound[id] == round) return;
            closed = _closeOwnMarkets(id, round, num, den, band);
            tried = true;
        } else {
            for (uint256 i = 0; i < markets.length; i++) {
                if (_closedInRound[id][markets[i]] == round) continue;
                _closedInRound[id][markets[i]] = round;
                closed += CoreOrders.closePerp(markets[i], num, den, band, round > 1, false);
            }
            // A round that closes nothing while perp positions are open cannot make the withdrawal overdue.
            tried = closed > 0 || CoreValuation.perpNotional(_perpDexes) == 0;
        }
        if (tried) withdrawals[id].tried = true;
        closeSends++;
        lastCloseBlock = uint64(block.number);
        if (_restClosedInRound[id] != round) {
            _restClosedInRound[id] = round;
            closed += CoreOrders.closeRest(_trackedSpots, _coreVaults, num, den, band);
        }
        emit PositionsReduced(id, msg.sender, closed, round);
    }

    /// @dev Strict mode: closes `num / den` of every market of the vault and, for a first round that holds back a
    ///      closing cost, records what measures it (see `_settleCost`), or marks it unmeasurable while other closes,
    ///      perp USD moves or a deposit may still be landing.
    function _closeOwnMarkets(uint256 id, uint32 round, uint256 num, uint256 den, uint256 band)
        internal
        returns (uint256 closed)
    {
        CloseCost storage hold = _closeCost[id];
        if (round != 1 || hold.held == 0) {
            (closed,,) = CoreOrders.closeAll(_markets, num, den, band, round > 1);
            return closed;
        }
        (uint256 out, uint256 outBlock) = _perpOutBefore();
        if (
            lastCloseBlock + CORE_CREDIT_BLOCKS >= block.number || outBlock + CORE_CREDIT_BLOCKS >= block.number
                || _settleInFlight()
        ) {
            hold.sentBlock = UNMEASURED;
            (closed,,) = CoreOrders.closeAll(_markets, num, den, band, false);
            return closed;
        }
        hold.rawBase = int128(CoreValuation.rawUsd(_perpDexes) + int256(out));
        int256 expected;
        (closed, expected, hold.positions) = CoreOrders.closeAll(_markets, num, den, band, false);
        hold.expected = int128(expected);
        hold.sentBlock = uint64(block.number);
        hold.sentAt = uint64(block.timestamp);
        hold.closeSends = closeSends + 1;
    }

    /// @dev `perpOut` as of this block's start, and the last block before this one that moved perp USD to spot.
    function _perpOutBefore() internal view returns (uint256, uint256) {
        return perpOutBlock == block.number ? (_perpOutStart, _perpOutPrevBlock) : (perpOut, perpOutBlock);
    }
}
