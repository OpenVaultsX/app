// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {CoreWriterLib} from "@hyper-evm-lib/src/CoreWriterLib.sol";
import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {CoreOrders} from "./libraries/CoreOrders.sol";
import {CoreValuation} from "./libraries/CoreValuation.sol";
import {BPS, NO_EXPOSURE_CAP_BPS} from "./types/Constants.sol";
import {AssetState, CloidPlaced, TradingMode} from "./types/VaultTypes.sol";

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
        emit CoreFundsRequested(msg.sender, usd);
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
        bool perp = !_isSpotAsset(asset);
        (uint256 notional, uint256 maxNotional, uint256 nav) = _checkOrder(asset, perp, limitPx, sz, reduceOnly, tif);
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
        // The platform's trading fee on a market order, paid by the leader alone and in their own shares: their share
        // (their shares / supply) of the rate on at most the order cap of the notional, as shares at the withdrawal
        // price, moved to the FeeRouter and the leader referrer in this call. Nothing leaves the vault and the supply
        // is the same, so everyone else's price stays (the vault's own closes pay none). An order that only closes
        // never fails for it; one that may open fails when the leader's shares above the vault's minimum leader
        // share cannot cover it.
        _chargeTradeFee(asset, limitPx, sz, tif, perp ? reduceOnly : !isBuy, maxNotional, nav);
    }

    /// @dev `placeOrder`'s trading fee (see there and OpenVault.placeOrder). `nav` is the NAV the order was sized on
    ///      (6 decimals; 0 when the vault is worth nothing), `maxNotional` its cap: the fee is charged on at most the
    ///      cap, so a reduce-only perp order, which is not sized, pays no more than a sized one (audit H-1). Priced in
    ///      shares as a withdrawal is (`CoreValuation.quoteSkew`: held perps at the side worse for the leaver, the
    ///      tracked token value no sale can take left out), rounded up against the leader: the leader could otherwise
    ///      pay a fee with fewer shares than any leaver would have to give for the same money (review 5). While the
    ///      vault is worth nothing at that side (deposits and withdrawals revert the same) an opening order reverts
    ///      `VaultInsolvent`; a closing one (`closing`: a reduce-only perp order, a spot sell) pays nothing, as when
    ///      the leader's free shares cannot cover the fee: closing is never blocked. Nothing on a resting order (Gtc,
    ///      Alo), with a rate of 0 or a fee of 0 (a leader with no shares). The referrer's part (`referralTradeShareBps`
    ///      of the shares, to the vault's active leader referrer) is moved as a performance fee's is
    ///      (OpenVaultQueue._payPerformanceFee): they hold the shares as a depositor who bought them at this price
    ///      would, with no lock and no wait of their own; while the leader is locked it goes to the FeeRouter instead
    ///      (`_moveTradeFee`). ERC20._update: past the no-transfer rule and the leader's own lock-up (the fee is not
    ///      the leader cashing out) and the minimum-share check, which `_leaderFreeShares` has already applied.
    function _chargeTradeFee(
        uint32 asset,
        uint64 limitPx,
        uint64 sz,
        uint8 tif,
        bool closing,
        uint256 maxNotional,
        uint256 nav
    ) internal {
        if (tif != HLConstants.LIMIT_ORDER_TIF_IOC || nav == 0) return;
        uint256 rate = _tunables().platformTradeFeeBps;
        if (rate == 0) return;
        uint256 notional = Math.min(uint256(sz) * limitPx / 1e10, maxNotional);
        uint256 fee = Math.mulDiv(notional * rate, balanceOf(leader), BPS * totalSupply());
        if (fee == 0) return;
        (uint256 shares, uint256 price) = _tradeFeeShares(fee, nav, closing);
        if (shares != 0) _moveTradeFee(asset, notional, fee, shares, price);
    }

    /// @dev The leader's shares a trading fee of `fee` USDC takes at the withdrawal price (`price`, 18 decimals) off
    ///      the NAV `nav`, rounded up (see `_chargeTradeFee`); (0, 0) for a closing order that pays nothing.
    function _tradeFeeShares(uint256 fee, uint256 nav, bool closing)
        internal
        view
        returns (uint256 shares, uint256 price)
    {
        (, uint256 down) = CoreValuation.quoteSkew(_active, _trackedSpots);
        if (nav <= down) {
            if (closing) return (0, 0);
            revert VaultInsolvent();
        }
        uint256 supply = totalSupply();
        shares = Math.mulDiv(fee, supply, nav - down, Math.Rounding.Ceil);
        uint256 free = _leaderFreeShares(balanceOf(leader), supply);
        if (shares > free) {
            if (closing) return (0, 0);
            revert LeaderStakeTooLow(shares, free);
        }
        price = Math.mulDiv(nav - down, PRICE_SCALE, supply);
    }

    /// @dev Moves the `shares` of a trading fee of `fee` USDC on an order of `notional` on `asset`, priced at `price`,
    ///      from the leader to the leader referrer (their part) and the FeeRouter (see `_chargeTradeFee`). While the
    ///      leader's own shares are locked (their latest deposit within `lockupSeconds`) the whole fee goes to the
    ///      FeeRouter: a locked leader could otherwise cash locked shares out through an accomplice referrer at once
    ///      (review 6). The referrer's own `lockedUntil` and `depositBlock` are never written here (review 7): both
    ///      are per holder, so passing the leader's lock or a deposit's wait on would lock or hold up the referrer's
    ///      own deposit, which the leader could renew at will with a tiny deposit and one fee-paying IOC.
    function _moveTradeFee(uint32 asset, uint256 notional, uint256 fee, uint256 shares, uint256 price) internal {
        address referrer = _activeLeaderReferrer();
        uint256 referralShares =
            block.timestamp < lockedUntil[leader] ? 0 : _referralPart(referrer, shares, referralTradeShareBps);
        if (referralShares > 0) {
            entryPrice[referrer] = _blendedEntry(referrer, referralShares, price);
            ERC20._update(leader, referrer, referralShares);
            _addHolder(referrer);
            emit ReferralSharesPaid(referrer, leader, referralShares, price);
        }
        uint256 platformShares = shares - referralShares;
        ERC20._update(leader, feeRouter, platformShares);
        _addHolder(feeRouter);
        emit PlatformTradeFeePaid(asset, notional, fee, feeRouter, platformShares);
    }

    /// @dev The leader's shares a trading fee may move: those above the vault's minimum leader share of the supply,
    ///      which the move leaves as it is ((held - s) × BPS >= supply × minLeaderShareBps). All of them with no
    ///      minimum.
    function _leaderFreeShares(uint256 held, uint256 supply) internal view returns (uint256) {
        uint256 minBps = minLeaderShareBps;
        if (minBps == 0) return held;
        uint256 floor = Math.ceilDiv(supply * minBps, BPS);
        return held > floor ? held - floor : 0;
    }

    /// @dev Checks an order against the band and the size cap and, for a perp order that may open, the exposure cap.
    ///      Returns its notional (0 for a reduce-only perp order, which is not sized against the NAV: HyperCore clamps
    ///      it to the position), the size cap (`maxOrderNotionalBps` of the NAV), which bounds the trading fee of
    ///      every order, the unsized one included (audit H-1: one unsized order must not cost more than a sized one),
    ///      and the NAV it was sized on (0 when the vault is worth nothing).
    function _checkOrder(uint32 asset, bool perp, uint64 limitPx, uint64 sz, bool reduceOnly, uint8 tif)
        internal
        returns (uint256 notional, uint256 maxNotional, uint256 nav)
    {
        bool sized = !(reduceOnly && perp);
        notional = sized ? uint256(sz) * limitPx / 1e10 : 0;
        int256 signedNav = _orderNav(sized);
        maxNotional = CoreOrders.checkOrder(
            perp ? asset : _listedSpot[asset].oracle - 1,
            limitPx,
            notional,
            priceBandBps,
            signedNav,
            maxOrderNotionalBps
        );
        nav = signedNav > 0 ? uint256(signedNav) : 0;
        if (perp && sized) _addExposure(notional, nav, tif);
    }

    /// @dev The NAV an order is sized on. A deposit HyperCore shows by now is settled first (`settle`: a sized order),
    ///      so a later loss cannot make the NAV count it again (`_inFlight` needs the value up by all of it until it is
    ///      settled). One sent in an earlier block that still reads unseen may have landed and been lost since
    ///      (R3-R5), so the order is sized without it: a landed deposit never counts twice against the caps or the
    ///      fee, a late credit lowers them by the deposit for at most `pendingToCoreUntil`. In its send block it
    ///      counts: the account cannot show it yet.
    function _orderNav(bool settle) private returns (int256 nav) {
        int256 core = _coreValue();
        if (settle) _settleInFlightAt(core);
        nav = _netAssetsAt(core);
        if (pendingToCoreBlock != block.number) nav -= int256(_inFlight(core));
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
}
