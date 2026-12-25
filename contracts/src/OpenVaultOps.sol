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
import {
    AssetState,
    CloidPlaced,
    PlatformParams,
    TrackedSpot,
    TradingMode,
    VaultParams,
    VaultState,
    Withdrawal
} from "./types/VaultTypes.sol";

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

    /// @dev The activation code lives here, so this module runs it directly.
    function _whenActivated() internal override {
        if (activated) return;
        if (!PrecompileLib.coreUserExists(address(this))) revert NotActivated();
        _activate();
    }

    /// @dev See OpenVault.deployToCore.
    function deployToCore() external nonReentrant onlyLeader notEmergency whenActivated {
        if (_deployIdle(_coreValue()) == 0) revert ZeroAmount();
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
        } else {
            // The leader's move: closing costs measured across it are not charged to anyone else (_settleCost).
            lastOrderBlock = uint64(block.number);
        }
        if (usd == 0) revert ZeroAmount();
        // No USDC leaves while a deposit is on its way in: HyperCore's value would fall under it and count it twice.
        if (_settleInFlight()) revert NotReady(pendingToCoreUntil);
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
        if (
            newTrader != address(0)
                && (expiry <= block.timestamp || expiry > block.timestamp + _tunables().maxTraderTtl)
        ) {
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
        // Perps (main dex and HIP-3) are banded by their own prices; a spot pair by its coin's perp oracle.
        bool perp = asset < SPOT_ASSET_OFFSET || asset >= HIP3_ASSET_OFFSET;
        uint256 notional = _checkOrder(asset, perp, limitPx, sz, reduceOnly, tif);
        // A client id is used once: a cancel by it can never reach another order than the one it was given to.
        if (cloid != 0) {
            if (cloidPlaced[cloid].blockNumber != 0) revert CloidRequired();
            cloidPlaced[cloid] = CloidPlaced(uint64(block.number), uint64(block.timestamp));
        }
        // An order that may open a position or buy a token makes the market active, so every walk reads it.
        if (perp ? !reduceOnly : isBuy) _openOn(asset, perp, notional, tif, cloid);
        // Closing costs are measured only in windows without the leader's orders (see OpenVaultQueue._settleCost).
        lastOrderBlock = uint64(block.number);
        CoreWriterLib.placeLimitOrder(asset, isBuy, limitPx, sz, reduceOnly, tif, cloid);
        emit OrderPlaced(asset, isBuy, limitPx, sz, reduceOnly, cloid);
    }

    /// @dev Checks an order against the band and the size cap and, for a perp order that may open, the exposure cap.
    ///      Returns its notional (0 for a reduce-only perp order, which is not sized against the NAV).
    function _checkOrder(uint32 asset, bool perp, uint64 limitPx, uint64 sz, bool reduceOnly, uint8 tif)
        internal
        returns (uint256 notional)
    {
        bool sized = !(reduceOnly && perp);
        notional = sized ? uint256(sz) * limitPx / 1e10 : 0;
        int256 nav = sized ? _netAssets() : int256(0);
        CoreOrders.checkOrder(
            perp ? asset : _listedSpot[asset].oracle - 1, limitPx, notional, priceBandBps, nav, maxOrderNotionalBps
        );
        if (perp && sized) _addExposure(notional, uint256(nav), tif);
    }

    /// @dev Counts an opening perp order towards the vault's `maxExposureBps`: the positions as of the block's start,
    ///      the opening IOCs the positions have not grown by yet, and every resting opening order not yet released.
    ///      A vault created with no cap (NO_EXPOSURE_CAP_BPS or more) skips the check.
    function _addExposure(uint256 notional, uint256 nav, uint8 tif) internal {
        uint256 maxBps = maxExposureBps;
        if (maxBps >= NO_EXPOSURE_CAP_BPS) return;
        uint256 positions = CoreValuation.perpNotional(_perpDexes);
        if (block.number > recentOpenBlock + _creditBlocks()) recentOpen = 0;
        if (recentOpen == 0) recentOpenBase = positions;
        uint256 landed = positions > recentOpenBase ? positions - recentOpenBase : 0;
        uint256 exposure = positions + (recentOpen > landed ? recentOpen - landed : 0) + restingOpen + notional;
        uint256 cap = nav * maxBps / BPS;
        if (exposure > cap) revert OrderTooLarge(exposure, cap);
        if (tif == HLConstants.LIMIT_ORDER_TIF_IOC) {
            (recentOpen, recentOpenBlock) = (recentOpen + notional, uint64(block.number));
        }
    }

    /// @dev An order on `asset` that may open a position (perp) or buy its token (spot): activates the market, and
    ///      counts a resting one by its client id, which it needs (a fresh one), until `cancelOrder` releases it; a
    ///      perp one also towards the exposure cap. The market cannot be pruned while one is counted, nor within the
    ///      prune window of this order, so a fill is never missed by the walks.
    function _openOn(uint32 asset, bool perp, uint256 notional, uint8 tif, uint128 cloid) internal {
        AssetState storage state = _assetState[asset];
        if (!state.active) {
            _requireRoom();
            if (perp) {
                _activatePerp(asset);
            } else {
                state.active = true;
                _trackSpot(_listedSpot[asset]);
                emit MarketActivated(asset);
            }
        }
        state.orderBlock = uint64(block.number);
        if (tif == HLConstants.LIMIT_ORDER_TIF_IOC) return;
        if (cloid == 0) revert CloidRequired();
        _restingAsset[cloid] = asset + 1;
        state.resting++;
        if (perp) {
            restingOpenOf[cloid] = notional;
            restingOpen += notional;
        }
    }

    /// @dev Strict mode: the active set (perps and spot tokens) has room for one more asset.
    function _requireRoom() internal view {
        if (_active.length + _trackedSpots.length >= MAX_ACTIVE) revert TooManyOpen(MAX_ACTIVE);
    }

    /// @dev See OpenVault.cancelOrder.
    function cancelOrder(uint32 asset, uint128 cloid) external whenActivated {
        _onlyTrader();
        if (mode != TradingMode.Strict) revert WrongMode();
        // A counted order is cancelled on the market it was placed on, and released (once cancelled or filled, the
        // fill is in the positions) only when it is old enough that the cancel cannot run before it (W8): an earlier
        // cancel is sent and the order stays counted until a later call. The cancel lands late, so the market waits
        // the prune window before a prune.
        uint32 counted = _restingAsset[cloid];
        if (counted != 0) {
            asset = counted - 1;
            CloidPlaced memory placed = cloidPlaced[cloid];
            if (
                block.number >= placed.blockNumber + PRUNE_FLOOR_BLOCKS
                    && block.timestamp >= placed.timestamp + CANCEL_RELEASE_SECONDS
            ) {
                delete _restingAsset[cloid];
                AssetState storage state = _assetState[asset];
                state.resting--;
                state.orderBlock = uint64(block.number);
                restingOpen -= restingOpenOf[cloid];
                delete restingOpenOf[cloid];
            }
        }
        CoreWriterLib.cancelOrderByCloid(asset, cloid);
        emit OrderCancelled(asset, cloid);
    }

    /// @dev See OpenVault.moveDexUsdc.
    function moveDexUsdc(uint32 dex, uint64 usd, bool toDex) external notEmergency whenActivated {
        _onlyTrader();
        if (mode != TradingMode.Strict) revert WrongMode();
        // Only a HIP-3 dex one of the vault's markets is on (listed at creation, so the platform allowed it).
        if (dex == 0 || !_listedDex[dex]) revert MarketNotAllowed(dex);
        if (usd == 0) revert ZeroAmount();
        // USDC on the dex counts in the NAV from the move on; the dex is not pruned while a move may still land.
        if (toDex) _trackPerpDex(dex);
        _dexMovedBlock[dex] = uint64(block.number);
        lastOrderBlock = uint64(block.number);
        (uint32 from, uint32 to) = toDex ? (uint32(0), dex) : (dex, uint32(0));
        CoreWriterLib.sendAsset(address(this), address(0), from, to, USDC_TOKEN, usd * 100);
        emit DexUsdcMoved(dex, usd, toDex);
    }

    /// @dev See OpenVault.moveUsdc.
    function moveUsdc(uint64 usd, bool toPerp) external notEmergency whenActivated {
        _onlyTrader();
        // Leader activity: a closing cost is not measured across it (the move itself leaves the account's USD alone).
        lastOrderBlock = uint64(block.number);
        CoreWriterLib.transferUsdClass(usd, toPerp);
    }

    /// @dev See OpenVault.addPerpDex.
    function addPerpDex(uint32 dex) external onlyLeader notEmergency {
        // A strict vault uses only the HIP-3 dexes of the markets it listed at creation.
        if (mode == TradingMode.Strict && dex != 0 && !_listedDex[dex]) revert MarketNotAllowed(dex);
        _trackPerpDex(dex);
    }

    /// @dev See OpenVault.removePerpDex.
    function removePerpDex(uint32 dex) external onlyLeader notEmergency {
        if (mode != TradingMode.Agent) revert WrongMode();
        if (!CoreValuation.removeDex(_perpDexes, _isPerpDex, dex, 0)) revert CannotPrune();
    }

    /// @dev See OpenVault.untrackSpot.
    function untrackSpot(uint64 token) external onlyLeader notEmergency {
        if (mode != TradingMode.Agent) revert WrongMode();
        CoreValuation.untrackSpot(_trackedSpots, _isTrackedSpot, token, 0);
    }

    /// @dev See OpenVault.untrackCoreVault.
    function untrackCoreVault(address vault) external onlyLeader notEmergency {
        CoreValuation.removeVault(_coreVaults, _isCoreVault, vault);
    }

    /// @dev See OpenVault.trackSpot.
    function trackSpot(uint64 token, uint64 spotIndex) external onlyLeader notEmergency {
        if (CoreValuation.spotToken(spotIndex) != token) revert SpotMismatch(token, spotIndex);
        // Only pairs mapped to a perp oracle: a token the leader can price on a thin book of their own would let them
        // raise the NAV at will. A strict vault takes only the spot markets it listed at creation, at the oracle it
        // stored then; an Agent-mode vault only pairs the factory set before the vault was created, so a mapping
        // the platform changes later never reaches an existing vault.
        uint32 asset = SPOT_ASSET_OFFSET + uint32(spotIndex);
        uint32 oracle;
        if (mode == TradingMode.Strict) {
            // A strict vault counts a listed token from its first buy by itself; the leader may count it earlier.
            if (_listedSpot[asset].oracle == 0) revert MarketNotAllowed(asset);
            AssetState storage state = _assetState[asset];
            if (state.active) return;
            _requireRoom();
            state.active = true;
            _trackSpot(_listedSpot[asset]);
            emit MarketActivated(asset);
            return;
        } else if (ISpotAllowlist(factory).spotMarketSetAt(spotIndex) < createdBlock) {
            oracle = ISpotAllowlist(factory).spotOracle(spotIndex);
        }
        if (oracle == 0) revert MarketNotAllowed(asset);
        _trackSpot(CoreValuation.spotOf(spotIndex, oracle));
    }

    /// @dev See OpenVault.trackCoreVault.
    function trackCoreVault(address vault) external onlyLeader notEmergency {
        if (_isCoreVault[vault]) return;
        if (_coreVaults.length >= MAX_CORE_VAULTS) revert TooMany();
        PrecompileLib.userVaultEquity(address(this), vault);
        _isCoreVault[vault] = true;
        _coreVaults.push(vault);
        emit CoreVaultTracked(vault);
    }
}
