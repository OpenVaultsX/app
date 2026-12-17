// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {CoreWriterLib} from "@hyper-evm-lib/src/CoreWriterLib.sol";

import {CoreOrders} from "./libraries/CoreOrders.sol";
import {CoreRecovery} from "./libraries/CoreRecovery.sol";
import {CoreValuation} from "./libraries/CoreValuation.sol";
import {TradingMode, Withdrawal} from "./types/VaultTypes.sol";

import {OpenVaultBase} from "./OpenVaultBase.sol";

/// @title OpenVaultStop
/// @notice The vault's emergency stop, the closes after it, the distribution to holders and recovery. OpenVault
///         forwards these calls here by DELEGATECALL, so they run on the vault's own storage and HyperCore account.
/// @dev Deployed once and shared by every vault. Kept apart from OpenVault for the 24 KB contract size limit.
contract OpenVaultStop is OpenVaultBase {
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
    ///      confirmation starts again. Calls that see the price back above the limit CORE_CREDIT_BLOCKS apart forget
    ///      the drawdown, so a lift for a moment cannot; with none seen, it reverts.
    function _drawdownConfirmed() internal returns (bool) {
        uint256 price = _livePrice();
        if (!_belowDrawdown(price)) {
            if (drawdownSeenAt == 0) revert EmergencyConditionNotMet();
            uint64 first = drawdownClearBlock;
            if (first == 0) {
                drawdownClearBlock = uint64(block.number);
            } else if (block.number >= first + CORE_CREDIT_BLOCKS) {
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

    /// @dev Closes all that is left of every perp market (a strict vault's own; an Agent-mode vault's listed ones,
    ///      sorted so none repeats, since positions read the same all block) and of the tracked spot and HyperCore
    ///      vault balances, each at most once per EMERGENCY_STEP_DELAY, with reduce-only IOCs within the emergency
    ///      band, which starts narrow and widens with time so nobody gains by stopping a vault to buy its positions
    ///      cheap. Returns whether it sent anything.
    function _closeStep(uint32[] calldata listed) internal returns (bool stepped) {
        bool strict = mode == TradingMode.Strict;
        uint32[] memory markets = listed;
        if (strict) markets = _markets;
        uint256 band = _emergencyBand();
        uint256 closed;
        for (uint256 i = 0; i < markets.length; i++) {
            uint32 asset = markets[i];
            if (!strict && i > 0 && asset <= markets[i - 1]) revert MarketsNotSorted();
            if (asset >= SPOT_ASSET_OFFSET && asset < HIP3_ASSET_OFFSET) continue;
            uint64 last = emergencyClosedAt[asset];
            if (last != 0 && block.timestamp < last + EMERGENCY_STEP_DELAY) continue;
            emergencyClosedAt[asset] = uint64(block.timestamp);
            // A day after the stop a close is priced off the mark alone: one the oracle kept from filling (a mark far
            // from it) would otherwise never fill.
            closed += CoreOrders.closePerp(asset, BPS, BPS, band, true, block.timestamp >= emergencyAt + 1 days);
            stepped = true;
        }
        if (lastEmergencyCloseAt == 0 || block.timestamp >= lastEmergencyCloseAt + EMERGENCY_STEP_DELAY) {
            lastEmergencyCloseAt = uint64(block.timestamp);
            closed += CoreOrders.closeRest(_trackedSpots, _coreVaults, BPS, BPS, band);
            stepped = true;
        }
        closeSends++;
        lastCloseBlock = uint64(block.number);
        emit EmergencyCloseStep(msg.sender, closed, band);
    }

    /// @dev See OpenVault.revokeAgent.
    function revokeAgent() external {
        if (!emergency) revert NotEmergency();
        if (mode != TradingMode.Agent) revert WrongMode();
        _revokeAgent();
    }

    /// @dev See OpenVault.recover.
    function recover(uint8 kind, bytes calldata args) external nonReentrant whenActivated {
        bool keyOnly = CoreRecovery.recover(kind, args, _coreVaults, _perpDexes);
        // Only the API key can put money there: in Agent mode that ends its access, so it cannot park the money
        // again each time a lock runs out.
        if (keyOnly && mode == TradingMode.Agent && !emergency) _enterEmergency(EMERGENCY_KEY_MISUSE);
    }

    /*//////////////////////////////////////////////////////////////
                          Distribution after a stop
    //////////////////////////////////////////////////////////////*/

    /// @dev See OpenVault.distribute.
    function distribute(uint256 maxHolders) external nonReentrant returns (uint256 paid) {
        if (!emergency) revert NotEmergency();
        // Withdrawals requested before the stop keep their fixed amounts and are paid first.
        _payInOrder(type(uint256).max, MAX_PER_CALL);
        uint256 i = distributeCursor;
        if ((paidPerShare == 0 || i >= _holders.length) && !_newRound()) return 0;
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

    /// @dev Starts a distribution round when the last one has gone through every holder: the USDC on HyperEVM that
    ///      nobody is owed, shared over all shares. The first waits until nothing above dust is left to close; each
    ///      asks HyperCore for its free USDC, so what is freed or arrives later is paid in a later round. Returns
    ///      whether a round started.
    function _newRound() internal returns (bool) {
        bool first = paidPerShare == 0;
        if (first && !CoreValuation.onlyDust(_perpDexes, _trackedSpots, _coreVaults, DUST_USD)) revert PositionsOpen();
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
