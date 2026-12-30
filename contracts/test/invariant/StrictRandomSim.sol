// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";
import {Heap} from "@openzeppelin/contracts/utils/structs/Heap.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {HLConversions} from "@hyper-evm-lib/src/common/HLConversions.sol";

import {VAULT_TRANSFER_DELAY} from "../mocks/LateVaultCoreWriter.sol";
import {SpotHoldHyperCore} from "../mocks/SpotHoldSim.sol";

/// @dev Addresses of the simulator pieces (fixed by hyper-evm-lib).
address constant SIM_CORE = 0x9999999999999999999999999999999999999999;
address constant SIM_WRITER = 0x3333333333333333333333333333333333333333;

/// @notice One limit order a vault sent through the CoreWriter, as the random campaign records it: what it was, the
///         price it is measured against (the perp's mark, or the token's oracle for a spot order, at the send block,
///         raw), what the handler was doing when it went out (`tag`, `label`), and how it filled.
struct OrderRec {
    address sender;
    uint32 asset;
    bool isBuy;
    bool reduceOnly;
    uint8 tif;
    uint64 sz;
    uint64 refPx;
    uint64 sentBlock;
    uint8 tag;
    uint256 label;
    bool executed;
    /// @dev The block the order ran, was dropped or was refused in (0 while it waits in the queue).
    uint64 executedBlock;
    uint64 filled;
    /// @dev Cost against `refPx`: slippage plus exchange fee (USDC, 6 decimals; negative = better than the reference).
    int256 cost;
    /// @dev Perp: the position's size before the fill (the simulator's entry re-booking rounds by less than one unit of
    ///      USDC per size unit, see SimHyperCore).
    uint64 sizeBefore;
}

/// @notice One fill of a vault order (direct or resting): the USDC and token moves it made, for the NAV conservation
///         check across blocks. `perpFee` is the fee of a perp fill (its only effect on the account value).
struct FillRec {
    address sender;
    uint32 asset;
    int256 usdcDelta;
    int256 tokenDelta;
    uint64 perpFee;
}

