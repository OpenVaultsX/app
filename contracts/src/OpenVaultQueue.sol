// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";

import {CoreOrders} from "./libraries/CoreOrders.sol";
import {CoreValuation} from "./libraries/CoreValuation.sol";
import {VaultMath} from "./libraries/VaultMath.sol";
import {CloseArgs, CloseResult, Closed, PlatformTunables, Reading, TradingMode} from "./types/VaultTypes.sol";

import {OpenVaultBase} from "./OpenVaultBase.sol";

/// @title OpenVaultQueue
/// @notice The vault's withdrawals, swing priced: a withdrawal burns its shares and fixes what it is owed at the
///         request, the shares at the exit price less a fixed closing charge on its share of every position (each
///         market's closing band + the platform's taker fee + the vault's close fee), and is paid in request order
///         from the USDC on HyperEVM, at most that amount: the lesser of it and the same shares at the share price
///         when it is paid, less the same charge (`VaultMath.payout`). No payout depends on what an order filled.
///         When the USDC is short, any call sends a closing round: reduce-only IOCs for the fraction of every position
///         the shortfall is of the HyperCore account, within each market's band, to free margin, and asks HyperCore
///         for the USDC (a block later any call pays). OpenVault forwards these calls here by DELEGATECALL, so they
///         run on the vault's own storage. Deposits and the distribution after a stop run in OpenVaultHolders (size).
/// @dev Deployed once and shared by every vault. Kept apart from OpenVault for the 24 KB contract size limit.
contract OpenVaultQueue is OpenVaultBase {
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
        bool held = mode == TradingMode.Agent && _checkMarkets(markets);
        {
            // Not while the holder's own deposit may still be on its way to HyperCore.
            uint256 readyBlock = depositBlock[msg.sender] + _creditBlocks();
            if (block.number <= readyBlock) revert NotReady(readyBlock + 1);
        }

        Quote memory q = _quote(shares, markets);
        // An Agent-mode request whose list holds no position while perps are open is refused: the closing rounds
        // could free nothing for it, and only the overdue stop could pay it (review 11 info ii).
        if (mode == TradingMode.Agent && !held && q.perpNotional != 0) revert NothingToClose();
        if (q.gross < q.minimum && shares != balanceOf(msg.sender)) revert BelowMinimum(q.minimum);
        if (q.paid < minAssets) revert Slippage(q.paid, minAssets);

        // The leader's minimum share applies to the burn (_update). The performance fee's shares go to the leader
        // and the platform now.
        _burn(msg.sender, q.burned);
        if (q.feeShares != 0) _payPerformanceFee(msg.sender, q.feeShares, q.price);
        id = _record(q.burned, q.price, q.paid, q.charge);
        emit Withdrawn(id, msg.sender, q.burned, q.paid, q.notional, q.charge, q.price);

        // A strict round over more than one call is left to `processWithdrawal`: this call's walks already read the
        // whole active set. The caller's list serves this call's round alone (review 14, R14-1).
        bool fits = mode == TradingMode.Agent || _active.length + _trackedSpots.length <= CLOSES_PER_CALL;
        _settleQueue(id, Settle(fits ? 1 : ON_THE_SIDE, ON_THE_SIDE, fits, q.live, q.core, held), markets);
    }

    /// @dev What a withdrawal of `shares` gets (see `_quote`).
    struct Quote {
        uint256 price;
        uint256 feeShares;
        uint256 burned;
        uint256 notional;
        uint256 gross;
        uint256 charge;
        uint256 paid;
        uint256 minimum;
        uint256 perpNotional;
        /// @dev The share price at the mark from the same walk (`_livePrice`), what the call's payments are capped
        ///      at, and the HyperCore account's worth (`Reading.core`), for the round's sizing.
        uint256 live;
        int256 core;
    }

    /// @dev Prices the caller's withdrawal of `shares` at the exit side from one walk (`_sync`: the transit account
    ///      settled, the drawdown checkpoint rolled): the performance fee's shares on their gain, the shares burned,
    ///      and what those are worth less the fixed closing charge on their share of every position and balance
    ///      (`CoreValuation.exitQuote`, one slice per market at its closing band; `VaultMath.exit`). The share is
    ///      sized on the shares burned: the performance fee's shares stay in the vault.
    function _quote(uint256 shares, uint32[] calldata markets) internal returns (Quote memory q) {
        Reading memory r = _read();
        (VaultMath.Assets memory a, uint256 exit) = _sync(r);
        q.price = VaultMath.price(exit, a.supply);
        q.feeShares = VaultMath.perfFeeShares(
            shares, entryPrice[msg.sender], q.price, performanceFeeBps, msg.sender == leader || msg.sender == feeRouter
        );
        q.burned = shares - q.feeShares;
        q.perpNotional = r.perpNotional;
        q.live = VaultMath.price(uint256(VaultMath.assets(a)), a.supply);
        q.core = r.core;
        _priceExit(q, r, markets, a.supply);
    }

    /// @dev The exit of `q.burned` shares at `q.price`: its share of every position and balance (one slice per
    ///      market, at the market's closing band) and the fixed charge on it (`CoreValuation.exitQuote`).
    function _priceExit(Quote memory q, Reading memory r, uint32[] calldata markets, uint256 supply) internal view {
        PlatformTunables memory t = _tunables();
        CoreValuation.SliceArgs memory a =
            CoreValuation.SliceArgs(factory, t.closeBps, t.takerFeeBps, closeFeeBps, q.burned, supply, q.price);
        (q.gross, q.notional, q.charge, q.paid) =
            CoreValuation.exitQuote(r, _active, _trackedSpots, markets, mode == TradingMode.Strict, a);
        q.minimum = t.minWithdrawal;
    }

    /// @dev An Agent-mode request's perp list, checked at the request so the rounds can always be sent (review 11,
    ///      R11-1): at most MAX_WITHDRAW_MARKETS (what fits a small block), strictly sorted (no market twice), each a
    ///      perp HyperCore knows and no spot pair. Returns whether the vault holds a position on one of them.
    function _checkMarkets(uint32[] calldata markets) internal view returns (bool held) {
        if (markets.length > MAX_WITHDRAW_MARKETS) revert TooMany();
        for (uint256 i = 0; i < markets.length; i++) {
            if (i > 0 && markets[i] <= markets[i - 1]) revert MarketsNotSorted();
            uint32 perp = CoreValuation.perpIndex(markets[i]);
            if (_isSpotAsset(markets[i]) || bytes(PrecompileLib.perpAssetInfo(perp).coin).length == 0) {
                revert MarketNotAllowed(markets[i]);
            }
            held = held || PrecompileLib.position(address(this), perp).szi != 0;
        }
    }

    /// @dev See OpenVault.processWithdrawal. `markets`, the perps an Agent-mode round reduces, is checked as a
    ///      withdrawal's list is (`_checkMarkets`; a strict vault ignores it). The share price now, which caps the
    ///      payments (`VaultMath.payout`), is read once HyperEVM holds the first unpaid withdrawal's fixed amount
    ///      (which pays it whatever the price did); after a stop the fixed amounts are paid.
    function processWithdrawal(uint256 id, uint32[] calldata markets) external nonReentrant {
        if (id >= nextWithdrawalId) revert UnknownWithdrawal();
        Settle memory s = Settle(ON_THE_SIDE, MAX_PER_CALL, true, FIXED_AMOUNT, UNREAD, false);
        s.held = mode == TradingMode.Agent && _checkMarkets(markets);
        if (!emergency && payHead < nextWithdrawalId && _cash() >= withdrawals[payHead].assets) {
            s.core = _coreValue();
            s.price = _priceAt(s.core);
        }
        _settleQueue(id, s, markets);
    }

    /// @dev How `_settleQueue` pays and closes: most withdrawals paid when a closing round goes out in the call and
    ///      when none does; whether a new round may start; the share price the payments are capped at
    ///      (`VaultMath.payout`); the HyperCore account's worth (UNREAD: not read yet; a round's sizing reads it);
    ///      and whether the caller's market list holds a position (Agent mode).
    struct Settle {
        uint256 payWithRound;
        uint256 payAlone;
        bool mayStart;
        uint256 price;
        int256 core;
        bool held;
    }

    int256 internal constant UNREAD = type(int256).min;

    /*//////////////////////////////////////////////////////////////
                             Paying the queue
    //////////////////////////////////////////////////////////////*/

    /// @dev Pays withdrawals in request order up to `id` while HyperEVM holds the USDC (at most `s.payWithRound` when
    ///      a closing round goes out in this call, else `s.payAlone`, so both fit a small block; each at most its
    ///      shares at the share price now, `s.price`, less its charge), sends the round when one is due (a strict
    ///      round partly out goes on; otherwise, with `s.mayStart`, a new one when the queue is short of what
    ///      HyperEVM and HyperCore's free USDC can pay and none went out within `coreCreditBlocks`: the last one's
    ///      orders are landing and the shortfall they leave is not known yet), and asks HyperCore for the USDC the
    ///      queue needs, which lands a block later. An Agent-mode round reduces the caller's `markets` (`s.held`:
    ///      one of them holds a position). HyperCore's free USDC is read once for the call.
    function _settleQueue(uint256 id, Settle memory s, uint32[] calldata markets) internal {
        bool open = _walk.fraction != 0;
        bool due = !emergency && open;
        uint256 coreFree;
        if (!emergency && !open && s.mayStart && block.number > lastRoundBlock + _creditBlocks()) {
            coreFree = _coreFree();
            due = totalOwed > _freeCash(coreFree);
        }
        _payInOrder(id, due ? s.payWithRound : s.payAlone, s.price);
        if (due) _sendRound(markets, s, coreFree);
        _requestFunds(totalOwed);
    }

    /// @dev Sends a closing round, or (Strict mode) the next chunk of one partly out: reduce-only IOCs for the
    ///      fraction of every position and balance that the queue's shortfall (USDC owed beyond the free USDC on
    ///      HyperEVM and HyperCore) is of what closing everything would free (the HyperCore account's value less its
    ///      free USDC, `coreFree`; `VaultMath.roundFraction`), each within its market's closing band
    ///      (`VaultFactory.closeBps`), a slice under the exchange minimum grown to it only until what the round's
    ///      orders are estimated to free covers the shortfall (`CloseArgs.need`, review 14, R14-5). A strict vault
    ///      closes its active set, at most CLOSES_PER_CALL per call (`CoreOrders.closeRound` walks on from where the
    ///      last call stopped, at the fraction the round started with); an Agent-mode vault the perps the caller
    ///      listed (`markets`, checked as a withdrawal's list is; `NothingToClose` when none of them holds a
    ///      position, `s.held`, while the vault holds perps: such a call would only spend the round's window, review
    ///      14, R14-1); both sell the fraction of the tracked tokens and leave the HyperCore vaults. Nothing when the
    ///      queue is not short or HyperCore holds nothing to close.
    function _sendRound(uint32[] calldata markets, Settle memory s, uint256 coreFree) internal {
        uint256 fraction = _walk.fraction;
        uint256 need;
        if (fraction == 0) {
            uint256 free = _freeCash(coreFree);
            if (s.core == UNREAD) s.core = _coreValue();
            if (totalOwed <= free || s.core <= int256(coreFree)) return;
            need = totalOwed - free;
            fraction = VaultMath.roundFraction(need, uint256(s.core) - coreFree);
        }
        CloseArgs memory c = CloseArgs(fraction, FRACTION_ONE, 0, factory, true, need, false, CLOSES_PER_CALL);
        uint256 closed;
        bool done;
        if (mode == TradingMode.Strict) {
            CloseResult memory r = CoreOrders.closeRound(_active, _trackedSpots, _walk, c);
            (closed, done) = (r.notional, r.done);
            if (done) CoreOrders.exitVaults(_coreVaults, c.num, c.den);
        } else {
            if (!s.held && CoreValuation.perpNotional(_perpDexes) != 0) revert NothingToClose();
            for (uint256 i = 0; i < markets.length; i++) {
                Closed memory r = CoreOrders.closePerp(markets[i], c);
                (closed, c.need) = (closed + r.notional, r.freed);
            }
            closed += CoreOrders.closeRest(_trackedSpots, _coreVaults, c).notional;
            done = true;
        }
        if (done) lastRoundBlock = uint64(block.number);
        emit ClosingRound(msg.sender, fraction, closed, done);
    }
}
