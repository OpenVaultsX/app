// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

import {CoreOrders} from "./libraries/CoreOrders.sol";
import {CoreValuation} from "./libraries/CoreValuation.sol";
import {CloseArgs, CloseCost, CloseResult, PlatformTunables, TradingMode, Withdrawal} from "./types/VaultTypes.sol";

import {OpenVaultBase} from "./OpenVaultBase.sol";

/// @title OpenVaultQueue
/// @notice The vault's withdrawals (pricing, the closes they send and their closing costs) and the distribution after
///         a stop. OpenVault forwards these calls here by DELEGATECALL, so they run on the vault's own storage. A
///         withdrawal fixes its amount at once and is paid in request order: in the same call when HyperEVM holds the
///         USDC, otherwise by any later call once the USDC asked from HyperCore lands (a block later). Deposits run in
///         OpenVaultStop (size).
/// @dev Deployed once and shared by every vault. Kept apart from OpenVault for the 24 KB contract size limit.
contract OpenVaultQueue is OpenVaultBase {
    /// @dev `CloseCost.sentBlock` of a first round whose window cannot be measured: it keeps `CloseCost.keep`.
    uint64 internal constant UNMEASURED = type(uint64).max;
    /// @dev `CloseCost.sentBlock` of a first round that has no baseline yet.
    uint64 internal constant PENDING = type(uint64).max - 1;
    /// @dev `CloseCost.sentBlock` of a first round that has its baseline and is going out, call by call.
    uint64 internal constant SENDING = type(uint64).max - 2;
    /// @dev Share of the hold a round that cannot be measured keeps: one fixed estimate for every withdrawer alike,
    ///      leader or not, whatever spoiled the window (the leader's orders, a funding hour, a partial fill, a token
    ///      someone sent to the account). Half the worst case, which assumes every order fills at the edge of its
    ///      band: a leaver gains by an unmeasured window only when the real cost is above half the band, and whoever
    ///      spoils someone else's window gains at most their share of the other half.
    uint256 internal constant UNMEASURED_KEEP_BPS = 5000;
    /// @dev Most a round that cannot be measured keeps, in basis points of what the withdrawal is worth. A measured
    ///      cost is charged in full: the hold is the whole worst case (`closeSlippageBps` + taker fee on the close
    ///      notional), refunded down to what the closes cost.
    uint256 internal constant MAX_HOLD_BPS = 500;
    /// @dev `CloseResult.notional` of a strict call that sent nothing: it must wait, or it settled another
    ///      withdrawal's closing cost instead (no revert, so that settlement stands).
    uint256 internal constant WAIT = type(uint256).max;
    uint256 internal constant SETTLED = type(uint256).max - 1;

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
        {
            // Not while the holder's own deposit may still be on its way to HyperCore.
            uint256 readyBlock = depositBlock[msg.sender] + _creditBlocks();
            if (block.number <= readyBlock) revert NotReady(readyBlock + 1);
        }
        Exit memory e = _exitQuote();
        uint256 burned = shares - _payPerformanceFee(shares, e.price);
        uint256 gross = Math.mulDiv(burned, e.price, PRICE_SCALE);
        {
            uint256 minimum = _tunables().minWithdrawal;
            if (gross < minimum && burned != balanceOf(msg.sender)) revert BelowMinimum(minimum);
        }
        // Every withdrawal closes its share of every position, so the holders who stay keep the vault's leverage, and
        // pays for the slices that reach the exchange minimum (smaller ones are skipped and cost nothing). The slices
        // are sized on the shares it burns, as its closes are: the performance fee's shares stay in the vault.
        uint256 closeNotional = _slices(e.spots, burned, e.supply)
            + (mode == TradingMode.Strict
                    ? _perpSlices(e.perps, burned, e.supply)
                    : Math.mulDiv(e.perpNotional, burned, e.supply));
        (uint256 fee, uint256 held) = _closeCharge(closeNotional, gross);
        uint256 assets = gross - fee - held;
        if (assets < minAssets) revert Slippage(assets, minAssets);

        // The leader's minimum share applies to the burn (_update).
        _burn(msg.sender, burned);
        id = _record(msg.sender, burned, e.price, assets);
        emit Withdrawn(id, msg.sender, burned, assets, closeNotional, fee + held, e.price);
        if (held > 0) {
            // Owed to nobody yet: the closes' actual cost stays in the vault, the rest goes back to the withdrawer.
            CloseCost storage hold = _closeCost[id];
            hold.held = uint128(held);
            hold.keep = uint120(Math.min(held * UNMEASURED_KEEP_BPS / BPS, gross * MAX_HOLD_BPS / BPS));
            totalOwed += held;
            totalHeld += held;
        }

        _payOrClose(id, markets, closeNotional > 0, e.supply);
    }

    /// @dev A withdrawal's price and what its closes would sell: the perp notional of every dex (Agent mode), each held
    ///      perp's size and close price (packed, `_active` order; Strict mode) and each tracked token's value.
    struct Exit {
        uint256 supply;
        uint256 price;
        uint256 perpNotional;
        uint256[] perps;
        uint256[] spots;
    }

    /// @dev Prices a withdrawal: the NAV with held perps at the side worse for the leaver (longs at the lower of mark
    ///      and oracle, shorts at the higher), so a pushed mark pays nobody out of the holders who stay (the drawdown
    ///      checkpoint keeps the mark price), and from the same walks what its closes would sell.
    function _exitQuote() internal returns (Exit memory e) {
        e.supply = totalSupply();
        int256 core;
        (core, e.perpNotional, e.spots) = CoreValuation.valueAndClosable(_perpDexes, _trackedSpots, _coreVaults);
        (uint256 nav,,) = _syncAt(core);
        uint256 down;
        (, down, e.perps) = CoreValuation.markSkew(_active);
        if (nav <= down) revert VaultInsolvent();
        e.price = Math.mulDiv(nav - down, PRICE_SCALE, e.supply);
    }

    /// @dev Notional of the `num / den` slices of the token values `notionals` that reach the exchange minimum (smaller
    ///      ones are not sold, so nothing is charged for them).
    function _slices(uint256[] memory notionals, uint256 num, uint256 den) internal pure returns (uint256 sum) {
        for (uint256 i = 0; i < notionals.length; i++) {
            uint256 slice = Math.mulDiv(notionals[i], num, den);
            if (slice >= DUST_USD) sum += slice;
        }
    }

    /// @dev The same for perp positions (`CoreValuation.markSkew`'s size and price, packed): whole size units at the
    ///      price the close is banded from, as `CoreOrders.closeRound` sizes them.
    function _perpSlices(uint256[] memory closes, uint256 num, uint256 den) internal pure returns (uint256 sum) {
        for (uint256 i = 0; i < closes.length; i++) {
            uint256 slice = Math.mulDiv(closes[i] >> 128, num, den) * uint128(closes[i]);
            if (slice >= DUST_USD) sum += slice;
        }
    }

    /// @dev What a withdrawal pays for closing `closeNotional` of positions for itself, out of `gross`: the leader's
    ///      close fee, kept by the vault, and the worst-case slippage and taker fee, held back until the closes'
    ///      actual cost is measured (Strict mode). An Agent-mode vault's key trades any market at any time, so the
    ///      cost cannot be told apart from its trades: it pays the base taker fee and no slippage.
    function _closeCharge(uint256 closeNotional, uint256 gross) internal view returns (uint256 fee, uint256 held) {
        if (closeNotional == 0) return (0, 0);
        bool strict = mode == TradingMode.Strict;
        uint256 taker = _tunables().takerFeeBps;
        fee = Math.min(closeNotional * (closeFeeBps + (strict ? 0 : taker)) / BPS, gross);
        if (strict) held = Math.min(closeNotional * (closeSlippageBps + taker) / BPS, gross - fee);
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

    /// @dev Pays withdrawal `id` now as far as HyperEVM holds the USDC (in request order, at most ON_THE_SIDE
    ///      payments, so a backlog cannot push the call past a small block), starts closing its share of positions
    ///      (paid or not) and asks HyperCore for the USDC the queue needs. A strict vault sends the round here only
    ///      when it holds at most CLOSES_PER_CALL active assets (this call's own walks over them take most of a
    ///      block otherwise); `processWithdrawal` and `closeFor` send it otherwise. A strict round that holds back a
    ///      cost is measured over all its calls (`PENDING` until its first call goes out).
    function _payOrClose(uint256 id, uint32[] calldata markets, bool closes, uint256 supply) internal {
        // A call that sends the whole round itself pays one withdrawal on the side at most (gas, ON_THE_SIDE).
        bool inCall = closes && (mode == TradingMode.Agent || _active.length + _trackedSpots.length <= CLOSES_PER_CALL);
        uint256 side = inCall ? 1 : ON_THE_SIDE;
        _payInOrder(id, side);
        Withdrawal storage withdrawal = withdrawals[id];
        if (closes) {
            uint256 shares = withdrawal.shares;
            (withdrawal.closeNum, withdrawal.closeDen, withdrawal.round) =
            (SafeCast.toUint128(shares), SafeCast.toUint128(supply), 1);
            withdrawal.roundAt = uint64(block.timestamp);
            if (_closeCost[id].held != 0) _closeCost[id].sentBlock = PENDING;
            if (inCall) _sendCloses(id, markets, 1, shares, supply);
        }
        // A round that went out in this call with nothing to send settles at once.
        if (_settleCost(id)) _payInOrder(nextWithdrawalId - 1, side);
        _requestFunds(totalOwed);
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
        // Its closes' actual cost first: a refund is a new withdrawal record, paid in the same pass. A call that may go
        // on with a closing round (its own, or the partly sent or measured one `_closeFor` redirects it to, which may
        // also settle a measurement) pays fewer, so both fit a small block.
        bool rounds = _restClosedInRound[id] != withdrawal.round || _walk.id != 0 || _measuring != 0;
        _payInOrder(_settleCost(id) ? nextWithdrawalId - 1 : id, rounds ? ON_THE_SIDE : MAX_PER_CALL);
        // Go on with a strict round that needs more calls; or, not enough on HyperEVM, close what free USDC can no
        // longer cover (a strict vault closes its own markets, so it needs no list). Already paid (here or by
        // someone else's call): no error for whoever pressed.
        if (
            rounds
                || (!withdrawal.paid
                    && withdrawal.cumAssets - cumPaid > _freeCash()
                    && (markets.length > 0 || mode == TradingMode.Strict))
        ) {
            _closeFor(id, markets, false);
        }
        // Then ask HyperCore for the free USDC the queue still needs; it lands a block later and any later call pays.
        _settleOpen();
        _requestFunds(totalOwed);
    }

    /// @dev Settles the closing-cost measurement in progress if it can: nothing leaves HyperCore while one runs. After a
    ///      stop the slot frees once its cost is settled, even if the round's rest never goes out (the stop closes it):
    ///      a round kept unmeasured before it was out would otherwise hold it until someone sent its last chunk, and
    ///      no funds request, so no `distribute` round, could bring HyperCore's USDC over.
    function _settleOpen() internal {
        uint256 open = _measuring;
        if (open == 0) return;
        _settleCost(open - 1);
        if (emergency && _closeCost[open - 1].held == 0) _measuring = 0;
    }

    /// @dev Settles what withdrawal `id` held back for closing (if anything): its closes' actual cost stays in the
    ///      vault and the rest is owed back to its owner as a new withdrawal record. The cost is measured over the
    ///      whole first round, however many calls it took, and only while nothing but its own orders changed the
    ///      account: from the baseline before its first call, the account's USD where its orders add it
    ///      (`CoreValuation.roundCost`: realised USD of every perp dex with HyperCore vault equity for perp closes,
    ///      spot USDC for token sales, all as of a block's start) must have grown by what its orders add at their send
    ///      blocks' prices, less the cost, and by no more (USDC someone sent keeps the fixed estimate; a place its
    ///      orders do not add to is not read); every perp position and token balance
    ///      must be exactly where its orders, filled in full, leave them; no strict order or leader USD move came
    ///      within `coreCreditBlocks` before the baseline or since, nor any other close or stop step (`closeSends`
    ///      counted from the baseline, before, between or after the round's own calls), funds request or deposit to
    ///      HyperCore; and no funding hour has passed (funding is paid every hour, knowledge M6). Only one
    ///      measurement runs at a time (`_measuring`), and while it does no other withdrawal's closes, no funds
    ///      request and no deposit go out, so only the leader, the stop, a funding hour, a partial fill or a token
    ///      someone sends can spoil it. A window that cannot be measured keeps one fixed estimate (`keep`) from
    ///      every withdrawer alike; a round that sent nothing keeps nothing. Returns whether it settled.
    function _settleCost(uint256 id) internal returns (bool) {
        CloseCost storage hold = _closeCost[id];
        uint256 held = hold.held;
        if (held == 0) return false;
        uint256 sentBlock = hold.sentBlock;
        // A round with more to send settles only after a stop (whose closes spoil its window anyway).
        if (sentBlock >= SENDING && sentBlock != UNMEASURED && !emergency) return false;
        uint256 cost = sentBlock == 0 ? 0 : hold.keep;
        if (sentBlock != 0 && sentBlock < SENDING) {
            if (block.number == sentBlock) return false;
            uint256 window = _creditBlocks();
            uint256 base = hold.baseBlock;
            if (
                lastOrderBlock + window < base && closeSends == hold.closeSends && lastFundsRequestBlock < base
                    && pendingToCoreBlock < base && block.timestamp / 1 hours == hold.sentAt / 1 hours
            ) {
                if (CoreOrders.positionsHash(_active, _trackedSpots) == hold.positions) {
                    // -1: USDC its orders cannot explain arrived; it keeps the fixed estimate.
                    int256 spent = CoreValuation.roundCost(hold, _perpDexes, _coreVaults);
                    if (spent >= 0) cost = Math.min(uint256(spent), held);
                    _landedThrough = uint64(sentBlock);
                } else if (block.number < sentBlock + window) {
                    // The orders may still be on their way (knowledge W5): measure later.
                    return false;
                }
            }
        }
        // The slot frees once the round is out too (or at once after a stop), so no later close of it lands in the
        // next measurement's window.
        if (_measuring == id + 1 && (emergency || _restClosedInRound[id] == withdrawals[id].round)) _measuring = 0;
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
        if (id >= nextWithdrawalId) revert UnknownWithdrawal();
        _closeFor(id, markets, true);
    }

    /// @param reverts Revert when there is nothing to close or a retry is not due yet (closeFor); otherwise return.
    function _closeFor(uint256 id, uint32[] calldata markets, bool reverts) internal {
        // One measured round at a time: while another withdrawal's round is still going out, any call goes on with
        // that one (anyone may send it), so no round waits on a caller who never comes.
        uint256 open = _measuring;
        if (open != 0 && _restClosedInRound[open - 1] != withdrawals[open - 1].round) id = open - 1;
        // Likewise with a strict round partly sent (only one at a time: its calls go on where the last one stopped).
        open = _walk.id;
        if (open != 0) id = open - 1;
        Withdrawal storage withdrawal = withdrawals[id];
        uint32 round = withdrawal.round;
        // A strict round that needs more calls goes on whatever was paid meanwhile: the withdrawal's share of the
        // positions was settled when it was made, as if the round had gone out with it. (An Agent-mode round is
        // marked done by its first call.)
        if (_restClosedInRound[id] != round) {
            if (!_sendCloses(id, markets, round, withdrawal.closeNum, withdrawal.closeDen) && reverts) {
                revert NotReady(block.number + 1);
            }
            return;
        }
        uint256 free = _freeCash();
        // Paid: nothing owed (its `cumAssets` may be below `cumPaid` by now).
        uint256 owed = withdrawal.paid ? 0 : withdrawal.cumAssets - cumPaid;
        if (withdrawal.owner == address(0) || owed <= free) {
            if (reverts) revert NothingToClose();
            return;
        }
        // A withdrawal closes for its own part of what is missing, so many small ones cannot each close the whole
        // shortfall in one block.
        uint256 missing = Math.min(owed - free, withdrawal.assets);

        // Round 0: made with nothing to close (no position then), but the free USDC is gone since (the leader opened
        // positions with it, or it went to earlier withdrawals). It closes what is missing like a retry, with no fee.
        // A strict vault sends a round at most CLOSES_PER_CALL orders per call; an Agent-mode one market by market,
        // as listed. An Agent-mode round counts as done only for a call that lists markets, so calls listing none cannot
        // widen the band round after round without closing anything.
        bool roundDone = round == 0 || mode == TradingMode.Strict || markets.length > 0;
        for (uint256 i = 0; roundDone && round != 0 && mode == TradingMode.Agent && i < markets.length; i++) {
            roundDone = _closedInRound[id][markets[i]] == round;
        }
        if (roundDone) {
            // Everything listed was sent this round and USDC is still missing: after the orders had time to land,
            // close what is missing (plus a margin) from every position by the same fraction.
            PlatformTunables memory t = _tunables();
            uint256 readyAt = withdrawal.roundAt + t.closeRetryDelay;
            uint256 closable = _closable();
            if ((round != 0 && block.timestamp < readyAt) || _busy(id, t.coreCreditBlocks) || closable == 0) {
                if (!reverts) return;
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
        if (!_sendCloses(id, markets, round, withdrawal.closeNum, withdrawal.closeDen) && reverts) {
            revert NotReady(block.number + 1);
        }
    }

    /// @dev What HyperCore holds beyond its free USDC: what a retry round sizes its fraction against.
    function _closable() internal view returns (uint256) {
        int256 core = _coreValue();
        uint256 free = _coreFree();
        return core > int256(free) ? uint256(core) - free : 0;
    }

    /// @dev Whether a new round for `id` must wait: free USDC is read as of the block's start, so not while its own
    ///      closes are being measured, nor within `window` blocks of the last close, which it may not show yet (closes
    ///      that just went out would be closed again, and their measurement spoiled).
    function _busy(uint256 id, uint256 window) internal view returns (bool) {
        return _measuring == id + 1 || lastCloseBlock + window >= block.number;
    }

    /// @dev Closes `num / den` of every market not yet closed for `id` in `round`, and of the spot and HyperCore vault
    ///      balances once per round: in a strict vault its own active markets and tokens, at most CLOSES_PER_CALL
    ///      orders per call, whatever the caller lists (its HyperCore vaults with the last of them); in an Agent-mode
    ///      vault (markets open) the listed ones. Each retry round widens the price band by `closeSlippageBps`, up to the platform's
    ///      `closeSlippageCapBps`, so a band too narrow for the book cannot stall it. Returns false when a strict call
    ///      sent nothing and must wait (see `_closeOwnMarkets`); a later call sends it.
    function _sendCloses(uint256 id, uint32[] calldata markets, uint32 round, uint256 num, uint256 den)
        internal
        returns (bool)
    {
        uint256 band = Math.min(uint256(closeSlippageBps) * round, _tunables().closeSlippageCapBps);
        uint256 closed;
        bool sent = true;
        if (mode == TradingMode.Strict) {
            if (_restClosedInRound[id] == round) return true;
            CloseResult memory r =
                _closeOwnMarkets(id, round, CloseArgs(num, den, band, round > 1, false, CLOSES_PER_CALL));
            if (r.notional >= SETTLED) return r.notional == SETTLED;
            if (r.done) {
                _restClosedInRound[id] = round;
                // The next round waits `closeRetryDelay` from the last call of this one, not from its start.
                withdrawals[id].roundAt = uint64(block.timestamp);
                CoreOrders.exitVaults(_coreVaults, num, den);
                // A round whose cost was settled before it was out (kept unmeasured) frees the slot now.
                if (_measuring == id + 1 && _closeCost[id].held == 0) _measuring = 0;
            }
            (closed, sent) = (r.notional, r.sent);
            withdrawals[id].tried = true;
        } else {
            for (uint256 i = 0; i < markets.length; i++) {
                if (_closedInRound[id][markets[i]] == round) continue;
                _closedInRound[id][markets[i]] = round;
                closed += CoreOrders.closePerp(markets[i], num, den, band, round > 1, false);
            }
            // A round that closes nothing while perp positions are open cannot make the withdrawal overdue.
            if (closed > 0 || CoreValuation.perpNotional(_perpDexes) == 0) withdrawals[id].tried = true;
            if (_restClosedInRound[id] != round) {
                _restClosedInRound[id] = round;
                closed += CoreOrders.closeRest(_trackedSpots, _coreVaults, num, den, band);
            }
        }
        if (sent) {
            closeSends++;
            lastCloseBlock = uint64(block.number);
        }
        emit PositionsReduced(id, msg.sender, closed, round);
        return true;
    }

    /// @dev Strict mode: closes `num / den` of the active markets and tokens not yet walked for `id` in `round`, at
    ///      most CLOSES_PER_CALL orders (see `CoreOrders.closeRound`); while another withdrawal's round is partly sent
    ///      it sends nothing (`WAIT`). Closing costs are measured one withdrawal at a
    ///      time: while another withdrawal holds the measurement, this call settles it if it can (`SETTLED`) and
    ///      otherwise sends nothing (`WAIT`), so no withdrawal's closes ever fall into another's window. A first round
    ///      that holds back a cost takes the measurement on its first try (`_measuring`: from then on no funds request,
    ///      deposit to HyperCore or other withdrawal's closes) and goes out once the accounts are quiet
    ///      (`_baseline`); each of its calls adds what its orders should add and leave, so the whole round is
    ///      measured as one when its last call is out.
    function _closeOwnMarkets(uint256 id, uint32 round, CloseArgs memory args) internal returns (CloseResult memory r) {
        uint256 open = _measuring;
        if (open != 0 && open != id + 1) {
            // Settled now if its orders have landed; this round goes out with a later call either way, so no call both
            // walks the positions to settle and sends a round (each fits a small block).
            r.notional = _settleCost(open - 1) ? SETTLED : WAIT;
            return r;
        }
        CloseCost storage hold = _closeCost[id];
        // One round partly sent at a time (`_walk`): another waits for it (only a withdrawal's own call gets here).
        open = _walk.id;
        if ((open != 0 && open != id + 1) || (round == 1 && hold.sentBlock == PENDING && !_baseline(id, hold))) {
            r.notional = WAIT;
            return r;
        }
        // A measured first round adds what this call's orders add and leave to its hold, and counts its sending call.
        r = CoreOrders.closeRound(
            _active, _trackedSpots, _walk, id, args, hold, round == 1 && hold.sentBlock == SENDING
        );
    }

    /// @dev Takes the measurement for `hold` (withdrawal `id`) and records its baseline if the accounts are quiet
    ///      (`_cleanBaseline`) and the funding hour has more than 2 × `coreCreditBlocks` seconds left (a round and its
    ///      settlement take a few blocks; one that crossed the hour could not be measured, and a leaver could time
    ///      that); otherwise returns false and the round waits. The wait is bounded: with the measurement taken no
    ///      funds request, deposit or other close goes out, so only the leader's activity can keep the accounts
    ///      busy; after 4 × `coreCreditBlocks` blocks (or after a stop) the round goes out unmeasured and keeps the
    ///      fixed estimate, as every unmeasured round does.
    function _baseline(uint256 id, CloseCost storage hold) internal returns (bool) {
        _measuring = id + 1;
        uint256 window = _creditBlocks();
        uint256 since = hold.baseBlock;
        if (since == 0) hold.baseBlock = uint64(since = block.number);
        if (!emergency && block.timestamp % 1 hours < 1 hours - 2 * window && _cleanBaseline(window)) {
            CoreValuation.recordBase(hold, _perpDexes, _coreVaults);
            // Every position and balance now; each call of the round swaps what it reads of a market for what its
            // order leaves, so a fill of anything else before the round walks it shows at the settlement.
            hold.positions = CoreOrders.positionsHash(_active, _trackedSpots);
            // `closeSends` from the baseline: each of the round's sending calls adds one (CoreOrders.closeRound), so
            // any other close or stop step in the window, before or between its calls, leaves the two apart.
            (hold.baseBlock, hold.sentAt, hold.sentBlock, hold.closeSends) =
            (uint64(block.number), uint64(block.timestamp), SENDING, closeSends);
            return true;
        }
        if (!emergency && block.number <= since + 4 * window) return false;
        hold.sentBlock = UNMEASURED;
        return true;
    }

    /// @dev Whether the accounts read now give a clean baseline: no USDC on its way to HyperCore, no leader activity,
    ///      funds request, close or sale of an earlier block that may still be landing (newer than `window` blocks and
    ///      not covered by a settled measurement whose orders were seen landed).
    function _cleanBaseline(uint256 window) internal returns (bool) {
        uint256 closed = lastCloseBlock;
        return (closed <= _landedThrough || closed + window < block.number)
            && lastFundsRequestBlock + window < block.number && lastOrderBlock + window < block.number
            && !_settleInFlight();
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
                _sendOrHold(feeRouter, platformFee);
                _sendOrHold(leader, fee - platformFee);
                emit PerformanceFeeTaken(holder, fee - platformFee, platformFee, index);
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
