// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Vm, VmSafe} from "forge-std/Vm.sol";

import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {BPS, PRICE_SCALE, SPOT_ASSET_OFFSET} from "../../src/types/Constants.sol";
import {AssetState, TrackedSpot, Withdrawal} from "../../src/types/VaultTypes.sol";
import {MockCoreDepositWallet} from "../mocks/MockCoreDepositWallet.sol";
import {StrictRandomGhost} from "./StrictRandomGhost.sol";
import {FillRec, OrderRec, SIM_WRITER} from "./StrictRandomSim.sol";

/// @notice Layer 2 of the strict random handler (see StrictRandomGhost): every vault call goes through `_call`, which
///         prices it, parses its events into the ghost state and checks the rules after it; the block hooks move
///         prices, donate and land fills between calls.
abstract contract StrictRandomChecks is StrictRandomGhost {
    /*//////////////////////////////////////////////////////////////
                         The call wrapper and its checks
    //////////////////////////////////////////////////////////////*/

    /// @dev Calls the vault as `from` and checks the call: value conservation (the NAV moves only by what the call
    ///      books), the price for the holders who stay, each withdrawal against its quote, payment order, refunds, the
    ///      closing-cost measurement against what the closes really cost, outsiders' calls against every claim, and
    ///      (for the queue, the stop and the distribution) the chain-gas estimate.
    function _call(uint8 kind, address from, bytes memory data) internal returns (bool ok, bytes memory ret) {
        calls[kind]++;
        if (kind == K_ORDER || kind == K_CANCEL) restingTouched = true;
        _pre(kind, from);
        if (_gasKind(kind, data) && ++gasTick % gasEvery == 0) _estimate(kind, from, data);
        writer.setTag(kind, 0);
        vm.recordLogs();
        vm.prank(from);
        (ok, ret) = address(vault).call(data);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        writer.setTag(0, 0);
        if (!ok) return (ok, ret);
        callsOk[kind]++;
        _parse(logs);
        _post();
    }

    function _pre(uint8 kind, address from) internal {
        delete c;
        c.kind = kind;
        c.outsider = from != leader && from != trader && vault.balanceOf(from) == 0 && !_isDepositor(from);
        c.wasEmergency = vault.emergency();
        c.navBefore = _nav();
        c.priceBefore = _price();
        c.supplyBefore = vault.totalSupply();
        c.leaderBefore = vault.balanceOf(leader);
        c.ordersBefore = writer.orderCount();
        (uint256 fraction,,) = vault.openRound();
        c.roundDue = fraction != 0 || block.number > vault.lastRoundBlock() + factory.tunables().coreCreditBlocks;
        try vault.quotePrices() returns (uint256 d, uint256 w) {
            (c.quoteDeposit, c.quoteWithdraw) = (d, w);
            uint256 need = Math.mulDiv(vault.lockedShares(), w, PRICE_SCALE);
            uint256 free =
                _cash() + _coreFree() + (vault.pendingToCoreBlock() == block.number ? vault.pendingToCore() : 0);
            c.shortBefore = fraction != 0 || need > free;
        } catch {}
        if (c.outsider) c.balancesBefore = _balancesHash();
        c.trackedBefore = _trackedMask();
        delete balBefore;
        delete balExpected;
        for (uint256 i = 0; i <= depositors.length; i++) {
            balBefore.push(vault.balanceOf(_holderAt(i)));
            balExpected.push(0);
        }
        c.pendingBefore = vault.pendingToCore();
        c.pendingStale = c.pendingBefore != 0 && vault.pendingToCoreBlock() < block.number;
    }

    function _parse(Vm.Log[] memory logs) internal {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != address(vault)) continue;
            bytes32 sig = logs[i].topics[0];
            c.events++;
            if (sig == IOpenVault.Deposited.selector) {
                _onDeposited(logs[i]);
            } else if (sig == IOpenVault.Withdrawn.selector) {
                _onWithdrawn(logs[i]);
            } else if (sig == IOpenVault.WithdrawalPaid.selector) {
                _onPaid(logs[i]);
            } else if (sig == IOpenVault.DistributionRound.selector) {
                _onRound(logs[i]);
            } else if (sig == IOpenVault.ClosingRound.selector) {
                (,, bool done) = abi.decode(logs[i].data, (uint256, uint256, bool));
                c.reduced = true;
                if (done) rounds++;
                else chunkedRounds++;
            } else if (sig == IOpenVault.PerformanceFeeTaken.selector) {
                // The fee's shares leave the paid holder (counted with the payment, `_onPaid`) for the leader and
                // the platform in the call; they are not burned.
                (uint256 leaderShares, uint256 platformShares,) = abi.decode(logs[i].data, (uint256, uint256, uint256));
                _expectShares(leader, int256(leaderShares));
            } else if (sig == IOpenVault.PlatformTradeFeePaid.selector) {
                // `asset` is indexed; the data holds (notional, fee, to, shares): the whole fee in USDC and the
                // platform's shares of it.
                (, uint256 fee, address to, uint256 shares) =
                    abi.decode(logs[i].data, (uint256, uint256, address, uint256));
                if (to != feeRouter) _fail("a trading fee's shares went elsewhere than the FeeRouter");
                c.fees += fee;
                c.feeShares += shares;
                tradeFeesCharged += fee;
            } else if (sig == IOpenVault.ReferralSharesPaid.selector) {
                // `referrer` and `user` indexed; (shares, price) in the data. With the leader as `user` it is the
                // leader referrer's part of a trading fee (the leader pays no performance fee).
                (uint256 shares,) = abi.decode(logs[i].data, (uint256, uint256));
                address user = address(uint160(uint256(logs[i].topics[2])));
                if (user == leader) c.feeShares += shares;
                _expectShares(address(uint160(uint256(logs[i].topics[1]))), int256(shares));
            }
        }
        _expectShares(leader, -int256(c.feeShares));
    }

    function _onDeposited(Vm.Log memory log) internal {
        (uint256 assets, uint256 shares, uint256 price) = abi.decode(log.data, (uint256, uint256, uint256));
        c.depNet += int256(assets);
        c.minted += shares;
        _expectShares(address(uint160(uint256(log.topics[1]))), int256(shares));
        if (c.quoteDeposit != 0 && _diff(price, c.quoteDeposit) > 1) _fail("deposit priced off its quote");
        // What the depositor left for the others at the mark price: never negative (no dilution).
        if (int256(assets) - int256(Math.mulDiv(shares, c.priceBefore, PRICE_SCALE)) < -2) {
            _fail("a deposit got shares below the mark price (dilution)");
        }
    }

    function _onWithdrawn(Vm.Log memory log) internal {
        uint256 id = uint256(log.topics[1]);
        (uint256 shares, uint256 unit) = abi.decode(log.data, (uint256, uint256));
        // I2: the price quoted is the exit side, never above the exit quote; nothing leaves the vault at a request
        // (the shares stay locked in the owner's balance and in the supply).
        if (unit > c.quoteWithdraw + 1) _fail("withdrawal quoted above the exit price");
        ids.push(id);
        _ghost(id, address(uint160(uint256(log.topics[2]))), shares, unit);
    }

    /// @dev Records the withdrawal's ghost from the event and the record.
    function _ghost(uint256 id, address owner, uint256 shares, uint256 unit) internal {
        Withdrawal memory w = vault.withdrawal(id);
        WGhost storage g = wg[id];
        g.owner = owner;
        g.shares = shares;
        g.unit0 = unit;
        // (The record may already be paid in part or whole: the request's own call pays what the cash covers.)
        if (w.shares != shares || w.owner != owner) _fail("withdrawal recorded other than the event says");
    }

    /// @dev Whether every share of withdrawal `id` has been paid.
    function _paid(OpenVault v, uint256 id) internal view returns (bool) {
        Withdrawal memory w = v.withdrawal(id);
        return w.shares != 0 && w.paidShares == w.shares;
    }

    function _expectShares(address who, int256 delta) internal {
        for (uint256 i = 0; i < balExpected.length; i++) {
            if (_holderAt(i) == who) {
                balExpected[i] += delta;
                return;
            }
        }
    }

    function _holderAt(uint256 i) internal view returns (address) {
        return i == depositors.length ? leader : depositors[i];
    }

    function _onPaid(Vm.Log memory log) internal {
        uint256 id = uint256(log.topics[1]);
        address owner = address(uint160(uint256(log.topics[2])));
        (uint256 shares, uint256 assets, uint256 fee,, bool done) =
            abi.decode(log.data, (uint256, uint256, uint256, uint256, bool));
        // What left the vault: the owner's part and the platform's close fee (to the FeeRouter).
        c.paid += assets + fee;
        c.burned += shares;
        paidGhost += assets;
        WGhost storage g = wg[id];
        if (g.owner != address(0) && owner != g.owner) _fail("paid to someone else than the withdrawer");
        // I2: a payment is for something and at the call's price: the shares at the exit price before the call (the
        // performance fee comes off the shares, the close fee off the payout).
        uint256 worth = Math.mulDiv(shares, c.quoteWithdraw, PRICE_SCALE);
        // A remainder worth less than a unit of USDC is closed for nothing (by design).
        bool dust = done && worth <= 1;
        if (shares == 0 || (assets == 0 && !dust)) _fail("a withdrawal was paid nothing");
        if (assets + fee > worth + 1) _fail("a withdrawal was paid above the exit price");
        // The close fee is at most the payout, never more than `closeFeeBps` of the shares' part of a position
        // worth at most MAX_LEVERAGE_X times the vault (the campaign's leverage cap).
        if (fee > Math.mulDiv(worth, uint256(vault.closeFeeBps()) * 60, BPS) + 1) _fail("close fee over the cap");
        chargesCollected += worth > assets + fee ? worth - assets - fee : 0;
        g.received += assets;
        g.paidShares += shares;
        if (g.paidShares > g.shares) _fail("a withdrawal was paid more shares than it locked");
        if (done != (g.paidShares == g.shares)) _fail("a withdrawal's done flag is off");
        // The shares leave the owner: burned, or moved to the leader and the platform as the fee (those moves are
        // counted on their side alone, `_parse`).
        _expectShares(owner, -int256(shares));
        for (uint256 j = ledgerCursor; j < id; j++) {
            if (!_paid(vault, j)) {
                _fail("withdrawal paid before an earlier one");
                break;
            }
        }
    }

    function _onRound(Vm.Log memory log) internal {
        (, uint256 setAside) = abi.decode(log.data, (uint256, uint256));
        c.setAside += setAside;
    }

    /// @dev After a call: the NAV moved only by what it booked; nobody who stayed lost; outsiders changed no claim.
    function _post() internal {
        int256 navAfter = _nav();
        if (c.navBefore == type(int256).min || navAfter == type(int256).min) return;
        // A token joining the tracked list (a buy, `reactivate`) brings its balance into the NAV; a pruned one takes its
        // dust out (NC-4). A request moves nothing: the shares stay in the supply until they are paid.
        int256 expected = c.depNet - int256(c.paid) - int256(c.setAside) + _trackedChange();
        int256 diff = navAfter - c.navBefore - expected;
        int256 tol = int256(4 + c.events);
        // R3-R5: USDC sent to HyperCore in an earlier block that reads unseen before the call (the account fell under
        // its landing mark since the credit: a loss, an oracle move on a tracked token) is counted in the NAV on top
        // of the account that holds it. A call that lifts the account back over the mark without a settlement (a spot
        // buy tracking a token the account held: `_openOn` runs after `_checkOrder` settled) reads it landed, and the
        // NAV drops by exactly that amount inside the call; the across-block check gives the same slack. Allowed once,
        // for exactly the amount, and counted; the price check then starts from the NAV without it.
        if (c.pendingStale && diff + int256(c.pendingBefore) <= tol && diff + int256(c.pendingBefore) >= -tol) {
            inFlightReadLandedInCall++;
            diff += int256(c.pendingBefore);
            c.navBefore -= int256(c.pendingBefore);
            c.priceBefore = c.navBefore > 0 && c.supplyBefore > 0
                ? Math.mulDiv(uint256(c.navBefore), PRICE_SCALE, c.supplyBefore)
                : 0;
        }
        if (diff > tol || diff < -tol) {
            _record(
                "conservation in a call",
                string.concat(
                    "kind ",
                    vm.toString(c.kind),
                    ": NAV moved by ",
                    vm.toString(navAfter - c.navBefore),
                    ", booked ",
                    vm.toString(expected)
                )
            );
        }
        // The share price for those who stayed: never down (except a pruned token's dust), outside the distribution.
        if (!c.wasEmergency && c.kind != K_DISTRIBUTE && c.priceBefore != 0) {
            uint256 priceAfter = _price();
            // A pruned token's dust may lower the price for stayers. The platform's trading fee an order paid may
            // not: it moves the leader's shares and nothing else (`_checkTradeFee`: the same to the unit).
            uint256 slack = c.kind == K_PRUNE ? Math.mulDiv(vault.DUST_USD(), PRICE_SCALE, c.supplyBefore) : 0;
            // (The NAV's rounding the conservation check allows, `tol`.)
            slack += Math.mulDiv(uint256(tol), PRICE_SCALE, vault.totalSupply());
            if (priceAfter + priceAfter / 1e12 + 2 + slack < c.priceBefore) {
                _record(
                    "price fell for stayers",
                    string.concat(
                        "kind ", vm.toString(c.kind), ": ", vm.toString(c.priceBefore), " -> ", vm.toString(priceAfter)
                    )
                );
            }
        }
        // An outsider's call never moves anyone's shares, but by paying the queue (the paid shares burned, the fee's
        // moved: counted on each side, `_onPaid`, `_parse`), a payment of 0 included: a record whose shares left are
        // worth less than a unit is closed for nothing, its shares burned (seed 0x42, review 18 run).
        if (c.outsider && c.paid == 0 && c.burned == 0 && _balancesHash() != c.balancesBefore) {
            _fail("an outsider's call moved someone's shares");
        }
        // I1 for shares: every share of the leader's and the depositors' moved by one of the call's events (a
        // deposit, a burn, fee shares paid).
        for (uint256 i = 0; i < balBefore.length; i++) {
            int256 delta = int256(vault.balanceOf(_holderAt(i))) - int256(balBefore[i]);
            if (delta != balExpected[i]) _fail("shares moved by other than the call's events");
        }
    }

    /*//////////////////////////////////////////////////////////////
                              Gas estimate (M9)
    //////////////////////////////////////////////////////////////*/

    function _gasKind(uint8 kind, bytes memory) internal pure returns (bool) {
        return kind == K_DEPOSIT || kind == K_WITHDRAW || kind == K_PROCESS || kind == K_STOP || kind == K_ECLOSE
            || kind == K_DISTRIBUTE;
    }

    /// @dev The M9 method: record every precompile read and CoreWriter action of the call, run it again with the reads
    ///      answered by mocks of their own results and the CoreWriter mocked out (the EVM work), and price the reads at
    ///      2000 + 65 gas per byte (30k for a failed one), 30k per CoreWriter action, 80k per CoreDepositWallet credit
    ///      and 40k more per USDC transfer, plus the transaction's base cost. State is restored after both runs.
    function _estimate(uint8 kind, address from, bytes memory data) internal {
        uint256 start = vm.snapshotState();
        vm.startStateDiffRecording();
        vm.prank(from);
        (bool ok,) = address(vault).call(data);
        VmSafe.AccountAccess[] memory accesses = vm.stopAndReturnStateDiff();
        vm.revertToState(start);
        if (!ok) {
            vm.deleteStateSnapshot(start);
            return;
        }
        (uint256 readGas, uint256 otherGas) = _mockAndPrice(accesses);
        vm.mockCall(SIM_WRITER, abi.encodeWithSignature("sendRawAction(bytes)"), "");
        vm.prank(from);
        uint256 gas = gasleft();
        (ok,) = address(vault).call(data);
        uint256 evmGas = gas - gasleft();
        vm.revertToState(start);
        vm.deleteStateSnapshot(start);
        vm.clearMockedCalls();
        if (!ok) return;
        uint256 chain = 21_000 + 16 * data.length + evmGas + readGas + otherGas;
        gasEstimates++;
        if (chain > maxChainGas[kind]) maxChainGas[kind] = chain;
        if (chain > CHAIN_GAS_BUDGET) overBudget++;
        if (chain > CHAIN_GAS_LIMIT) {
            _record("chain gas over 3M", string.concat("kind ", vm.toString(kind), ": ", vm.toString(chain)));
        }
    }

    function _mockAndPrice(VmSafe.AccountAccess[] memory accesses)
        internal
        returns (uint256 readGas, uint256 otherGas)
    {
        for (uint256 i = 0; i < accesses.length; i++) {
            VmSafe.AccountAccess memory a = accesses[i];
            if (a.kind != VmSafe.AccountAccessKind.Call && a.kind != VmSafe.AccountAccessKind.StaticCall) continue;
            uint160 to = uint160(a.account);
            if (to >= 0x800 && to < 0x820) {
                (bool readOk, bytes memory out) = a.account.staticcall(a.data);
                if (readOk) {
                    vm.mockCall(a.account, a.data, out);
                    readGas += 2000 + 65 * (a.data.length + out.length);
                } else {
                    vm.mockCallRevert(a.account, a.data, out);
                    readGas += FAILED_READ_GAS;
                }
            } else if (a.account == SIM_WRITER && a.kind == VmSafe.AccountAccessKind.Call) {
                otherGas += CW_GAS;
            } else if (a.account == HLConstants.CORE_DEPOSIT_WALLET && a.kind == VmSafe.AccountAccessKind.Call) {
                otherGas += CDW_GAS;
            } else if (a.account == address(usdc) && a.kind == VmSafe.AccountAccessKind.Call) {
                otherGas += USDC_PROXY_GAS;
            }
        }
    }

    /*//////////////////////////////////////////////////////////////
                      After every action: state invariants
    //////////////////////////////////////////////////////////////*/

    function _begin() internal {
        step++;
    }

    function _end() internal {
        _checkLedger();
        _checkCoverage();
        if (restingTouched) _checkResting();
        restingTouched = false;
    }

    /// @dev I1 for the queue: the shares locked agree with the records (the unpaid shares of the records together) and
    ///      with the holders' locked shares; every id before payHead is done; what each record was paid matches the
    ///      events; the vault itself holds no shares.
    function _checkLedger() internal {
        uint256 next = vault.nextWithdrawalId();
        uint256 unpaid;
        uint256 head = vault.payHead();
        bool done = true;
        for (uint256 id = ledgerCursor; id < next; id++) {
            Withdrawal memory w = vault.withdrawal(id);
            if (done && _paid(vault, id)) ledgerCursor = id + 1;
            else done = false;
            unpaid += w.shares - w.paidShares;
            WGhost storage g = wg[id];
            if (g.owner != address(0)) {
                if (w.paidShares != g.paidShares || w.paidAssets != g.received) _fail("record != payments");
                if (vault.locked(g.owner) < w.shares - w.paidShares) _fail("owner holds less locked than the record");
            }
            if (id < head && !_paid(vault, id)) _fail("a withdrawal before payHead is unpaid");
        }
        if (vault.lockedShares() != unpaid) _fail("lockedShares != unpaid shares");
        if (vault.balanceOf(address(vault)) != 0) _fail("the vault holds shares");
    }

    /// @notice The closing rounds' realised cost against the charges collected (a design property, reported, not
    ///         forced): over every order a withdrawal's or a processing's call sent (the vault's own closes) that ran,
    ///         the simulator's cost against the reference the order was sized at (slippage plus the exchange fee;
    ///         negative: a better price), and the notional that filled.
    function closingCost() external view returns (int256 cost, uint256 filledNotional) {
        uint256 n = writer.orderCount();
        for (uint256 i = 0; i < n; i++) {
            OrderRec memory o = writer.order(i);
            if (o.sender != address(vault) || !o.executed || (o.tag != K_WITHDRAW && o.tag != K_PROCESS)) continue;
            cost += o.cost;
            filledNotional += uint256(o.filled) * o.refPx;
        }
    }

    /// @dev Every perp position and every listed token worth at least 10 USD is in the walks, or anyone can bring it
    ///      back (`reactivate`); the active set holds at most MAX_ACTIVE unless a reactivation took it past.
    function _checkCoverage() internal {
        (uint32[] memory active,) = vault.activeMarkets(0);
        TrackedSpot[] memory tracked = _tracked();
        uint256 count = active.length + tracked.length;
        if (count > maxActiveSeen) maxActiveSeen = count;
        if (count > vault.MAX_ACTIVE() && !reactivatedPastMax) _fail("more than MAX_ACTIVE active");
        uint256 open;
        uint256 hidden;
        for (uint256 i = 0; i < perps.length; i++) {
            int64 szi = core.readPosition(address(vault), perps[i]).szi;
            if (szi == 0) continue;
            open++;
            if (!_contains(active, perps[i])) {
                hidden++;
                _hidden(perps[i], count);
            }
        }
        if (open > maxOpenPerpsSeen) maxOpenPerpsSeen = open;
        for (uint256 i = 0; i < spotAssets.length; i++) {
            uint32 asset = spotAssets[i];
            if (_isTracked(tracked, spotToken[asset])) continue;
            if (_tokenValue(asset) >= vault.DUST_USD()) {
                hidden++;
                _hidden(asset, count);
            }
        }
        // What is hidden may come back past MAX_ACTIVE, by `reactivate` or a stop step naming it, now or once a
        // measurement or a deposit in flight lets it, several at once (review 3: the flag was set only from a try).
        if (count + hidden > vault.MAX_ACTIVE()) reactivatedPastMax = true;
    }

    /// @dev `asset` holds something the walks do not read: anyone must be able to reactivate it. It may wait
    ///      (`NotReady`) while a closing-cost measurement runs (outside a stop) or a deposit is in flight (review 3,
    ///      R3-2); past MAX_ACTIVE a token worth less than 1% of the NAV waits for room (`TooManyOpen`, review 3, I-6).
    ///      `_checkCoverage` sets the MAX_ACTIVE flag from the count of hidden assets.
    function _hidden(uint32 asset, uint256 activeCount) internal {
        hiddenSeen++;
        uint256 snap = vm.snapshotState();
        vm.prank(outsiders[0]);
        (bool ok, bytes memory ret) = address(vault).call(abi.encodeCall(vault.reactivate, (asset)));
        vm.revertToState(snap);
        vm.deleteStateSnapshot(snap);
        if (ok) return;
        bytes4 err = ret.length >= 4 ? bytes4(ret) : bytes4(0);
        if (err == IOpenVault.NotReady.selector && vault.pendingToCore() != 0) return;
        // Never past MAX_WALKED assets walked nor MAX_TRACKED_SPOTS tokens (review 18 R18-1): the token waits for room.
        if (
            asset >= SPOT_ASSET_OFFSET
                && ((err == IOpenVault.TooManyOpen.selector && activeCount >= MAX_WALKED)
                    || (err == IOpenVault.TooMany.selector && _tracked().length >= vault.MAX_TRACKED_SPOTS()))
        ) {
            tokensWaitingForRoom++;
            return;
        }
        if (err == IOpenVault.TooManyOpen.selector && asset >= SPOT_ASSET_OFFSET && activeCount >= vault.MAX_ACTIVE()) {
            int256 nav = vault.netAssets();
            if (nav > 0 && _tokenValue(asset) * BPS < uint256(nav) * REACTIVATE_PAST_MAX_BPS) {
                tokensWaitingForRoom++;
                return;
            }
        }
        _record("hidden asset not reactivatable", string.concat("asset ", vm.toString(asset)));
    }

    /// @dev Resting opening orders: each market's count and the exposure notional match the client ids placed and not
    ///      released.
    function _checkResting() internal {
        uint256 notional;
        uint256 nAssets = perps.length + spotAssets.length;
        uint256[] memory counts = new uint256[](nAssets);
        for (uint256 i = 0; i < counted.length; i++) {
            CloidGhost storage g = cg[counted[i]];
            notional += g.notional;
            counts[_assetIndex(g.asset)]++;
        }
        if (vault.restingOpen() != notional) _fail("restingOpen != resting opening orders not released");
        for (uint256 i = 0; i < nAssets; i++) {
            uint32 asset = i < perps.length ? perps[i] : spotAssets[i - perps.length];
            (, AssetState memory s) = vault.activeMarkets(asset);
            if (s.resting != counts[i]) {
                _fail("a market's resting count != its orders not released");
                break;
            }
        }
    }

    function _assetIndex(uint32 asset) internal view returns (uint256) {
        if (asset < SPOT_ASSET_OFFSET) return asset - perps[0];
        for (uint256 j = 0; j < spotAssets.length; j++) {
            if (spotAssets[j] == asset) return perps.length + j;
        }
        revert("unknown asset");
    }

    function _uncount(uint128 cloid) internal {
        cg[cloid].counted = false;
        for (uint256 i = 0; i < counted.length; i++) {
            if (counted[i] != cloid) continue;
            counted[i] = counted[counted.length - 1];
            counted.pop();
            return;
        }
    }

    function _checkPruned(uint32 asset) internal {
        if (asset < SPOT_ASSET_OFFSET) {
            if (core.readPosition(address(vault), asset).szi != 0) _fail("pruned a perp holding a position");
        } else if (_tokenValue(asset) >= vault.DUST_USD()) {
            _fail("pruned a token worth 10 USD or more");
        }
    }

    /*//////////////////////////////////////////////////////////////
                    Blocks: prices, donations, fills, NAV
    //////////////////////////////////////////////////////////////*/

    function _queueWarp(uint256 dt) internal {
        pendingWarp += dt;
    }

    /// @dev Ends the block and runs `count` more as HyperCore would: credits land, the block rolls, prices and
    ///      donations that were scheduled apply at the new block's start, then queued actions and resting orders run.
    ///      The NAV may move across blocks only by price moves on what the vault holds, donations and fills (their fee,
    ///      and for spot the gap between price and oracle); a USDC deposit still in flight gives slack (R5).
    function _advance(uint256 count) internal {
        fillSlack = 0;
        int256 nav0 = _nav();
        uint256 slack = vault.pendingToCore();
        uint256 f0 = writer.fillCount();
        int256 expected;
        bool liquidated;
        // The liveness drive jumps the blocks in one step: HyperCore runs every action due by then at once.
        uint256 jump = settling && count > 1 ? count - 1 : 0;
        if (jump != 0) count = 1;
        for (uint256 b = 0; b < count; b++) {
            MockCoreDepositWallet(HLConstants.CORE_DEPOSIT_WALLET).flush();
            vm.getRecordedLogs();
            vm.roll(block.number + 1 + jump);
            vm.warp(block.timestamp + 1 + jump + pendingWarp);
            pendingWarp = 0;
            expected += _applyHooks();
            if (core.isLiquidatable(address(vault))) {
                liquidated = true;
                liquidations++;
                lastLiquidationBlock = block.number;
            }
            core.liquidatePositions();
            writer.executeQueuedActions(false);
            core.safeProcessPendingOrders();
        }
        expected += _fillImpact(f0);
        int256 nav1 = _nav();
        if (liquidated || nav0 == type(int256).min || nav1 == type(int256).min) return;
        int256 diff = nav1 - nav0 - expected;
        int256 tol = int256(10 + (writer.fillCount() - f0) * 4 + fillSlack) + int256(slack);
        fillSlack = 0;
        if (diff > tol || diff < -tol) {
            _record(
                "conservation across a block",
                string.concat("NAV moved by ", vm.toString(nav1 - nav0), ", expected ", vm.toString(expected))
            );
        }
    }

    /// @dev Applies scheduled price moves and donations; returns what they add to the NAV.
    function _applyHooks() internal returns (int256 expected) {
        if (pendingPrices) {
            pendingPrices = false;
            for (uint256 i = 0; i < perps.length; i++) {
                uint32 perp = perps[i];
                if (nextOracle[perp] == 0) continue;
                int64 szi = core.readPosition(address(vault), perp).szi;
                expected += int256(szi) * (int256(uint256(nextMark[perp])) - int256(uint256(core.readMarkPx(perp))));
                expected += _tokenRepricing(perp, nextOracle[perp]);
                oracle.set(perp, nextOracle[perp]);
                core.setMarkPx(perp, nextMark[perp]);
                _setSpotPxFor(perp, nextOracle[perp]);
                (nextOracle[perp], nextMark[perp]) = (0, 0);
            }
        }
        if (pendingDonation != 0) {
            expected += _donate();
            pendingDonation = 0;
        }
    }

    function _tokenRepricing(uint32 perp, uint64 newPx) internal returns (int256 delta) {
        TrackedSpot[] memory tracked = _tracked();
        for (uint256 j = 0; j < spotAssets.length; j++) {
            uint32 asset = spotAssets[j];
            if (spotOraclePerp[asset] != perp || !_isTracked(tracked, spotToken[asset])) continue;
            uint256 bal = core.readSpotBalance(address(vault), spotToken[asset]).total;
            delta += int256(bal * newPx / 1e6) - int256(bal * oracle.px(perp) / 1e6);
        }
    }

    function _setSpotPxFor(uint32 perp, uint64 px) internal {
        for (uint256 j = 0; j < spotAssets.length; j++) {
            if (spotOraclePerp[spotAssets[j]] != perp) continue;
            // Spot raw price has 6 decimals for these tokens (8 - szDecimals); oracle raw has 4.
            core.setSpotPx(spotAssets[j] - SPOT_ASSET_OFFSET, px * 100);
        }
    }

    /// @dev Credits the scheduled donation on HyperCore (as a send from an outsider landing at the block's start).
    function _donate() internal returns (int256 added) {
        donations++;
        lastDonationBlock = block.number;
        uint256 amount = uint256(pendingDonation);
        uint8 kind = pendingDonationKind;
        if (kind <= 1) {
            lastUsdcDonationBlock = block.number;
            usdcGiftCount++;
        }
        if (kind == 0) {
            uint64 cur = core.readSpotBalance(address(vault), 0).total;
            core.forceSpotBalance(address(vault), 0, cur + uint64(amount * 100));
            added = int256(amount);
        } else if (kind == 1) {
            uint64 cur = core.readPerpBalance(address(vault), 0);
            core.forcePerpBalance(address(vault), 0, cur + uint64(amount));
            added = int256(amount);
        } else {
            uint64 token = pendingDonationToken;
            // `amount` USDC worth of the token (8 wei decimals), or a sliver under the 10 USD minimum.
            uint256 wei_ = kind == 3 ? amount * 1e8 / 25e6 : 2e8 / 10;
            uint64 cur = core.readSpotBalance(address(vault), token).total;
            core.forceSpotBalance(address(vault), token, cur + uint64(wei_));
            tokenGiftBlock[token] = block.number;
            for (uint256 j = 0; j < spotAssets.length; j++) {
                if (spotToken[spotAssets[j]] != token || !_isTracked(_tracked(), token)) continue;
                added = int256(wei_ * oracle.px(spotOraclePerp[spotAssets[j]]) / 1e6);
            }
        }
    }

    /// @dev What the vault's fills since `from` added to the NAV: minus each perp fee; for spot, the USDC moved plus
    ///      the tokens moved at their oracle while they are counted.
    function _fillImpact(uint256 from) internal returns (int256 impact) {
        uint256 n = writer.fillCount();
        if (n == from) return 0;
        TrackedSpot[] memory tracked = _tracked();
        for (uint256 i = from; i < n; i++) {
            FillRec memory f = writer.fill(i);
            if (f.sender != address(vault)) continue;
            if (f.asset < SPOT_ASSET_OFFSET) {
                impact -= int256(uint256(f.perpFee));
                fillSlack += uint256(f.tokenDelta);
                continue;
            }
            impact += f.usdcDelta / 100;
            if (_isTracked(tracked, spotToken[f.asset])) {
                impact += f.tokenDelta * int256(uint256(oracle.px(spotOraclePerp[f.asset]))) / 1e6;
            }
        }
    }
}