/// @notice The repo's LateVaultCoreWriter (same storage layout, etched over the simulator's CoreWriter) with faults the
///         random campaign switches on and off: limit orders that run `orderDelay` seconds late (knowledge W5), one
///         action kind HyperCore refuses (emitted, never runs; W6), and cancels by client id that do nothing (W6/W8).
///         Every action runs through `SimHyperCore.runAction`, which keeps HyperCore's rules the stock simulator skips
///         (reduce-only, IOC expiry, transfer margin). It also keeps the order and fill ledgers the handler reads.
contract ChaosCoreWriter {
    using Heap for Heap.Uint256Heap;

    uint128 private _sequence;
    Heap.Uint256Heap private _actionQueue;

    struct Action {
        uint256 timestamp;
        bytes data;
        uint256 value;
    }

    mapping(uint256 id => Action) _actions;

    event RawAction(address indexed user, bytes data);

    bool public revertOnFailure;

    // ---- appended after the simulator's own storage ----
    uint256 public orderDelay;
    uint24 public refuseKind;
    bool public cancelsIgnored;
    uint8 public tag;
    uint256 public label;
    OrderRec[] internal _orders;
    FillRec[] internal _fills;
    /// @dev Spot asset (10000 + spot index) => perp whose oracle prices it, for the reference price of spot orders.
    mapping(uint32 asset => uint32 perp) public spotOracle;
    /// @dev Orders queued and not yet run, and the notional of the opening perp IOCs among them by sender.
    uint256 public inQueue;
    mapping(address sender => uint256) public openInFlight;

    function setRevertOnFailure(bool _revertOnFailure) public {
        revertOnFailure = _revertOnFailure;
    }

    function setChaos(uint256 delay, uint24 refuse, bool ignoreCancels) external {
        (orderDelay, refuseKind, cancelsIgnored) = (delay, refuse, ignoreCancels);
    }

    function setTag(uint8 tag_, uint256 label_) external {
        (tag, label) = (tag_, label_);
    }

    function setSpotOracle(uint32 asset, uint32 perp) external {
        spotOracle[asset] = perp;
    }

    function orderCount() external view returns (uint256) {
        return _orders.length;
    }

    function order(uint256 i) external view returns (OrderRec memory) {
        return _orders[i];
    }

    /// @notice The handler labels orders after the call that sent them (with the withdrawal id and round it learnt).
    function relabel(uint256 i, uint8 tag_, uint256 label_) external {
        (_orders[i].tag, _orders[i].label) = (tag_, label_);
    }

    function fillCount() external view returns (uint256) {
        return _fills.length;
    }

    function fill(uint256 i) external view returns (FillRec memory) {
        return _fills[i];
    }

    /// @dev Called by SimHyperCore when an order ran (filled or not).
    function recordFill(uint256 rec, uint64 filled, int256 cost) external {
        OrderRec storage o = _orders[rec - 1];
        (o.executed, o.executedBlock, o.filled, o.cost) = (true, uint64(block.number), filled, cost);
        _landed(o);
    }

    function recordSizeBefore(uint256 rec, uint64 size) external {
        _orders[rec - 1].sizeBefore = size;
    }

    /// @dev Called by SimHyperCore when an order was dropped or went to rest.
    function recordDrop(uint256 rec) external {
        (_orders[rec - 1].executed, _orders[rec - 1].executedBlock) = (true, uint64(block.number));
        _landed(_orders[rec - 1]);
    }

    function _landed(OrderRec storage o) internal {
        inQueue--;
        if (_opensPerp(o)) openInFlight[o.sender] -= uint256(o.sz) / 1e6 * o.refPx;
    }

    function _opensPerp(OrderRec storage o) internal view returns (bool) {
        return o.asset < 10_000 && !o.reduceOnly && o.tif == HLConstants.LIMIT_ORDER_TIF_IOC;
    }

    /// @dev Called by SimHyperCore for every fill.
    function pushFill(FillRec calldata f) external {
        _fills.push(f);
        _fillBlocks.push(uint64(block.number));
    }

    /// @notice The block fill `i` landed in (a resting order fills in a later block than it was sent).
    function fillBlock(uint256 i) external view returns (uint64) {
        return _fillBlocks[i];
    }

    uint64[] internal _fillBlocks;

    function enqueueAction(bytes memory data, uint256 value) public {
        enqueueAction(block.timestamp, data, value);
    }

    function enqueueAction(uint256 timestamp, bytes memory data, uint256 value) public {
        uint256 uniqueId = (uint256(timestamp) << 128) | uint256(_sequence++);
        _actions[uniqueId] = Action(timestamp, data, value);
        _actionQueue.insert(uniqueId);
    }

    function executeQueuedActions(bool expectRevert) external {
        bool atLeastOneFail;
        while (_actionQueue.length() > 0) {
            Action memory action = _actions[_actionQueue.peek()];
            if (action.timestamp > block.timestamp) break;
            (bool success,) = SIM_CORE.call{value: action.value}(action.data);
            if (!success) atLeastOneFail = true;
            if (revertOnFailure && !success && !expectRevert) {
                revert("CoreWriter action failed: Reverting due to revertOnFailure flag");
            }
            _actionQueue.pop();
        }
        if (expectRevert && !atLeastOneFail) revert("Expected revert, but action succeeded");
        SimHyperCore(payable(SIM_CORE)).processStakingWithdrawals();
    }

    function tokenTransferCallback(uint64 token, address from, uint256 value) public {
        tokenTransferCallback(msg.sender, token, from, value);
    }

    function tokenTransferCallback(address sender, uint64 token, address from, uint256 value) public {
        enqueueAction(
            abi.encodeWithSignature("executeTokenTransfer(address,uint64,address,uint256)", sender, token, from, value),
            0
        );
    }

    function nativeTransferCallback(address sender, address from, uint256 value) public payable {
        enqueueAction(
            abi.encodeWithSignature("executeNativeTransfer(address,address,uint256)", sender, from, value), value
        );
    }

    function sendRawAction(bytes calldata data) external {
        require(uint8(data[0]) == 1);
        uint24 kind = (uint24(uint8(data[1])) << 16) | (uint24(uint8(data[2])) << 8) | (uint24(uint8(data[3])));
        emit RawAction(msg.sender, data);
        uint256 rec;
        if (kind == HLConstants.LIMIT_ORDER_ACTION) rec = _record(msg.sender, data[4:]);
        // Refused or ignored: emitted as on chain, never runs (W6).
        if (kind == refuseKind || (kind == HLConstants.CANCEL_ORDER_BY_CLOID_ACTION && cancelsIgnored)) {
            if (rec != 0) (_orders[rec - 1].executed, _orders[rec - 1].executedBlock) = (true, uint64(block.number));
            return;
        }
        if (rec != 0) {
            inQueue++;
            if (_opensPerp(_orders[rec - 1])) {
                openInFlight[msg.sender] += uint256(_orders[rec - 1].sz) / 1e6 * _orders[rec - 1].refPx;
            }
        }
        uint256 delay = kind == HLConstants.VAULT_TRANSFER_ACTION
            ? VAULT_TRANSFER_DELAY
            : (kind == HLConstants.LIMIT_ORDER_ACTION ? orderDelay : 0);
        enqueueAction(
            block.timestamp + delay, abi.encodeCall(SimHyperCore.runAction, (msg.sender, kind, data[4:], rec)), 0
        );
    }

    function _record(address sender, bytes calldata args) internal returns (uint256) {
        (uint32 asset, bool isBuy,, uint64 sz, bool reduceOnly, uint8 tif,) =
            abi.decode(args, (uint32, bool, uint64, uint64, bool, uint8, uint128));
        bool perp = asset < 10_000 || asset >= 100_000;
        uint64 ref = perp
            ? SimHyperCore(payable(SIM_CORE)).readMarkPx(asset)
            : PxStub(HLConstants.ORACLE_PX_PRECOMPILE_ADDRESS).px(spotOracle[asset]);
        _orders.push(
            OrderRec({
                sender: sender,
                asset: asset,
                isBuy: isBuy,
                reduceOnly: reduceOnly,
                tif: tif,
                sz: sz,
                refPx: ref,
                sentBlock: uint64(block.number),
                tag: tag,
                label: label,
                executed: false,
                executedBlock: 0,
                filled: 0,
                cost: 0,
                sizeBefore: 0
            })
        );
        return _orders.length;
    }
}

