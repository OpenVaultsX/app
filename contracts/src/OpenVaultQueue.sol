// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {CoreWriterLib} from "@hyper-evm-lib/src/CoreWriterLib.sol";
import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";

import {CoreOrders} from "./libraries/CoreOrders.sol";
import {CoreValuation} from "./libraries/CoreValuation.sol";
import {VaultMath} from "./libraries/VaultMath.sol";
import {CloseArgs, CloseResult, Closed, Reading, TradingMode} from "./types/VaultTypes.sol";

import {OpenVaultBase} from "./OpenVaultBase.sol";

/// @title OpenVaultQueue
/// @notice The vault's withdrawals, paid at fulfilment (ERC-7540-style): a withdrawal locks its shares in a queue;
///         every call that prices the vault (a deposit, a withdrawal, anyone's `processWithdrawal`) pays the head
///         of the queue as many shares as the USDC on HyperEVM covers at that call's unit price, the exit price less
///         the per-share closing charge (each market's closing band + the platform's taker fee + the vault's close
///         fee on its part of every position; swing pricing: the charge stays with the holders whether or not an
///         order goes out), burns them and takes the performance fee on them. Nothing is fixed at the request: a
///         fall or a rise of the vault while shares wait is theirs as any holder's. When the USDC is short, the call
///         sends a closing round: reduce-only IOCs for the fraction of every position the queue's need beyond the
///         free USDC is of the HyperCore account, within each market's band, and asks HyperCore for the USDC (a
///         block later any call pays). OpenVault forwards these calls here by DELEGATECALL, so they run on the
///         vault's own storage. Deposits and the distribution after a stop run in OpenVaultHolders (size).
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
        (uint256 pOut, uint256 notional) = _quoteRequest(shares, markets, held);
        id = _record(shares);
        // The leader's minimum share counts the shares in the queue as gone (theirs and everyone's).
        if (msg.sender == leader) _requireLeaderShare(0);
        emit Withdrawn(id, msg.sender, shares, pOut);

        // A strict round over more than one call is left to `processWithdrawal`: this call's walks already read the
        // whole active set. The caller's list serves this call's round alone (review 14, R14-1).
        bool fits = mode == TradingMode.Agent || _active.length + _trackedSpots.length <= CLOSES_PER_CALL;
        (uint256 paid, bool done) =
            _settleQueue(id, Settle(fits ? 1 : ON_THE_SIDE, ON_THE_SIDE, fits, held), pOut, notional, markets);
        // `minAssets` applies to a request paid whole in this call; what waits is paid at the price of the moment it
        // is paid (owner decision 2a).
        if (done && paid < minAssets) revert Slippage(paid, minAssets);
    }

    /// @dev A request's reading, in one walk: this call's exit price, which pays what the cash covers, and the
    ///      positions and balances the platform's close fee of a payment is charged on (`_closeBase`). Reverts
    ///      for more shares than the caller holds free of the queue, an Agent-mode list that holds no position while
    ///      perps are open (the closing rounds could free nothing for it, and only the overdue stop could pay it;
    ///      review 11 info ii), and a request under the platform's minimum that is not the caller's whole holding.
    function _quoteRequest(uint256 shares, uint32[] calldata markets, bool held)
        internal
        returns (uint256 pOut, uint256 notional)
    {
        uint256 free = balanceOf(msg.sender) - locked[msg.sender];
        if (shares > free) revert ERC20InsufficientBalance(msg.sender, free, shares);
        Reading memory r = _read();
        (VaultMath.Assets memory a, uint256 exit) = _sync(r);
        pOut = VaultMath.price(exit, a.supply);
        notional = _closeBase(r);
        if (mode == TradingMode.Agent && !held && r.perpNotional != 0) revert NothingToClose();
        if (VaultMath.valueOf(shares, pOut) < _tunables().minWithdrawal && shares != free) {
            revert BelowMinimum(_tunables().minWithdrawal);
        }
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
    ///      withdrawal's list is (`_checkMarkets`; a strict vault ignores it). A strict vault whose active set does
    ///      not fit one call closes in chunks; a call that sends one (a round partly out, or a new one due on
    ///      `queueNeed`, the need at the last pricing, with something to close) does not walk the account (the two
    ///      would not fit a small block together, M9): it pays nothing and sizes the round and the funds request on
    ///      `queueNeed`. Every other call prices the vault and pays the queue.
    function processWithdrawal(uint256 id, uint32[] calldata markets) external nonReentrant {
        if (id >= nextWithdrawalId) revert UnknownWithdrawal();
        Settle memory s = Settle(ON_THE_SIDE, MAX_PER_CALL, true, false);
        s.held = mode == TradingMode.Agent && _checkMarkets(markets);
        (uint256 pOut, uint256 notional) = (0, 0);
        bool chunked = mode == TradingMode.Strict && _active.length + _trackedSpots.length > CLOSES_PER_CALL;
        bool chunk = chunked && !emergency && (_walk.fraction != 0 || _chunkDue());
        if (chunk) {
            s.payWithRound = 0;
        } else {
            // (A strict vault that closes in chunks pays fewer records per call: its walk is the larger, M9.)
            if (chunked) s.payAlone = ON_THE_SIDE;
            // The walk, with the transit account settled; a vault worth nothing at the exit side pays nothing but
            // still closes and asks for USDC.
            Reading memory r = _read();
            _settled(r.core);
            VaultMath.Assets memory a = _assetsOf(r);
            pOut = VaultMath.price(VaultMath.exitValue(a), a.supply);
            notional = _closeBase(r);
        }
        _settleQueue(id, s, pOut, notional, markets);
    }

    /// @dev Whether a strict vault that closes in chunks is due a new round on the need at the last pricing: the
    ///      credit window since the last round passed, the queue needs more than the free USDC on HyperEVM and
    ///      HyperCore, and the account holds something to close.
    function _chunkDue() internal view returns (bool) {
        if (block.number <= lastRoundBlock + _creditBlocks()) return false;
        uint256 coreFree = _coreFree();
        return queueNeed > _freeCash(coreFree) && _coreValue() > int256(coreFree);
    }

    /// @dev How `_settleQueue` pays and closes: most records paid when a closing round goes out in the call and when
    ///      none does; whether a new round may start; and whether the caller's market list holds a position (Agent
    ///      mode).
    struct Settle {
        uint256 payWithRound;
        uint256 payAlone;
        bool mayStart;
        bool held;
    }

    /*//////////////////////////////////////////////////////////////
                             Paying the queue
    //////////////////////////////////////////////////////////////*/

    /// @dev Pays the queue in request order up to `id` at the call's exit price (`pOut`; 0: a call that did not
    ///      price, pays nothing and sizes the rest on `queueNeed`; at most `s.payWithRound` records when a closing
    ///      round goes out in this call, else `s.payAlone`, so both fit a small block), sends the round when one is
    ///      due (a strict round partly out goes on; otherwise, with `s.mayStart`, a new one when the queue needs
    ///      more than HyperEVM and HyperCore's free USDC can pay and none went out within `coreCreditBlocks`: the last
    ///      one's orders are landing and the need they leave is not known yet), and asks HyperCore for the USDC the
    ///      queue needs, which lands a block later. An Agent-mode round reduces the caller's `markets` (`s.held`: one
    ///      of them holds a position). HyperCore's free USDC is read once for the call. Returns what record `id` was
    ///      paid and whether it is done.
    function _settleQueue(uint256 id, Settle memory s, uint256 pOut, uint256 notional, uint32[] calldata markets)
        internal
        returns (uint256 paid, bool done)
    {
        uint256 need = pOut == 0 ? queueNeed : _need(pOut);
        bool open = _walk.fraction != 0;
        bool due = !emergency && open;
        uint256 coreFree;
        if (!emergency && !open && s.mayStart && block.number > lastRoundBlock + _creditBlocks()) {
            coreFree = _coreFree();
            due = need > _freeCash(coreFree);
        }
        (uint256 supply0, uint256 cash0) = (totalSupply(), _cash());
        (paid, done) = _payInOrder(id, due ? s.payWithRound : s.payAlone, pOut, notional);
        // The rest of the queue at the exit price after the payments: what the round frees and the funds request
        // asks for.
        if (pOut != 0) {
            uint256 exit = VaultMath.valueOf(supply0, pOut);
            uint256 out = cash0 - _cash();
            need = _need(VaultMath.price(exit > out ? exit - out : 0, totalSupply()));
        }
        if (due) _sendRound(markets, s, need, coreFree);
        _requestFunds(need);
    }

    /// @dev Sends a closing round, or (Strict mode) the next chunk of one partly out: reduce-only IOCs for the
    ///      fraction of every position and balance that the queue's need (USDC at the unit price, `need`) beyond the
    ///      free USDC on HyperEVM and HyperCore (`coreFree`), plus ROUND_BUFFER_BPS of it, is of what closing
    ///      everything would free (the HyperCore account's value less its free USDC; `VaultMath.roundFraction`), each
    ///      within its market's closing band
    ///      (`VaultFactory.closeBps`), a slice under the exchange minimum grown to it only until what the round's
    ///      orders are estimated to free covers the shortfall (`CloseArgs.need`, review 14, R14-5). A strict vault
    ///      closes its active set, at most CLOSES_PER_CALL per call (`CoreOrders.closeRound` walks on from where the
    ///      last call stopped, at the fraction the round started with); an Agent-mode vault the perps the caller
    ///      listed (`markets`, checked as a withdrawal's list is; `NothingToClose` when none of them holds a
    ///      position, `s.held`, while the vault holds perps: such a call would only spend the round's window, review
    ///      14, R14-1); both sell the fraction of the tracked tokens and leave the HyperCore vaults. Nothing when the
    ///      queue is not short or HyperCore holds nothing to close.
    function _sendRound(uint32[] calldata markets, Settle memory s, uint256 need, uint256 coreFree) internal {
        uint256 fraction = _walk.fraction;
        uint256 shortfall;
        if (fraction == 0) {
            uint256 free = _freeCash(coreFree);
            int256 core = _coreValue();
            if (need <= free || core <= int256(coreFree)) return;
            // A little over the shortfall (ROUND_BUFFER_BPS): the fills' fee and the sizes' rounding would otherwise
            // leave a sliver for a round of its own.
            shortfall = (need - free) * (BPS + ROUND_BUFFER_BPS) / BPS;
            fraction = VaultMath.roundFraction(shortfall, uint256(core) - coreFree);
        }
        CloseArgs memory c = CloseArgs(fraction, FRACTION_ONE, 0, factory, true, shortfall, false, CLOSES_PER_CALL);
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

    /// @dev See OpenVault.withdrawFromCore. (Here, not in OpenVaultOps, for the contract size limit: the queue
    ///      module already holds the bridge code `_requestFunds` uses.)
    /// @param usd Amount in perp USD units (6 decimals).
    function withdrawFromCore(uint64 usd) external nonReentrant whenActivated {
        if (msg.sender != leader) {
            if (!emergency) revert NotLeader();
            // Each transfer costs the vault HYPE on HyperCore: outsiders share the funds-request pace.
            uint256 readyAt = lastFundsRequestAt + FUNDS_REQUEST_DELAY;
            if (lastFundsRequestAt != 0 && block.timestamp < readyAt) revert NotReady(readyAt);
            lastFundsRequestAt = uint64(block.timestamp);
        }
        if (usd == 0) revert ZeroAmount();
        // No USDC leaves while a deposit is on its way in: HyperCore's value would fall under it and count it twice.
        if (_settle()) revert NotReady(pendingToCoreUntil);
        _bridgeUsdcToEvm(usd, usd);
        emit CoreFundsRequested(msg.sender, usd);
    }

    /// @dev See OpenVault.moveUsdc. (Here, not in OpenVaultOps, for the contract size limit.)
    function moveUsdc(uint64 usd, bool toPerp) external notEmergency whenActivated {
        _onlyTrader();
        CoreWriterLib.transferUsdClass(usd, toPerp);
    }
}
