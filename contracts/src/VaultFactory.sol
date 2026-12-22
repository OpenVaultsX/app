// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {IOpenVaultCore, ISpotAllowlist} from "./interfaces/IOpenVault.sol";
import {FactoryLimits, PlatformParams, TradingMode, VaultParams} from "./types/VaultTypes.sol";

/// @title VaultFactory
/// @notice Creates OpenVault clones. The creation fee is paid in HYPE and kept in the FeeRouter; the leader's
///         USDC seed becomes the first deposit. Platform settings changed here apply to new vaults only: the owner
///         can pause creation, switch trading modes on and off and tighten parameter limits, but has no power over
///         a vault once it exists.
contract VaultFactory is Ownable2Step, ISpotAllowlist {
    using SafeERC20 for IERC20;

    // Hard caps: the owner's limits can never go above these.
    /// @dev Highest performance fee the platform can let leaders set.
    uint16 public constant MAX_PERFORMANCE_FEE_BPS = 5000;
    /// @dev Highest platform share of the leader's performance fee.
    uint16 public constant MAX_PLATFORM_FEE_SHARE_BPS = 5000;
    /// @dev Highest leader's entry fee on deposits.
    uint16 public constant MAX_ENTRY_FEE_BPS = 100;
    /// @dev Highest leader's fee on withdrawals that close positions.
    uint16 public constant MAX_CLOSE_FEE_BPS = 100;
    /// @dev Highest platform fee on deposits.
    uint16 public constant MAX_PLATFORM_ENTRY_FEE_BPS = 100;
    /// @dev Widest price band of the orders that close a withdrawer's share; the withdrawer pays the actual cost.
    uint16 public constant MAX_CLOSE_SLIPPAGE_BPS = 300;
    /// @dev Narrowest such band. A close is a reduce-only IOC priced off the worse of oracle and mark; it must still
    ///      cross the book after the taker fee (5 bps), the gap between those prices and the best bid or ask, and the
    ///      price moves of the few seconds a CoreWriter order waits (knowledge W5) while mark and oracle update every
    ///      ~3 s (M2). A tighter band leaves closes unfilled and withdrawals waiting for retry rounds. The withdrawer
    ///      pays only the actual cost, so the wider floor costs them nothing when the book is deep.
    uint16 public constant MIN_CLOSE_SLIPPAGE_BPS = 50;
    /// @dev Highest share of the vault a leader may commit to keep: at 100% no one else could ever deposit, and the
    ///      dead shares alone would put the leader below it.
    uint16 public constant MAX_MIN_LEADER_SHARE_BPS = 9000;
    /// @dev HyperCore's smallest order (knowledge X9): a strict vault's order cap must allow it at the minimum seed.
    uint256 public constant MIN_ORDER_USD = 10e6;
    /// @dev Strict mode: a wider band would let a leader trade a listed market against their own account at a loss.
    uint16 public constant MAX_PRICE_BAND_BPS = 200;
    /// @dev Hard floor for the seed: covers the 1 USDC HyperCore account fee and leaves a meaningful first deposit.
    uint256 public constant MIN_SEED = 100e6;
    /// @notice Longest share lock-up a leader may set: how long a depositor waits after their latest deposit.
    uint32 public constant MAX_LOCKUP = 7 days;
    /// @notice Most of the NAV a leader may keep as USDC on HyperEVM for instant withdrawals.
    uint16 public constant MAX_LIQUIDITY_BUFFER_BPS = 2000;

    address public immutable implementation;
    IERC20 public immutable usdc;

    address payable public feeRouter;
    /// @dev Creation fee in HYPE (18 decimals), e.g. 10e18.
    uint256 public creationFee;
    /// @notice Least HYPE (18 decimals) a new vault must get for its HyperCore gas, on top of the creation fee.
    ///         HyperCore takes its new-account fee (about 1 USD) from the first HYPE that arrives (knowledge X3a); the
    ///         rest pays the gas of payouts to HyperEVM, 200k gas each at the base fee (knowledge W10). Without HYPE the
    ///         fee is taken in USDC, so a transfer of the whole free USDC (a payout round after a stop) is refused
    ///         until someone calls `fundCoreGas`.
    uint256 public minCoreGas;
    uint16 public platformFeeShareBps;
    address public builder;
    uint64 public builderMaxFeeRate;
    /// @dev Platform fee on deposits into new vaults, in basis points; 0 until the owner sets it.
    uint16 public platformEntryFeeBps;

    /// @notice When true nobody can create a vault. Existing vaults are unaffected.
    bool public creationPaused;
    mapping(TradingMode mode => bool) public modeEnabled;
    FactoryLimits private _limits;

    address[] private _vaults;
    mapping(address vault => bool) public isVault;

    /// @inheritdoc ISpotAllowlist
    /// @dev Read by each strict vault once, at creation: removing a market later does not affect vaults that list it.
    mapping(uint64 spotIndex => uint32 oracle) public spotOracle;
    uint64[] private _spotMarkets;
    /// @inheritdoc ISpotAllowlist
    /// @dev Read by each strict vault once, at creation, like `spotOracle`.
    mapping(uint32 dex => bool) public hip3Dex;
    /// @inheritdoc ISpotAllowlist
    /// @dev Agent-mode vaults take only pairs set before they were created, so a later change never reaches them.
    mapping(uint64 spotIndex => uint64 blockNumber) public spotMarketSetAt;
    uint32[] private _hip3Dexes;
    mapping(uint32 dex => bool) private _wasHip3Dex;

    event VaultCreated(address indexed vault, address indexed leader, string name, TradingMode mode, uint256 seed);
    event CreationFeeSet(uint256 fee);
    event MinCoreGasSet(uint256 amount);
    event FeeRouterSet(address feeRouter);
    event PlatformFeeShareSet(uint16 bps);
    event BuilderSet(address builder, uint64 maxFeeRate);
    event CreationPausedSet(bool paused);
    event ModeEnabledSet(TradingMode mode, bool enabled);
    event LimitsSet(FactoryLimits limits);
    event PlatformEntryFeeSet(uint16 bps);
    event SpotMarketSet(uint64 indexed spotIndex, uint32 oraclePerp, bool allowed);
    event Hip3DexSet(uint32 indexed dex, bool allowed);

    error InvalidParams(string field);
    error InsufficientFee(uint256 required);
    error InsufficientCoreGas(uint256 required);
    error ZeroAddress();
    error TransferFailed();
    error CreationPaused();
    error ModeDisabled(TradingMode mode);

    constructor(
        address implementation_,
        address owner_,
        address payable feeRouter_,
        uint256 creationFee_,
        uint256 minCoreGas_,
        uint16 platformFeeShareBps_,
        uint16 platformEntryFeeBps_,
        address builder_,
        uint64 builderMaxFeeRate_
    ) Ownable(owner_) {
        if (implementation_ == address(0) || feeRouter_ == address(0)) {
            revert ZeroAddress();
        }
        if (platformFeeShareBps_ > MAX_PLATFORM_FEE_SHARE_BPS) revert InvalidParams("platformFeeShareBps");
        if (platformEntryFeeBps_ > MAX_PLATFORM_ENTRY_FEE_BPS) revert InvalidParams("platformEntryFeeBps");
        implementation = implementation_;
        usdc = IERC20(HLConstants.usdc());
        feeRouter = feeRouter_;
        creationFee = creationFee_;
        minCoreGas = minCoreGas_;
        platformFeeShareBps = platformFeeShareBps_;
        platformEntryFeeBps = platformEntryFeeBps_;
        builder = builder_;
        builderMaxFeeRate = builderMaxFeeRate_;
        modeEnabled[TradingMode.Agent] = true;
        modeEnabled[TradingMode.Strict] = true;
        _limits = FactoryLimits({
            maxPerformanceFeeBps: MAX_PERFORMANCE_FEE_BPS,
            maxEntryFeeBps: MAX_ENTRY_FEE_BPS,
            maxCloseFeeBps: MAX_CLOSE_FEE_BPS,
            maxCloseSlippageBps: MAX_CLOSE_SLIPPAGE_BPS,
            maxPriceBandBps: MAX_PRICE_BAND_BPS,
            minLeaderShareBps: 0,
            minSeed: MIN_SEED
        });
    }

    /// @notice Creates a vault led by the caller. Pulls `seed` USDC from the caller.
    /// @dev msg.value = creationFee (HYPE, kept in the FeeRouter) + at least `minCoreGas` HYPE for the vault's
    ///      HyperCore gas (Core -> EVM transfers pay gas from it). From the next block the vault activates itself on its first call (or anyone calls `activate()`).
    function createVault(VaultParams calldata params, uint256 seed) external payable returns (address vault) {
        if (creationPaused) revert CreationPaused();
        if (!modeEnabled[params.mode]) revert ModeDisabled(params.mode);
        if (msg.value < creationFee) revert InsufficientFee(creationFee);
        if (msg.value - creationFee < minCoreGas) revert InsufficientCoreGas(creationFee + minCoreGas);
        _validate(params, seed);

        vault = Clones.clone(implementation);
        isVault[vault] = true;
        _vaults.push(vault);

        if (creationFee > 0) {
            (bool ok,) = feeRouter.call{value: creationFee}("");
            if (!ok) revert TransferFailed();
        }
        usdc.safeTransferFrom(msg.sender, vault, seed);

        PlatformParams memory platform = PlatformParams({
            feeRouter: feeRouter,
            platformFeeShareBps: platformFeeShareBps,
            builder: builder,
            builderMaxFeeRate: builderMaxFeeRate,
            platformEntryFeeBps: platformEntryFeeBps
        });
        IOpenVaultCore(vault).initialize{value: msg.value - creationFee}(params, platform, msg.sender, seed);

        emit VaultCreated(vault, msg.sender, params.name, params.mode, seed);
    }

    function vaults() external view returns (address[] memory) {
        return _vaults;
    }

    function vaultCount() external view returns (uint256) {
        return _vaults.length;
    }

    function limits() external view returns (FactoryLimits memory) {
        return _limits;
    }

    /// @notice Every spot market ever allowed; `spotOracle` tells which still are.
    function spotMarkets() external view returns (uint64[] memory) {
        return _spotMarkets;
    }

    /// @notice Every HIP-3 dex ever allowed; `hip3Dex` tells which still are.
    function hip3Dexes() external view returns (uint32[] memory) {
        return _hip3Dexes;
    }

    /*//////////////////////////////////////////////////////////////
                              Owner
    //////////////////////////////////////////////////////////////*/

    function setCreationFee(uint256 fee) external onlyOwner {
        creationFee = fee;
        emit CreationFeeSet(fee);
    }

    function setMinCoreGas(uint256 amount) external onlyOwner {
        minCoreGas = amount;
        emit MinCoreGasSet(amount);
    }

    function setFeeRouter(address payable feeRouter_) external onlyOwner {
        if (feeRouter_ == address(0)) revert ZeroAddress();
        feeRouter = feeRouter_;
        emit FeeRouterSet(feeRouter_);
    }

    function setPlatformFeeShare(uint16 bps) external onlyOwner {
        if (bps > MAX_PLATFORM_FEE_SHARE_BPS) revert InvalidParams("platformFeeShareBps");
        platformFeeShareBps = bps;
        emit PlatformFeeShareSet(bps);
    }

    /// @notice Platform fee on each deposit into vaults created from now on. Existing vaults keep theirs.
    function setPlatformEntryFee(uint16 bps) external onlyOwner {
        if (bps > MAX_PLATFORM_ENTRY_FEE_BPS) revert InvalidParams("platformEntryFeeBps");
        platformEntryFeeBps = bps;
        emit PlatformEntryFeeSet(bps);
    }

    /// @notice Stops (or resumes) vault creation. Existing vaults keep working either way.
    function setCreationPaused(bool paused) external onlyOwner {
        creationPaused = paused;
        emit CreationPausedSet(paused);
    }

    /// @notice Allows or refuses new vaults of one trading mode.
    function setModeEnabled(TradingMode mode, bool enabled) external onlyOwner {
        modeEnabled[mode] = enabled;
        emit ModeEnabledSet(mode, enabled);
    }

    /// @notice Bounds for new vaults' parameters. Each must stay within the hard caps above.
    function setLimits(FactoryLimits calldata limits_) external onlyOwner {
        if (limits_.maxPerformanceFeeBps > MAX_PERFORMANCE_FEE_BPS) revert InvalidParams("maxPerformanceFeeBps");
        if (limits_.maxEntryFeeBps > MAX_ENTRY_FEE_BPS) revert InvalidParams("maxEntryFeeBps");
        if (limits_.maxCloseFeeBps > MAX_CLOSE_FEE_BPS) revert InvalidParams("maxCloseFeeBps");
        if (
            limits_.maxCloseSlippageBps < MIN_CLOSE_SLIPPAGE_BPS || limits_.maxCloseSlippageBps > MAX_CLOSE_SLIPPAGE_BPS
        ) {
            revert InvalidParams("maxCloseSlippageBps");
        }
        if (limits_.maxPriceBandBps == 0 || limits_.maxPriceBandBps > MAX_PRICE_BAND_BPS) {
            revert InvalidParams("maxPriceBandBps");
        }
        if (limits_.minLeaderShareBps > 5000) revert InvalidParams("minLeaderShareBps");
        if (limits_.minSeed < MIN_SEED) revert InvalidParams("minSeed");
        _limits = limits_;
        emit LimitsSet(limits_);
    }

    /// @notice Allows (or stops allowing) strict vaults created from now on to list spot market `spotIndex`. Its
    ///         orders are banded by, and its token valued at no more than, the oracle of perp `oraclePerp`, which must
    ///         be the same coin (UBTC/USDC -> BTC): a wrong pairing would let a leader buy the token at another
    ///         coin's price.
    function setSpotMarket(uint64 spotIndex, uint32 oraclePerp, bool allowed) external onlyOwner {
        if (allowed) {
            if (PrecompileLib.spotInfo(spotIndex).tokens[1] != 0) revert InvalidParams("spotIndex");
            if (oraclePerp >= 10_000) revert InvalidParams("oraclePerp");
            PrecompileLib.perpAssetInfo(oraclePerp);
            if (spotOracle[spotIndex] == 0) _spotMarkets.push(spotIndex);
            spotOracle[spotIndex] = oraclePerp + 1;
        } else {
            spotOracle[spotIndex] = 0;
        }
        spotMarketSetAt[spotIndex] = uint64(block.number);
        emit SpotMarketSet(spotIndex, oraclePerp, allowed);
    }

    /// @notice Allows (or stops allowing) strict vaults created from now on to list the perps of HIP-3 dex `dex`. Its
    ///         deployer sets the oracle, can halt a market and settle it at the mark (knowledge H1-H3): allow only
    ///         dexes whose collateral is USDC and whose deployer and price sources the platform trusts.
    function setHip3Dex(uint32 dex, bool allowed) external onlyOwner {
        if (dex == 0) revert InvalidParams("dex");
        if (allowed) {
            PrecompileLib.accountMarginSummary(dex, address(this));
            if (!hip3Dex[dex] && !_wasHip3Dex[dex]) {
                _hip3Dexes.push(dex);
                _wasHip3Dex[dex] = true;
            }
        }
        hip3Dex[dex] = allowed;
        emit Hip3DexSet(dex, allowed);
    }

    function setBuilder(address builder_, uint64 maxFeeRate) external onlyOwner {
        builder = builder_;
        builderMaxFeeRate = maxFeeRate;
        emit BuilderSet(builder_, maxFeeRate);
    }

    /*//////////////////////////////////////////////////////////////
                              Internal
    //////////////////////////////////////////////////////////////*/

    function _validate(VaultParams calldata params, uint256 seed) internal view {
        FactoryLimits memory limits_ = _limits;
        if (bytes(params.name).length == 0 || bytes(params.name).length > 48) revert InvalidParams("name");
        if (bytes(params.symbol).length == 0 || bytes(params.symbol).length > 12) revert InvalidParams("symbol");
        if (seed < limits_.minSeed) revert InvalidParams("seed");
        if (params.performanceFeeBps > limits_.maxPerformanceFeeBps) revert InvalidParams("performanceFeeBps");
        if (params.entryFeeBps > limits_.maxEntryFeeBps) revert InvalidParams("entryFeeBps");
        if (params.closeFeeBps > limits_.maxCloseFeeBps) revert InvalidParams("closeFeeBps");
        if (params.closeSlippageBps < MIN_CLOSE_SLIPPAGE_BPS || params.closeSlippageBps > limits_.maxCloseSlippageBps) {
            revert InvalidParams("closeSlippageBps");
        }
        if (params.minLeaderShareBps < limits_.minLeaderShareBps || params.minLeaderShareBps > MAX_MIN_LEADER_SHARE_BPS)
        {
            revert InvalidParams("minLeaderShareBps");
        }
        // At least 3%: HyperCore keeps 1 USDC of the seed, so a tighter limit could be tripped right after creation.
        // 10_000 (100%) turns the drawdown stop off.
        if (params.maxDrawdownBps < 300 || params.maxDrawdownBps > 10_000) revert InvalidParams("maxDrawdownBps");
        if (params.lockupSeconds > MAX_LOCKUP) revert InvalidParams("lockupSeconds");
        if (params.liquidityBufferBps > MAX_LIQUIDITY_BUFFER_BPS) revert InvalidParams("liquidityBufferBps");
        if (params.mode == TradingMode.Strict) {
            if (params.markets.length == 0) revert InvalidParams("markets");
            if (params.priceBandBps == 0 || params.priceBandBps > limits_.maxPriceBandBps) {
                revert InvalidParams("priceBandBps");
            }
            // At the minimum seed one order may still reach HyperCore's 10 USD minimum; at most the whole NAV.
            uint256 minOrderBps = (MIN_ORDER_USD * 10_000 + limits_.minSeed - 1) / limits_.minSeed;
            if (params.maxOrderNotionalBps < minOrderBps || params.maxOrderNotionalBps > 10_000) {
                revert InvalidParams("maxOrderNotionalBps");
            }
        }
    }
}