/// @notice The simulator's HyperCore with the hold of resting spot orders (SpotHoldHyperCore) and the HyperCore rules
///         the random campaign needs that the stock simulator does not keep. No storage of its own (etched over the
///         simulator). Each CoreWriter action runs through `runAction`:
///         - a reduce-only perp order never opens or flips a position (clamped to what is open; dropped when flat or
///           on the same side), as on HyperCore;
///         - an IOC spot order that cannot fill at once is dropped (the stock simulator rests it);
///         - a cancel by client id removes the resting order (the stock simulator ignores cancels);
///         - a perp-to-spot USD transfer above the withdrawable margin is refused;
///         and the account value is computed as HyperCore computes it (`hlSummary`): balance plus the whole unrealised
///         PnL. The stock simulator divides the unrealised PnL by the leverage, so its account value and realised USD
///         jump when a position closes, which would put the simulator's arithmetic into every closing-cost
///         measurement.
contract SimHyperCore is SpotHoldHyperCore {
    using EnumerableSet for EnumerableSet.UintSet;

    function runAction(address sender, uint24 kind, bytes calldata data, uint256 rec) external {
        require(msg.sender == address(this) || msg.sender == SIM_WRITER);
        if (kind == HLConstants.CANCEL_ORDER_BY_CLOID_ACTION) {
            (, uint128 cloid) = abi.decode(data, (uint32, uint128));
            this.dropPending(sender, cloid);
            return;
        }
        if (kind == HLConstants.USD_CLASS_TRANSFER_ACTION) {
            UsdClassTransferAction memory t = abi.decode(data, (UsdClassTransferAction));
            if (!t.toPerp && t.ntl > hlWithdrawable(sender)) return;
            executeUsdClassTransfer(sender, t);
            return;
        }
        if (kind != HLConstants.LIMIT_ORDER_ACTION) {
            this.executeRawAction(sender, kind, data);
            // The stock simulator's spot send to a system address (a bridge to HyperEVM) leaves a `startPrank` of the
            // system address running in HyperCore's frame: every later call HyperCore makes would come from it.
            try vm.stopPrank() {} catch {}
            return;
        }
        LimitOrderAction memory a = abi.decode(data, (LimitOrderAction));
        if (a.asset < 10_000 || a.asset >= 100_000) _runPerp(sender, a, rec);
        else _runSpot(sender, a, rec);
    }

    function _runPerp(address sender, LimitOrderAction memory a, uint256 rec) internal {
        uint32 perp = a.asset >= 100_000 ? a.asset - 100_000 : a.asset;
        int64 before = _accounts[sender].positions[perp].szi;
        uint8 szDecimals = _perpAssetInfo[perp].szDecimals;
        if (a.reduceOnly) {
            if (before == 0 || (a.isBuy && before > 0) || (!a.isBuy && before < 0)) return _drop(rec);
            uint256 open = uint256(uint64(before > 0 ? before : -before)) * 10 ** (8 - szDecimals);
            if (a.sz > open) a.sz = uint64(open);
        }
        uint64 mark = readMarkPx(perp);
        // The stock simulator reverts here for an account short of margin; HyperCore would reject the order.
        try this.perpOrder(sender, a) {}
        catch {
            return _drop(rec);
        }
        int64 afterSzi = _accounts[sender].positions[perp].szi;
        uint64 q = uint64(afterSzi > before ? afterSzi - before : before - afterSzi);
        uint64 fee = q == 0 ? 0 : uint64(uint256(q) * mark * perpMakerFee / FEE_DENOMINATOR);
        // For a perp fill `tokenDelta` carries the position size before it: the simulator re-books the entry notional
        // at a whole average entry price (rounded down) after a partial close, which moves the account value by less
        // than one unit per size unit.
        if (q != 0) {
            ChaosCoreWriter(SIM_WRITER)
                .pushFill(FillRec(sender, a.asset, 0, int256(before > 0 ? before : -before), fee));
        }
        if (rec == 0) return;
        OrderRec memory o = ChaosCoreWriter(SIM_WRITER).order(rec - 1);
        int256 slip = a.isBuy
            ? int256(uint256(q)) * (int256(uint256(mark)) - int256(uint256(o.refPx)))
            : int256(uint256(q)) * (int256(uint256(o.refPx)) - int256(uint256(mark)));
        ChaosCoreWriter(SIM_WRITER).recordFill(rec, q, slip + int256(uint256(fee)));
        ChaosCoreWriter(SIM_WRITER).recordSizeBefore(rec, uint64(before > 0 ? before : -before));
    }

    /// @dev External so a revert of the simulator's perp execution can be caught.
    function perpOrder(address sender, LimitOrderAction memory a) external {
        executePerpLimitOrder(sender, a);
    }

    /// @dev External so a revert of the simulator's spot execution can be caught.
    function spotOrder(address sender, LimitOrderAction memory a) external {
        executeSpotLimitOrder(sender, a);
    }

    function _runSpot(address sender, LimitOrderAction memory a, uint256 rec) internal {
        PrecompileLib.SpotInfo memory info = readSpotInfo(uint32(HLConversions.assetToSpotId(a.asset)));
        bool executable = _spotExecutable(a, info);
        if (!executable && a.encodedTif == HLConstants.LIMIT_ORDER_TIF_IOC) return _drop(rec);
        (int256 usdcDelta, bool ok) = _spotFill(sender, a, info);
        if (!ok) return _drop(rec);
        if (!executable) {
            // Resting (GTC/ALO): it fills later through `safeProcessPendingOrders`.
            if (rec != 0) ChaosCoreWriter(SIM_WRITER).recordDrop(rec);
            return;
        }
        if (rec == 0) return;
        // Reference value of the order's size at the token's oracle (raw oracle has 4 decimals for these coins: sz is
        // 1e8 x tokens, so sz x px / 1e6 is USDC with 6 decimals); spot USDC has 8 decimals.
        int256 refValue = int256(uint256(a.sz) * ChaosCoreWriter(SIM_WRITER).order(rec - 1).refPx / 1e6);
        ChaosCoreWriter(SIM_WRITER)
            .recordFill(rec, a.sz, a.isBuy ? -usdcDelta / 100 - refValue : refValue - usdcDelta / 100);
    }

    function _spotExecutable(LimitOrderAction memory a, PrecompileLib.SpotInfo memory info) internal returns (bool) {
        uint64 px =
            readSpotPx(uint32(HLConversions.assetToSpotId(a.asset))) * uint64(10 ** _tokens[info.tokens[0]].szDecimals);
        return a.isBuy ? a.limitPx >= px : a.limitPx <= px;
    }

    /// @dev Runs a spot order and logs its fill (if it filled); returns the USDC it moved (8 decimals).
    function _spotFill(address sender, LimitOrderAction memory a, PrecompileLib.SpotInfo memory info)
        internal
        returns (int256 usdcDelta, bool ok)
    {
        uint64 usdcBefore = _accounts[sender].spot[info.tokens[1]];
        uint64 tokenBefore = _accounts[sender].spot[info.tokens[0]];
        try this.spotOrder(sender, a) {
            ok = true;
        } catch {
            return (0, false);
        }
        usdcDelta = int256(uint256(_accounts[sender].spot[info.tokens[1]])) - int256(uint256(usdcBefore));
        int256 tokenDelta = int256(uint256(_accounts[sender].spot[info.tokens[0]])) - int256(uint256(tokenBefore));
        if (usdcDelta != 0 || tokenDelta != 0) {
            ChaosCoreWriter(SIM_WRITER).pushFill(FillRec(sender, a.asset, usdcDelta, tokenDelta, 0));
        }
    }

    function _drop(uint256 rec) internal {
        if (rec != 0) ChaosCoreWriter(SIM_WRITER).recordDrop(rec);
    }

    /// @notice Resting spot orders that can fill now fill (as `processPendingOrders`); one that cannot be paid for is
    ///         dropped (HyperCore would cancel it) instead of reverting the whole block.
    function safeProcessPendingOrders() external {
        for (uint256 i = _pendingOrders.length; i > 0; i--) {
            if (i > _pendingOrders.length) continue;
            PendingOrder memory o = _pendingOrders[i - 1];
            uint32 spotId = uint32(HLConversions.assetToSpotId(o.action.asset));
            PrecompileLib.SpotInfo memory info = readSpotInfo(spotId);
            uint64 px = readSpotPx(spotId) * uint64(10 ** _tokens[info.tokens[0]].szDecimals);
            bool executable = o.action.isBuy ? o.action.limitPx >= px : o.action.limitPx <= px;
            if (!executable) continue;
            _pendingOrders[i - 1] = _pendingOrders[_pendingOrders.length - 1];
            _pendingOrders.pop();
            uint64 usdcBefore = _accounts[o.sender].spot[info.tokens[1]];
            uint64 tokenBefore = _accounts[o.sender].spot[info.tokens[0]];
            try this.spotOrder(o.sender, o.action) {
                ChaosCoreWriter(SIM_WRITER)
                    .pushFill(
                        FillRec(
                            o.sender,
                            o.action.asset,
                            int256(uint256(_accounts[o.sender].spot[info.tokens[1]])) - int256(uint256(usdcBefore)),
                            int256(uint256(_accounts[o.sender].spot[info.tokens[0]])) - int256(uint256(tokenBefore)),
                            0
                        )
                    );
            } catch {}
        }
    }

    /// @notice Drops every resting order of `user` (a stop's `emergencyCancel` by HyperCore order id, which the
    ///         simulator cannot match).
    function dropAllPending(address user) external {
        for (uint256 i = _pendingOrders.length; i > 0; i--) {
            if (_pendingOrders[i - 1].sender != user) continue;
            _pendingOrders[i - 1] = _pendingOrders[_pendingOrders.length - 1];
            _pendingOrders.pop();
        }
    }

    function pendingCount(address user) external view returns (uint256 n) {
        for (uint256 i = 0; i < _pendingOrders.length; i++) {
            if (_pendingOrders[i].sender == user) n++;
        }
    }

    /// @notice HyperCore's account margin summary for `user` on `dex`: balance plus the whole unrealised PnL (longs:
    ///         size x mark - entry notional; shorts: entry notional - size x mark), the positions' notional at the mark,
    ///         margin at their leverage, and the realised USD (account value minus the signed notional).
    function hlSummary(uint32 dex, address user) public returns (PrecompileLib.AccountMarginSummary memory s) {
        int256 value = int256(uint256(_accounts[user].perpBalance[dex]));
        int256 signedNtl;
        uint256 n = _userPerpPositions[dex][user].length();
        for (uint256 i = 0; i < n; i++) {
            uint32 perp = uint32(_userPerpPositions[dex][user].at(i));
            PrecompileLib.Position memory p = _accounts[user].positions[perp];
            if (p.szi == 0) continue;
            uint256 mark = readMarkPx(perp);
            uint256 ntl = uint256(uint64(p.szi > 0 ? p.szi : -p.szi)) * mark;
            value += p.szi > 0 ? int256(ntl) - int256(uint256(p.entryNtl)) : int256(uint256(p.entryNtl)) - int256(ntl);
            signedNtl += p.szi > 0 ? int256(ntl) : -int256(ntl);
            s.ntlPos += uint64(ntl);
            s.marginUsed += uint64(ntl / (p.leverage == 0 ? 1 : p.leverage));
        }
        s.accountValue = int64(value);
        s.rawUsd = int64(value - signedNtl);
    }

    /// @notice What HyperCore lets leave the perp account: the account value above the transfer margin (the larger of
    ///         a tenth of the notional and the initial margin), and never so much that the balance falls under the
    ///         initial margin (the stock simulator's margin arithmetic is unsigned and would underflow).
    function hlWithdrawable(address user) public returns (uint64) {
        PrecompileLib.AccountMarginSummary memory s = hlSummary(0, user);
        uint256 req;
        uint256 initial;
        uint256 n = _userPerpPositions[0][user].length();
        for (uint256 i = 0; i < n; i++) {
            uint32 perp = uint32(_userPerpPositions[0][user].at(i));
            PrecompileLib.Position memory p = _accounts[user].positions[perp];
            if (p.szi == 0) continue;
            uint256 ntl = uint256(uint64(p.szi > 0 ? p.szi : -p.szi)) * readMarkPx(perp);
            uint256 im = p.entryNtl / (p.leverage == 0 ? 1 : p.leverage);
            req += ntl / 10 > im ? ntl / 10 : im;
            initial += im;
        }
        int256 a = int256(s.accountValue) - int256(req);
        int256 b = int256(uint256(_accounts[user].perpBalance[0])) - int256(initial);
        int256 w = a < b ? a : b;
        return w > 0 ? uint64(uint256(w)) : 0;
    }
}

