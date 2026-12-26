// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Permit.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {CoreWriterLib} from "@hyper-evm-lib/src/CoreWriterLib.sol";
import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";

import {IPlatformBuilder} from "./interfaces/IOpenVault.sol";
import {CoreOrders} from "./libraries/CoreOrders.sol";
import {CoreRecovery} from "./libraries/CoreRecovery.sol";
import {CoreValuation} from "./libraries/CoreValuation.sol";
import {AssetState, CloseArgs, TrackedSpot, TradingMode, Withdrawal} from "./types/VaultTypes.sol";

import {OpenVaultBase} from "./OpenVaultBase.sol";

/// @title OpenVaultStop
/// @notice The vault's deposits, emergency stop, the closes after it, recovery, `reactivate`, `prune` and
///         `approveBuilder`. OpenVault forwards these calls here by DELEGATECALL, so they run on the vault's own storage
///         and HyperCore account. (Deposits live here rather than with the withdrawals in OpenVaultQueue only for the
///         24 KB contract size limit.)
/// @dev Deployed once and shared by every vault. Kept apart from OpenVault for the 24 KB contract size limit.
contract OpenVaultStop is OpenVaultBase {
    using SafeERC20 for IERC20;

    /// @dev Lowest share price a deposit is taken at (1e-6 USDC): below it the price has too few digits, and a loss of
    ///      one unit would cost a new depositor a large part of their money.
    uint256 internal constant MIN_DEPOSIT_PRICE = 1e12;
    /// @dev Past MAX_ACTIVE anyone's `reactivate` takes back a listed token only if its balance is worth at least this
    ///      share of the NAV (1%).
    uint256 internal constant REACTIVATE_PAST_MAX_BPS = 100;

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
        int256 core = _coreValue();
        (uint256 nav, uint256 supply,) = _syncAt(core);
        // Closing costs held back from withdrawals count in full, as if they all stayed: the conservative side for
        // the holders already in, since part comes back to the leavers as refunds. A deposit priced below it could be
        // timed just before a kept hold settles and take part of it; priced at it, the depositor pays at most their
        // share of what is later refunded, which `quotePrices` shows. Held perps count at the side worse for the
        // depositor (longs at the higher of mark and oracle, shorts at the lower), so shares never sell below fair
        // value on a pushed mark (strict mode; an Agent-mode vault holds no active list). Like a withdrawal, it
        // reverts while the vault is worth nothing at the side worse for a leaver.
        (uint256 up, uint256 down,) = CoreValuation.markSkew(_active);
        if (nav <= down) revert VaultInsolvent();
        nav += totalHeld + up;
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
        _deployIdle(core);
    }

    /*//////////////////////////////////////////////////////////////
                                 Stop
    //////////////////////////////////////////////////////////////*/

    /// @dev See OpenVault.triggerEmergency.
    function triggerEmergency(
        uint256 overdueId,
        uint32[] calldata markets,
        uint32[] calldata cancelAssets,
        uint64[] calldata cancelOids
    ) external nonReentrant whenActivated notEmergency {
        uint8 reason;
        if (msg.sender == leader) reason = EMERGENCY_LEADER;
        else if (_overdue(overdueId)) reason = EMERGENCY_OVERDUE;
        else if (_drawdownConfirmed()) reason = EMERGENCY_DRAWDOWN;
        else return;
        _enterEmergency(reason);
        // Resting orders first, so none reopens what the closes below take down.
        for (uint256 i = 0; i < cancelOids.length; i++) {
            CoreWriterLib.cancelOrderByOrderId(cancelAssets[i], cancelOids[i]);
        }
        _closeStep(markets);
    }

    /// @dev Whether the drawdown has been seen continuously for PRICE_CONFIRM_DELAY: anyone's sightings (this call)
    ///      must follow each other within PRICE_CONFIRM_DELAY / 4, otherwise nobody saw the price stay down and the
    ///      confirmation starts again. Calls that see the price back above the limit `coreCreditBlocks` apart forget
    ///      the drawdown, so a lift for a moment cannot; with none seen, it reverts.
    function _drawdownConfirmed() internal returns (bool) {
        // A landed deposit is settled first, so a loss cannot make the price count it again (see `prune`).
        _settleInFlight();
        uint256 price = _livePrice();
        if (!_belowDrawdown(price)) {
            if (drawdownSeenAt == 0) revert EmergencyConditionNotMet();
            uint64 first = drawdownClearBlock;
            if (first == 0) {
                drawdownClearBlock = uint64(block.number);
            } else if (block.number >= first + _creditBlocks()) {
                (drawdownSeenAt, drawdownClearBlock) = (0, 0);
            }
            return false;
        }
        drawdownClearBlock = 0;
        emit DrawdownSeen(price);
        if (drawdownSeenAt == 0 || block.timestamp > drawdownLastSeenAt + PRICE_CONFIRM_DELAY / 4) {
            drawdownSeenAt = uint64(block.timestamp);
        }
        drawdownLastSeenAt = uint64(block.timestamp);
        return block.timestamp >= drawdownSeenAt + PRICE_CONFIRM_DELAY;
    }

    /// @dev Withdrawal `id` waited WITHDRAWAL_GRACE, and neither HyperEVM nor free USDC on HyperCore can pay it and
    ///      every one before it, and it tried to close (or there are no perp positions to close): a request that
    ///      lists no markets cannot stop the vault. (Paying is open to anyone, so an unclaimed payout is not overdue.)
    function _overdue(uint256 id) internal view returns (bool) {
        if (id >= nextWithdrawalId) return false;
        Withdrawal storage request = withdrawals[id];
        if (request.owner == address(0) || request.paid) return false;
        if (block.timestamp < request.requestedAt + WITHDRAWAL_GRACE) return false;
        if (!request.tried && CoreValuation.perpNotional(_perpDexes) > 0) return false;
        return request.cumAssets - cumPaid > _freeCash();
    }

    /// @dev See OpenVault.emergencyClose.
    function emergencyClose(uint32[] calldata markets) external nonReentrant {
        if (!emergency) revert NotEmergency();
        if (!_closeStep(markets)) revert NotReady(lastEmergencyCloseAt + EMERGENCY_STEP_DELAY);
    }

    /// @dev Closes all that is left of every perp market and spot token (a strict vault's own active ones, at most
    ///      CLOSES_PER_CALL per call; an Agent-mode vault's listed perps, sorted so none repeats, since positions read
    ///      the same all block, and its tracked tokens), each at most once per EMERGENCY_STEP_DELAY, and of the
    ///      HyperCore vault balances, with reduce-only IOCs within the emergency band, which starts narrow and widens
    ///      with time so nobody gains by stopping a vault to buy its positions cheap. Returns whether it sent anything.
    function _closeStep(uint32[] calldata markets) internal returns (bool stepped) {
        uint256 band = _emergencyBand();
        // A day after the stop a close is priced off the mark alone: one the oracle kept from filling (a mark far
        // from it) would otherwise never fill.
        bool atMark = block.timestamp >= emergencyAt + 1 days;
        bool rest = lastEmergencyCloseAt == 0 || block.timestamp >= lastEmergencyCloseAt + EMERGENCY_STEP_DELAY;
        uint256 closed;
        if (mode == TradingMode.Strict) {
            // A listed perp the caller names that holds a position outside the active set (an order that landed after
            // its market was pruned) joins it, so this step and the next ones close it.
            for (uint256 i = 0; i < markets.length; i++) {
                if (_hidden(markets[i])) _activatePerp(markets[i]);
            }
            (closed, stepped) = CoreOrders.closeDue(
                _active,
                _trackedSpots,
                emergencyClosedAt,
                EMERGENCY_STEP_DELAY,
                CloseArgs(BPS, BPS, band, true, atMark, CLOSES_PER_CALL)
            );
            if (rest) CoreOrders.exitVaults(_coreVaults, BPS, BPS);
        } else {
            for (uint256 i = 0; i < markets.length; i++) {
                uint32 asset = markets[i];
                if (i > 0 && asset <= markets[i - 1]) revert MarketsNotSorted();
                if (_isSpotAsset(asset)) continue;
                uint64 last = emergencyClosedAt[asset];
                if (last != 0 && block.timestamp < last + EMERGENCY_STEP_DELAY) continue;
                emergencyClosedAt[asset] = uint64(block.timestamp);
                closed += CoreOrders.closePerp(asset, BPS, BPS, band, true, atMark);
                stepped = true;
            }
            if (rest) closed += CoreOrders.closeRest(_trackedSpots, _coreVaults, BPS, BPS, band);
        }
        if (rest) {
            lastEmergencyCloseAt = uint64(block.timestamp);
            stepped = true;
        }
        closeSends++;
        lastCloseBlock = uint64(block.number);
        emit EmergencyCloseStep(msg.sender, closed, band);
    }

    /// @dev See OpenVault.reactivate.
    function reactivate(uint32 asset) external nonReentrant {
        if (mode != TradingMode.Strict) revert WrongMode();
        if (!isMarket[asset]) revert MarketNotAllowed(asset);
        // A closing-cost measurement compares every active position and balance: one added meanwhile would spoil it,
        // so it waits a few blocks for the measurement to settle (after a stop it never waits). So does a deposit
        // HyperCore does not show yet: its landing is judged by the value the NAV reads (`_inFlight`).
        if ((_measuring != 0 && !emergency) || _settleInFlight()) revert NotReady(block.number + 1);
        // Past MAX_ACTIVE and after a stop too: a position the walks do not read must never stay so.
        if (_isSpotAsset(asset)) {
            // A listed token holding at least the exchange minimum off the tracked list (a buy that filled after
            // the token was pruned, or tokens someone sent): the NAV, the closes and the stop read it again. Anyone
            // can send tokens, so past MAX_ACTIVE only a balance worth REACTIVATE_PAST_MAX_BPS of the NAV comes
            // back: lifting every walk past its gas budget then costs gifts of a large part of the NAV (to the
            // holders), and a smaller balance waits for room (a `prune`) or is sold after a stop.
            AssetState storage state = _assetState[asset];
            TrackedSpot memory spot = _listedSpot[asset];
            uint256 value = CoreValuation.spotValue(spot);
            if (state.active || value < DUST_USD) revert NothingToClose();
            if (_active.length + _trackedSpots.length >= MAX_ACTIVE) {
                int256 nav = _netAssets();
                if (nav > 0 && value * BPS < uint256(nav) * REACTIVATE_PAST_MAX_BPS) revert TooManyOpen(MAX_ACTIVE);
            }
            state.active = true;
            _trackSpot(spot);
            emit MarketActivated(asset);
            return;
        }
        if (!_hidden(asset)) revert NothingToClose();
        _activatePerp(asset);
    }

    /// @dev Strict mode: whether `asset` is a listed perp, outside the active set, holding a position.
    function _hidden(uint32 asset) internal view returns (bool) {
        if (!isMarket[asset] || _assetState[asset].active || _isSpotAsset(asset)) return false;
        return PrecompileLib.position(address(this), CoreValuation.perpIndex(asset)).szi != 0;
    }

    /// @dev See OpenVault.prune. (Here rather than in OpenVaultOps only for the 24 KB contract size limit.)
    function prune(uint32 asset) external nonReentrant {
        if (mode != TradingMode.Strict) revert WrongMode();
        // A deposit HyperCore shows by now is settled first: dust leaving the NAV must not make it read as unseen
        // again (`_inFlight` needs the value up by all of it).
        _settleInFlight();
        AssetState storage state = _assetState[asset];
        bool pruned;
        // Never shorter than PRUNE_FLOOR_BLOCKS, whatever the platform parameter.
        uint256 window = Math.max(_creditBlocks(), PRUNE_FLOOR_BLOCKS);
        if (state.active) {
            // A counted resting order, or an order or cancel still on its way, could fill after the walks stop
            // reading the market (if one lands later still, `reactivate` brings the market back).
            // Nor while a closing round is partly sent: its next call goes on by list position (anyone can send it).
            if (state.resting != 0 || block.number <= state.orderBlock + window || _walk.id != 0) revert CannotPrune();
            if (_isSpotAsset(asset)) {
                // A token pruned with dust left would change the balances a closing-cost measurement compares (a
                // flat perp adds nothing to them), so tokens wait for it to settle.
                if (_measuring != 0) revert CannotPrune();
                // USDC on hold is what the vault's resting spot buys lock (perp margin not included; the owner's
                // fact, see SECURITY_REVIEW H-2): while any rests, a cancel may have failed (W6, W8) and its fill
                // would land on a token the NAV no longer reads, so no token leaves. The token's own hold (a resting
                // sell) is refused in `untrackSpot`. Dust (below HyperCore's 10 USD minimum) may stay: anyone can
                // send a token to the vault's account.
                if (PrecompileLib.spotBalance(address(this), USDC_TOKEN).hold != 0) revert CannotPrune();
                CoreValuation.untrackSpot(_trackedSpots, _isTrackedSpot, _listedSpot[asset].token, DUST_USD);
            } else {
                CoreValuation.removePerp(_active, asset);
                if (asset >= HIP3_ASSET_OFFSET) _activeOnDex[_dexOf(asset)]--;
            }
            state.active = false;
            pruned = true;
            emit MarketPruned(asset);
        }
        if (asset >= HIP3_ASSET_OFFSET) {
            // The dex of a HIP-3 market goes too once no perp of it is active and no USDC move is on its way; dust may
            // stay (anyone can send USDC there) and `recover` can bring it back once the dex is off the list. Not
            // while a closing cost is measured: the measured USD is read over the dexes on the list.
            uint32 dex = _dexOf(asset);
            if (_activeOnDex[dex] == 0 && block.number > _dexMovedBlock[dex] + window && _measuring == 0) {
                if (CoreValuation.removeDex(_perpDexes, _isPerpDex, dex, DUST_USD)) pruned = true;
            }
        }
        if (!pruned) revert CannotPrune();
    }

    /// @dev See OpenVault.approveBuilder. (Here rather than in OpenVaultOps only for the 24 KB contract size limit.)
    function approveBuilder() external nonReentrant whenActivated {
        (address b, uint64 rate) = (IPlatformBuilder(factory).builder(), IPlatformBuilder(factory).builderMaxFeeRate());
        if (b == address(0)) return;
        // Outsiders only pass on a change that does not raise the rate the vault approves; a raise needs the leader,
        // who may also resend the same approval (a failed action is silent, W6). The factory caps the rate in code.
        if (msg.sender != leader && ((b == builder && rate == builderMaxFeeRate) || rate > builderMaxFeeRate)) return;
        (builder, builderMaxFeeRate) = (b, rate);
        CoreWriterLib.approveBuilderFee(rate, b);
        emit BuilderApproved(b, rate);
    }

    /// @dev See OpenVault.revokeAgent.
    function revokeAgent() external {
        if (!emergency) revert NotEmergency();
        if (mode != TradingMode.Agent) revert WrongMode();
        _revokeAgent();
    }

    /// @dev See OpenVault.recover.
    function recover(uint8 kind, bytes calldata args) external nonReentrant whenActivated {
        // Money moved in from places the NAV does not read would add to what an unseen deposit or a closing-cost
        // measurement is judged by: it waits for both.
        _whenListsFixed();
        bool keyOnly = CoreRecovery.recover(kind, args, _coreVaults, _perpDexes);
        // Only the API key can put money there: in Agent mode that ends its access, so it cannot park the money
        // again each time a lock runs out.
        if (keyOnly && mode == TradingMode.Agent && !emergency) _enterEmergency(EMERGENCY_KEY_MISUSE);
    }
}
