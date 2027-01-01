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
/// @notice The vault's withdrawal queue, paid at fulfilment (ERC-7540-style): `withdraw`, `processWithdrawal`,
///         `withdrawFromCore` and `moveUsdc`, run on the vault's storage by DELEGATECALL from OpenVault. The queue
///         and its closing rounds: ARCHITECTURE.md, section 3; the user-facing rules: OpenVault.withdraw.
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
        (uint256 pOut, uint256 notional) = _quoteRequest(shares, held);
        id = _record(shares);
        // The leader's minimum share counts the shares in the queue as gone (theirs and everyone's).
        if (msg.sender == leader) _requireLeaderShare(0);
        emit Withdrawn(id, msg.sender, shares, pOut);

        // A strict round over more than one call is left to `processWithdrawal`: this call's walks already read the
        // whole active set. The caller's list serves this call's round alone.
        bool fits = mode == TradingMode.Agent || _active.length + _trackedSpots.length <= CLOSES_PER_CALL;
        (uint256 paid, bool done) =
            _settleQueue(id, Settle(fits ? 1 : ON_THE_SIDE, ON_THE_SIDE, fits, held), pOut, notional, markets);
        // `minAssets` applies to a request paid whole in this call; what waits is paid at the price of the moment it
        // is paid.
        if (done && paid < minAssets) revert Slippage(paid, minAssets);
    }

    /// @dev A request's reading, in one walk: this call's exit price and the close fee's base (`_closeBase`). Reverts
    ///      for more shares than the caller holds free of the queue, an Agent-mode list that holds no position while
    ///      perps are open, and a request under the platform's minimum that is not the caller's whole holding.
    function _quoteRequest(uint256 shares, bool held) internal returns (uint256 pOut, uint256 notional) {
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

    /// @dev Checks an Agent-mode perp list so its rounds can always be sent: at most MAX_WITHDRAW_MARKETS, strictly
    ///      sorted, each a perp HyperCore knows. Returns whether the vault holds a position on one of them.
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

    /// @dev See OpenVault.processWithdrawal. `markets` is checked by `_checkMarkets` (a strict vault ignores it). A
    ///      strict call that sends a chunk of a round does not walk the account (both would not fit a small block):
    ///      it pays nothing and sizes on `queueNeed`. Every other call prices the vault and pays the queue.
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
            // (A strict vault that closes in chunks pays fewer records per call: its walk is the larger.)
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

    /// @dev Pays the queue up to `id` at exit price `pOut` (0: the call did not price; it pays nothing and sizes on
    ///      `queueNeed`), at most `s.payWithRound` records when a round goes out, else `s.payAlone`; sends a round when
    ///      due (a strict round partly out goes on; a new one, with `s.mayStart`, when free USDC on both sides falls
    ///      short and none went out within `coreCreditBlocks`); asks HyperCore for what the queue still needs (lands a
    ///      block later). Returns what record `id` was paid and whether it is done.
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

    /// @dev Sends a closing round, or (Strict mode) the next chunk of one: reduce-only IOCs, each within its market's
    ///      closing band (`VaultFactory.closeBps`), for the fraction `VaultMath.roundFraction` gives of the queue's
    ///      `need` beyond the free USDC (`coreFree` and HyperEVM's), plus ROUND_BUFFER_BPS. A strict vault closes its
    ///      active set, CLOSES_PER_CALL per call; an Agent-mode vault the caller's `markets` (`NothingToClose` when
    ///      none holds a position while the vault holds perps). Both sell the fraction of the tracked tokens and leave
    ///      the HyperCore vaults. Nothing when the queue is not short or there is nothing to close.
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
        if (msg.sender != leader && !emergency) revert NotLeader();
        // Each transfer costs the vault HYPE on HyperCore, and one in a block keeps the queue's own funds request out
        // of that block (`lastFundsRequestBlock`): the leader shares the pace too, so a pull first in every block
        // cannot starve the queue (R19-1); a 1 s small block (knowledge W9) leaves the queue nine blocks in ten.
        uint256 readyAt = lastFundsRequestAt + FUNDS_REQUEST_DELAY;
        if (lastFundsRequestAt != 0 && block.timestamp < readyAt) revert NotReady(readyAt);
        lastFundsRequestAt = uint64(block.timestamp);
        if (usd == 0) revert ZeroAmount();
        // No USDC leaves while a deposit is on its way in: HyperCore's value would fall under it and count it twice.
        if (_settle()) revert NotReady(pendingToCoreUntil);
        _bridgeUsdcToEvm(usd, usd);
        emit CoreFundsRequested(msg.sender, usd);
    }

    /// @dev See OpenVault.moveUsdc. (Here, not in OpenVaultOps, for the contract size limit.)
    function moveUsdc(uint64 usd, bool toPerp) external notEmergency whenActivated {
        _onlyTrader();
        // A funds request sizes its two actions (perp to spot, then spot to HyperEVM) on the block-start balances; a
        // move earlier in the same block runs first and leaves the spot send short, so it fails (W6) while the block's
        // one request is spent. None while the queue needs USDC from HyperCore (R20-1), as for opening orders (R12-5).
        uint256 cash = _cash();
        if (queueNeed > cash) revert QueueOwed(queueNeed - cash);
        CoreWriterLib.transferUsdClass(usd, toPerp);
    }
}