/// @notice Account margin summary precompile (0x80F) answering from `SimHyperCore.hlSummary`.
contract HlSummaryPrecompile {
    fallback(bytes calldata data) external returns (bytes memory) {
        (uint32 dex, address user) = abi.decode(data, (uint32, address));
        return abi.encode(SimHyperCore(payable(SIM_CORE)).hlSummary(dex, user));
    }
}

/// @notice Withdrawable precompile (0x803) answering from `SimHyperCore.hlWithdrawable`.
contract HlWithdrawablePrecompile {
    fallback(bytes calldata data) external returns (bytes memory) {
        address user = abi.decode(data, (address));
        return abi.encode(SimHyperCore(payable(SIM_CORE)).hlWithdrawable(user));
    }
}

/// @notice Oracle price precompile (0x807) answering from its own storage: a real call (so the gas estimate prices
///         each oracle read) and no `vm.mockCall` (the gas estimate clears mocks).
contract PxStub {
    mapping(uint32 perp => uint64) internal _px;

    function set(uint32 perp, uint64 px_) external {
        _px[perp] = px_;
    }

    function px(uint32 perp) external view returns (uint64) {
        return _px[perp];
    }

    fallback(bytes calldata data) external returns (bytes memory) {
        return abi.encode(_px[abi.decode(data, (uint32))]);
    }
}

/// @notice Borrow/lend user state precompile (0x811) for an account that never used lending: the call fails (knowledge
///         P6). The stock simulator would ask an RPC node.
contract NoLendingPrecompile {
    fallback() external {
        revert();
    }
}
