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
        // No USDC leaves while a deposit is on its way in: HyperCore's value would fall under it and count it twice.
        if (_settleInFlight()) revert NotReady(pendingToCoreBlock + CORE_CREDIT_BLOCKS);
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
        _checkOrder(asset, limitPx, sz, reduceOnly, tif, cloid);
        // Closing costs are measured only in windows without the leader's orders (see OpenVaultQueue._settleCost).
        lastOrderBlock = uint64(block.number);
        CoreWriterLib.placeLimitOrder(asset, isBuy, limitPx, sz, reduceOnly, tif, cloid);
        emit OrderPlaced(asset, isBuy, limitPx, sz, reduceOnly, cloid);
    }

    /// @dev Checks an order against the band and the size cap and, for a perp order that may open, the exposure cap.
    function _checkOrder(uint32 asset, uint64 limitPx, uint64 sz, bool reduceOnly, uint8 tif, uint128 cloid) internal {
        // Perps (main dex and HIP-3) are banded by their own prices; a spot pair by its coin's perp oracle.
        bool perp = asset < SPOT_ASSET_OFFSET || asset >= HIP3_ASSET_OFFSET;
        // A reduce-only perp order is not sized against the NAV.
        bool sized = !(reduceOnly && perp);
        uint256 notional = sized ? uint256(sz) * limitPx / 1e10 : 0;
        int256 nav = sized ? _netAssets() : int256(0);
        CoreOrders.checkOrder(
            perp ? asset : _spotOracle[asset] - 1, limitPx, notional, priceBandBps, nav, maxOrderNotionalBps
        );
        if (perp && sized) _addExposure(notional, uint256(nav), tif, cloid);
    }

    /// @dev Counts an opening perp order towards MAX_EXPOSURE_BPS: the positions as of the block's start, the opening
    ///      IOCs the positions have not grown by yet, and every resting opening order not yet released.
    function _addExposure(uint256 notional, uint256 nav, uint8 tif, uint128 cloid) internal {
        uint256 positions = CoreValuation.perpNotional(_perpDexes);
        if (block.number > recentOpenBlock + CORE_CREDIT_BLOCKS) recentOpen = 0;
        if (recentOpen == 0) recentOpenBase = positions;
        uint256 landed = positions > recentOpenBase ? positions - recentOpenBase : 0;
        uint256 exposure = positions + (recentOpen > landed ? recentOpen - landed : 0) + restingOpen + notional;
        uint256 cap = nav * MAX_EXPOSURE_BPS / BPS;
        if (exposure > cap) revert OrderTooLarge(exposure, cap);
        if (tif == HLConstants.LIMIT_ORDER_TIF_IOC) {
            (recentOpen, recentOpenBlock) = (recentOpen + notional, uint64(block.number));
        } else {
            // A resting order is released by its client id, so it needs one of its own.
            if (cloid == 0 || restingOpenOf[cloid] != 0) revert CloidRequired();
            restingOpenOf[cloid] = notional;
            restingOpen += notional;
        }
    }

    /// @dev See OpenVault.cancelOrder.
    function cancelOrder(uint32 asset, uint128 cloid) external whenActivated {
        _onlyTrader();
        if (mode != TradingMode.Strict) revert WrongMode();
        // Releases the order from the exposure count: once cancelled or filled (the fill is in the positions).
        restingOpen -= restingOpenOf[cloid];
        delete restingOpenOf[cloid];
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
            // The dex balance below is as of the block's start, and a move takes a few seconds to show: one move
            // per CORE_CREDIT_BLOCKS, so several cannot each pass the cap.
            if (block.number <= lastDexMoveBlock + CORE_CREDIT_BLOCKS) revert NotReady(lastDexMoveBlock);
            lastDexMoveBlock = uint64(block.number);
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
        if (!toPerp) _addPerpOut(usd);
        CoreWriterLib.transferUsdClass(usd, toPerp);
    }

    /// @dev See OpenVault.addPerpDex.
    function addPerpDex(uint32 dex) external onlyLeader notEmergency {
        // A strict vault uses only the HIP-3 dexes of the markets it listed at creation (already counted).
        if (mode == TradingMode.Strict && !_isPerpDex[dex]) revert MarketNotAllowed(dex);
        _trackPerpDex(dex);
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
            oracle = _spotOracle[asset];
        } else if (ISpotAllowlist(factory).spotMarketSetAt(spotIndex) < createdBlock) {
            oracle = ISpotAllowlist(factory).spotOracle(spotIndex);
        }
        if (oracle == 0) revert MarketNotAllowed(asset);
        _trackSpot(token, spotIndex, oracle);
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
