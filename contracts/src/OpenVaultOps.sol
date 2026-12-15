// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {CoreWriterLib} from "@hyper-evm-lib/src/CoreWriterLib.sol";
import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {IOpenVault, IOpenVaultCore, ISpotAllowlist} from "./interfaces/IOpenVault.sol";
import {CoreOrders} from "./libraries/CoreOrders.sol";
import {CoreRecovery} from "./libraries/CoreRecovery.sol";
import {CoreValuation} from "./libraries/CoreValuation.sol";
import {PlatformParams, TrackedSpot, TradingMode, VaultParams, VaultState, Withdrawal} from "./types/VaultTypes.sol";

import {OpenVaultBase} from "./OpenVaultBase.sol";

/// @title OpenVaultOps
/// @notice The vault's leader, trading, recovery and emergency functions. OpenVault forwards these calls here by
///         DELEGATECALL, so they run on the vault's own storage and HyperCore account; called directly, this contract
///         has no leader and is never activated, so every function reverts or does nothing.
/// @dev Deployed once and shared by every vault. Kept apart from OpenVault for the 24 KB contract size limit.
contract OpenVaultOps is OpenVaultBase {
    using SafeERC20 for IERC20;

    /// @dev See OpenVault.activate.
    function activate() external {
        if (activated) revert AlreadyActivated();
        if (!PrecompileLib.coreUserExists(address(this))) revert CoreAccountMissing();
        _activate();
    }

    /// @dev See OpenVault.deployToCore.
    function deployToCore() external nonReentrant onlyLeader notEmergency whenActivated {
        if (_deployIdle() == 0) revert ZeroAmount();
    }

    /// @dev See OpenVault.withdrawFromCore.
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
        _bridgeUsdcToEvm(usd, usd);
    }

    /// @dev See OpenVault.fundCoreGas.
    function fundCoreGas() external payable {
        if (msg.value == 0) revert ZeroAmount();
        _bridgeHypeForGas(msg.value);
    }

    /// @dev See OpenVault.setAgent.
    function setAgent(address newAgent) external onlyLeader notEmergency whenActivated {
        if (mode != TradingMode.Agent) revert WrongMode();
        if (newAgent == address(0)) revert ZeroAddress();
        _registerAgent(newAgent);
    }

    /// @dev See OpenVault.setTrader.
    function setTrader(address newTrader, uint64 expiry) external payable nonReentrant onlyLeader notEmergency {
        if (mode != TradingMode.Strict) revert WrongMode();
        if (newTrader != address(0) && (expiry <= block.timestamp || expiry > block.timestamp + MAX_TRADER_TTL)) {
            revert InvalidTraderExpiry(expiry);
        }
        (trader, traderExpiry) = (newTrader, newTrader == address(0) ? 0 : expiry);
        emit TraderSet(newTrader, traderExpiry);
        if (msg.value > 0) {
            if (newTrader == address(0)) revert ZeroAddress();
            // HYPE for the key's gas, so enabling trading is one transaction.
            (bool ok,) = newTrader.call{value: msg.value}("");
            if (!ok) revert TransferFailed();
        }
    }

    /// @dev See OpenVault.placeOrder.
    /// @param limitPx Limit price as 1e8 * human price. @param sz Size as 1e8 * human size.
    function placeOrder(uint32 asset, bool isBuy, uint64 limitPx, uint64 sz, bool reduceOnly, uint8 tif, uint128 cloid)
        external
        notEmergency
        whenActivated
    {
        _onlyTrader();
        if (mode != TradingMode.Strict) revert WrongMode();
        if (!isMarket[asset]) revert MarketNotAllowed(asset);
        _checkOrder(asset, limitPx, sz, reduceOnly);
        // Closing costs are measured only in windows without the leader's orders (see OpenVaultQueue._settleCost).
        lastOrderBlock = uint64(block.number);
        CoreWriterLib.placeLimitOrder(asset, isBuy, limitPx, sz, reduceOnly, tif, cloid);
        emit OrderPlaced(asset, isBuy, limitPx, sz, reduceOnly, cloid);
    }

    /// @dev Checks an order against the band and the size cap, then takes the platform's trade fee on it.
    function _checkOrder(uint32 asset, uint64 limitPx, uint64 sz, bool reduceOnly) internal {
        // Perps (main dex and HIP-3) are banded by their own prices; a spot pair by its coin's perp oracle.
        bool perp = asset < SPOT_ASSET_OFFSET || asset >= HIP3_ASSET_OFFSET;
        uint256 notional = uint256(sz) * limitPx / 1e10;
        uint256 tradeFee = notional * platformTradeFeeBps / BPS;
        // A reduce-only perp order is not sized against the NAV; the trade fee still needs it.
        bool sized = !(reduceOnly && perp);
        int256 nav = sized || tradeFee > 0 ? _netAssets() : int256(0);
        CoreOrders.checkOrder(
            perp ? asset : _spotOracle[asset] - 1,
            limitPx,
            sized ? notional : 0,
            priceBandBps,
            sized ? nav : int256(0),
            maxOrderNotionalBps
        );
        if (tradeFee > 0) _takeTradeFee(notional, tradeFee, nav);
    }

    /// @dev Mints the FeeRouter shares worth `fee` once minted (fee × supply / (nav − fee)): the vault pays it as it
    ///      would pay a builder fee, which CoreWriter orders cannot carry. Charged on the order sent, filled or not.
    function _takeTradeFee(uint256 notional, uint256 fee, int256 nav) internal {
        if (nav <= int256(fee)) revert VaultInsolvent();
        uint256 shares = Math.mulDiv(fee, totalSupply(), uint256(nav) - fee);
        _mint(feeRouter, shares);
        _addHolder(feeRouter);
        emit TradeFeeTaken(notional, fee, shares);
    }

    /// @dev See OpenVault.cancelOrder.
    function cancelOrder(uint32 asset, uint128 cloid) external whenActivated {
        _onlyTrader();
        if (mode != TradingMode.Strict) revert WrongMode();
        CoreWriterLib.cancelOrderByCloid(asset, cloid);
        emit OrderCancelled(asset, cloid);
    }

    /// @dev See OpenVault.moveDexUsdc.
    function moveDexUsdc(uint32 dex, uint64 usd, bool toDex) external notEmergency whenActivated {
        _onlyTrader();
        if (mode != TradingMode.Strict) revert WrongMode();
        // Only a HIP-3 dex one of the vault's markets is on (listed at creation, so the platform allowed it).
        if (dex == 0 || !_isPerpDex[dex]) revert MarketNotAllowed(dex);
        if (usd == 0) revert ZeroAmount();
        if (toDex) {
            int256 nav = _netAssets();
            uint256 max = nav > 0 ? uint256(nav) * HIP3_MAX_SHARE_BPS / BPS : 0;
            int64 onDex = PrecompileLib.accountMarginSummary(dex, address(this)).accountValue;
            uint256 after_ = (onDex > 0 ? uint256(uint64(onDex)) : 0) + usd;
            if (after_ > max) revert Hip3ShareTooHigh(after_, max);
            CoreWriterLib.sendAsset(address(this), address(0), 0, dex, USDC_TOKEN, usd * 100);
        } else {
            CoreWriterLib.sendAsset(address(this), address(0), dex, 0, USDC_TOKEN, usd * 100);
        }
        emit DexUsdcMoved(dex, usd, toDex);
    }

    /// @dev See OpenVault.moveUsdc.
    function moveUsdc(uint64 usd, bool toPerp) external notEmergency whenActivated {
        _onlyTrader();
        if (!toPerp) perpOut += usd;
        CoreWriterLib.transferUsdClass(usd, toPerp);
    }

    /// @dev See OpenVault.addPerpDex.
    function addPerpDex(uint32 dex) external onlyLeader {
        // A strict vault uses only the HIP-3 dexes of the markets it listed at creation (already counted).
        if (mode == TradingMode.Strict && !_isPerpDex[dex]) revert MarketNotAllowed(dex);
        _trackPerpDex(dex);
    }

    /// @dev See OpenVault.trackSpot.
    function trackSpot(uint64 token, uint64 spotIndex) external onlyLeader {
        if (CoreValuation.spotToken(spotIndex) != token) revert SpotMismatch(token, spotIndex);
        // Only pairs mapped to a perp oracle: a token the leader can price on a thin book of their own would let them
        // raise the NAV at will. A strict vault takes only the spot markets it listed at creation, at the oracle it
        // stored then; an Agent-mode vault only pairs the factory set before the vault was created, so a mapping
        // the platform changes later never reaches an existing vault.
        uint32 asset = SPOT_ASSET_OFFSET + uint32(spotIndex);
        uint32 oracle;
        if (mode == TradingMode.Strict) {
            oracle = _spotOracle[asset];
        } else if (ISpotAllowlist(factory).spotMarketSetAt(spotIndex) < createdBlock) {
            oracle = ISpotAllowlist(factory).spotOracle(spotIndex);
        }
        if (oracle == 0) revert MarketNotAllowed(asset);
        _trackSpot(token, spotIndex, oracle);
    }

    /// @dev See OpenVault.trackCoreVault.
    function trackCoreVault(address vault) external onlyLeader {
        if (_isCoreVault[vault]) return;
        if (_coreVaults.length >= MAX_CORE_VAULTS) revert TooMany();
        PrecompileLib.userVaultEquity(address(this), vault);
        _isCoreVault[vault] = true;
        _coreVaults.push(vault);
        emit CoreVaultTracked(vault);
    }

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
    ///      confirmation starts again. A call that sees the price back above the limit forgets the drawdown (as does
    ///      any `_sync`); with none seen, it reverts.
    function _drawdownConfirmed() internal returns (bool) {
        uint256 price = _livePrice();
        if (!_belowDrawdown(price)) {
            if (drawdownSeenAt == 0) revert EmergencyConditionNotMet();
            drawdownSeenAt = 0;
            return false;
        }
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
            closed += CoreOrders.closePerp(asset, BPS, BPS, band, true);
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
}
