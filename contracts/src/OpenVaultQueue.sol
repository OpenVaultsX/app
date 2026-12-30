// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";

import {CoreOrders} from "./libraries/CoreOrders.sol";
import {CoreValuation} from "./libraries/CoreValuation.sol";
import {VaultMath} from "./libraries/VaultMath.sol";
import {
    CloseArgs,
    CloseResult,
    PlatformTunables,
    Reading,
    Slice,
    TradingMode,
    Withdrawal
} from "./types/VaultTypes.sol";

import {OpenVaultBase} from "./OpenVaultBase.sol";

/// @title OpenVaultQueue
/// @notice The vault's withdrawals: pricing at the exit side, the fixed closing charge, the one closing round each
///         sends at the band its owner chose, and its resolution once the round has landed. OpenVault forwards these
///         calls here by DELEGATECALL, so they run on the vault's own storage. A withdrawal fixes its amount at once
///         and is paid in request order: in the same call when HyperEVM holds the USDC, otherwise by any later call
///         once the USDC asked from HyperCore lands (a block later). Deposits and the distribution after a stop run
///         in OpenVaultHolders (size).
/// @dev Deployed once and shared by every vault. Kept apart from OpenVault for the 24 KB contract size limit.
contract OpenVaultQueue is OpenVaultBase {
    /*//////////////////////////////////////////////////////////////
                               Withdrawals
    //////////////////////////////////////////////////////////////*/

    /// @dev See OpenVault.withdraw.
    function withdraw(uint256 shares, uint256 minAssets, uint16 maxSlippageBps, uint32[] calldata markets)
        external
        nonReentrant
        returns (uint256 id)
    {
        // After a stop every holder is paid the same amount per share by `distribute`.
        _notEmergency();
        _whenActivated();
        if (shares == 0) revert ZeroAmount();
        if (maxSlippageBps < MIN_WITHDRAW_SLIPPAGE_BPS || maxSlippageBps > MAX_WITHDRAW_SLIPPAGE_BPS) {
            revert SlippageOutOfBounds(maxSlippageBps);
        }
        if (block.timestamp < lockedUntil[msg.sender]) revert SharesLocked(lockedUntil[msg.sender]);
        if (mode == TradingMode.Agent) _checkMarkets(markets);
        {
            // Not while the holder's own deposit may still be on its way to HyperCore.
            uint256 readyBlock = depositBlock[msg.sender] + _creditBlocks();
            if (block.number <= readyBlock) revert NotReady(readyBlock + 1);
        }
        // Not while another withdrawal's closing round is partly out (Strict mode, more than CLOSES_PER_CALL assets):
        // this one's share of the positions would include the part that round has not closed yet, and its closes
        // would close part of it again. Anyone's `processWithdrawal` sends the rest of that round.
        if (_walk.id != 0) revert NotReady(block.number + 1);

        Quote memory q = _quote(shares, maxSlippageBps);
        if (q.gross < q.minimum && shares != balanceOf(msg.sender)) revert BelowMinimum(q.minimum);
        if (q.paid < minAssets) revert Slippage(q.paid, minAssets);

        // The leader's minimum share applies to the burn (_update). The performance fee's shares wait with the vault
        // until the round resolves (past the no-transfer rule).
        _burn(msg.sender, q.burned);
        if (q.feeShares != 0) ERC20._update(msg.sender, address(this), q.feeShares);
        id = _record(q.burned, q.price, q.paid, q.feeShares, maxSlippageBps);
        emit Withdrawn(id, msg.sender, q.burned, q.paid, q.notional, q.charge, q.price);

        _payOrClose(id, markets, q.sendable != 0, q.burned, q.supply);
    }

    /// @dev What a withdrawal of `shares` gets (see `_quote`).
    struct Quote {
        uint256 supply;
        uint256 price;
        uint256 feeShares;
        uint256 burned;
        uint256 notional;
        uint256 sendable;
        uint256 gross;
        uint256 charge;
        uint256 paid;
        uint256 minimum;
    }

    /// @dev Prices the caller's withdrawal of `shares` at the exit side from one walk (`_sync`: the transit account
    ///      settled, the drawdown checkpoint rolled): the performance fee's shares on their gain, the shares burned,
    ///      and what those are worth less the fixed closing charge on their share of every position. Every withdrawal
    ///      closes its share of every position, so the holders who stay keep the vault's leverage, and pays the
    ///      charge on all of that share, the slices under the exchange minimum included (those are not sent and stay
    ///      with the holders who remain, paid for as if closed). The slices are sized on the shares it burns, as its
    ///      closes are: the performance fee's shares stay in the vault.
    function _quote(uint256 shares, uint16 maxSlippageBps) internal returns (Quote memory q) {
        Reading memory r = _read();
        (VaultMath.Assets memory a, uint256 exit) = _sync(r);
        q.supply = a.supply;
        q.price = VaultMath.price(exit, a.supply);
        q.feeShares = VaultMath.perfFeeShares(
            shares, entryPrice[msg.sender], q.price, performanceFeeBps, msg.sender == leader || msg.sender == feeRouter
        );
        q.burned = shares - q.feeShares;
        (q.notional, q.sendable) =
            VaultMath.closeNotional(r.perps, r.perpNotional, r.spots, mode == TradingMode.Strict, q.burned, a.supply);
        PlatformTunables memory t = _tunables();
        (q.gross, q.charge, q.paid) =
            VaultMath.exit(q.burned, q.price, q.notional, maxSlippageBps, t.takerFeeBps, closeFeeBps);
        q.minimum = t.minWithdrawal;
    }

    /// @dev Books withdrawal `id`'s one closing round (its share of every position and balance, paid or not) when a
    ///      slice of it reaches the exchange minimum (`closes`), resolves it at once when nothing has to wait for an
    ///      order, pays withdrawals in request order as far as HyperEVM holds the USDC (at most ON_THE_SIDE, 1 when
    ///      the round may go out here, so a backlog cannot push the call past a small block), then sends the round in
    ///      this call when it fits (an Agent-mode vault's listed markets; a strict vault's active assets when at most
    ///      CLOSES_PER_CALL, otherwise `processWithdrawal` sends it in chunks) and no earlier withdrawal is unresolved:
    ///      closes go out in request order, one withdrawal's at a time, since what filled is read from the positions
    ///      and two rounds out at once would be read as each other's; a waiting round is sent by the next
    ///      `processWithdrawal` or `withdraw` once the one ahead has resolved. Asks HyperCore for the USDC the queue
    ///      needs.
    function _payOrClose(uint256 id, uint32[] calldata markets, bool closes, uint256 burned, uint256 supply) internal {
        Withdrawal storage w = withdrawals[id];
        pendingWithdrawals++;
        bool fits = mode == TradingMode.Agent || _active.length + _trackedSpots.length <= CLOSES_PER_CALL;
        if (closes) {
            (w.closeNum, w.closeDen) = (SafeCast.toUint128(burned), SafeCast.toUint128(supply));
        } else {
            (w.sentBlock, w.tried) = (uint64(block.number), true);
            _resolve(id);
        }
        _payInOrder(id, closes && fits ? 1 : ON_THE_SIDE);
        if (closes && fits && _nextRound() == id) {
            _sendRound(id, markets);
            // An Agent-mode list that holds no position while perps are open is refused: such a round resolves in
            // full at once and, never having tried, could not reach the overdue stop (review 11 info ii; review 12
            // R12-2: a list whose every slice is under the exchange minimum has tried and goes through).
            if (mode == TradingMode.Agent && !w.tried) revert NothingToClose();
            // Nothing sent (every slice under the exchange minimum): nothing to wait for, charged as if closed.
            if (_slices[id].length == 0) _resolve(id);
        } else if (closes && mode == TradingMode.Agent) {
            _queuedMarkets[id] = markets;
        }
        _requestFunds(totalOwed);
    }

    /// @dev An Agent-mode request's perp list, checked at the request so the round it may be kept for can always be
    ///      sent (review 11, R11-1): at most MAX_WITHDRAW_MARKETS (what fits a small block), strictly sorted (no
    ///      market twice), each a perp HyperCore knows and no spot pair (the round reads each one's position).
    function _checkMarkets(uint32[] calldata markets) internal view {
        if (markets.length > MAX_WITHDRAW_MARKETS) revert TooMany();
        for (uint256 i = 0; i < markets.length; i++) {
            if (i > 0 && markets[i] <= markets[i - 1]) revert MarketsNotSorted();
            if (
                _isSpotAsset(markets[i])
                    || bytes(PrecompileLib.perpAssetInfo(CoreValuation.perpIndex(markets[i])).coin).length == 0
            ) revert MarketNotAllowed(markets[i]);
        }
    }

    /// @dev Sends withdrawal `id`'s closing round, or (Strict mode) its next chunk: reduce-only IOCs for its share of
    ///      every position within the band its owner chose, at most CLOSES_PER_CALL per call (`CoreOrders.closeRound`
    ///      walks the active set from where the last call stopped); an Agent-mode vault closes the listed perps
    ///      (sorted, so none twice) and, like a strict vault with the last chunk, sells its share of the tracked
    ///      tokens and leaves the HyperCore vaults. Every order is recorded for the resolution. Returns whether the
    ///      round is out.
    function _sendRound(uint256 id, uint32[] memory markets) internal returns (bool done) {
        Withdrawal storage w = withdrawals[id];
        CloseArgs memory c = CloseArgs(w.closeNum, w.closeDen, w.maxSlippageBps, false, false, CLOSES_PER_CALL, true);
        Slice[] storage sent = _slices[id];
        uint256 closed;
        // Whether the round reached a position (a strict vault's active set; an Agent list naming one): a round
        // whose every slice is under the exchange minimum sends nothing but has tried (review 12, R12-2).
        bool held = mode == TradingMode.Strict && _active.length + _trackedSpots.length != 0;
        if (mode == TradingMode.Strict) {
            CloseResult memory r = CoreOrders.closeRound(_active, _trackedSpots, _walk, id, c, sent);
            (closed, done) = (r.notional, r.done);
            if (done) CoreOrders.exitVaults(_coreVaults, c.num, c.den);
        } else {
            // (Checked at the request, `_checkMarkets`: a kept list never stops the round.)
            for (uint256 i = 0; i < markets.length; i++) {
                (uint256 n, bool h) = CoreOrders.closePerp(markets[i], c, sent);
                closed += n;
                held = held || h;
            }
            closed += CoreOrders.closeRest(_trackedSpots, _coreVaults, c, sent);
            done = true;
        }
        if (done) w.sentBlock = uint64(block.number);
        // A round that reached no position while perp positions are open cannot make the withdrawal overdue.
        if (closed != 0 || held || CoreValuation.perpNotional(_perpDexes) == 0) w.tried = true;
        emit PositionsReduced(id, msg.sender, closed, done);
    }

    /// @dev Whether withdrawal `id`'s closing round has not gone out yet (unresolved, with something to close).
    function _roundWaits(uint256 id) internal view returns (bool) {
        Withdrawal storage w = withdrawals[id];
        return !w.resolved && w.closeDen != 0 && w.sentBlock == 0;
    }

    /// @dev See OpenVault.processWithdrawal.
    function processWithdrawal(uint256 id) external nonReentrant {
        if (id >= nextWithdrawalId) revert UnknownWithdrawal();
        // A strict round partly out goes on first, whatever `id` says; otherwise the round of the lowest unresolved
        // withdrawal, if it has not gone out (closes go out in request order, one withdrawal's at a time, see
        // _payOrClose; anyone's call, so no round waits on a caller who never comes). A call that sends a chunk pays
        // fewer, so both fit a small block.
        uint256 open = _walk.id != 0 ? _walk.id - 1 : _nextRound();
        bool rounds = !emergency && _roundWaits(open);
        if (rounds) {
            _sendRound(open, _queuedMarkets[open]);
            delete _queuedMarkets[open];
            if (_slices[open].length == 0) _resolve(open);
        }
        // Then pay in request order (resolving what has landed) and ask HyperCore for the free USDC the queue still
        // needs; it lands a block later and any later call pays.
        _payInOrder(id, rounds ? ON_THE_SIDE : MAX_PER_CALL);
        _requestFunds(totalOwed);
    }
}
