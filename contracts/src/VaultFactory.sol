// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {IOpenVaultCore, ISpotAllowlist} from "./interfaces/IOpenVault.sol";
import {IReferralRouter} from "./interfaces/IReferralRouter.sol";
import "./types/Constants.sol" as Constants;
import {
    FactoryLimits,
    FeeKind,
    PlatformParams,
    PlatformTunables,
    ReferralShares,
    TradingMode,
    VaultParams
} from "./types/VaultTypes.sol";

/// @title VaultFactory
/// @notice Creates OpenVault clones. The creation fee is paid in HYPE and kept in the FeeRouter; the leader's
///         USDC seed becomes the first deposit. Platform settings changed here apply to new vaults only: the owner
///         can pause creation, switch trading modes on and off and tighten parameter limits. The one exception is
///         `tunables` (smallest withdrawal, taker fee, widest closing band, wait between closing rounds, longest
///         trading-key validity, HyperCore credit window, the platform's trading fee on strict vaults' market orders
///         and whether resting orders pay it too), which every vault reads when it uses them, each within
///         hard bounds written here; beyond those the owner has no power over a vault once it exists. A leader may
///         create a vault with a referral code (ReferralRouter): its owner becomes the vault's leader referrer and gets
///         the referrers' shares (`referralShares`) of the platform fees the leader pays: the creation fee now, the
///         trading fee and the leader's own entry fee later, out of the platform's take. A depositor's fees are shared
///         with the depositor's own referrer alone.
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
    /// @dev Highest platform fee on deposits, in millionths (1%). The unit lets the owner set it below 0.01%.
    uint32 public constant MAX_PLATFORM_ENTRY_FEE_PPM = 10_000;
    /// @dev Most of the platform's part of a fee a referrer can be given: all of it. A referrer's share is a share of
    ///      the platform's part only (of the creation fee, the platform entry fee, the platform's part of the
    ///      performance fee), so no setting here reaches the leader's own fees or what a payer pays.
    uint16 public constant MAX_REFERRAL_SHARE_BPS = uint16(Constants.BPS);
    /// @dev Most of the platform's trading fee on a strict vault's orders a referrer can be given: half. The fee is
    ///      paid in the leader's shares and the leader referrer gets their part as shares, so a leader whose referrer
    ///      is an accomplice gets at most half of every fee back.
    uint16 public constant MAX_REFERRAL_TRADE_SHARE_BPS = 5000;
    /// @dev Highest builder fee rate a vault approves, in tenths of a basis point (HyperCore's unit for
    ///      `approveBuilderFee`, knowledge W2): 100 = 0.1% of each order's notional sent through the API. Every
    ///      vault can be made to approve the factory's current rate (`OpenVault.approveBuilder`), so this bounds what
    ///      the owner can ever let the builder take from existing vaults; a vault approves a raise only when its
    ///      leader calls. Hyperliquid caps builder fees at 0.1% on perps and 1% on spot (knowledge V10).
    uint64 public constant MAX_BUILDER_FEE_RATE = 100;
    /// @dev Widest price band of the orders that close a withdrawer's share; the withdrawer pays the actual cost.
    uint16 public constant MAX_CLOSE_SLIPPAGE_BPS = 300;
    /// @dev Smallest drawdown limit a vault may set (3%): HyperCore keeps 1 USDC of the seed, so a tighter limit could
    ///      be tripped right after creation. Constants.BPS (100%) turns the drawdown stop off.
    uint16 public constant MIN_DRAWDOWN_BPS = 300;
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
    uint256 public constant MIN_ORDER_USD = Constants.MIN_ORDER_USD;
    /// @dev Strict mode: a wider band would let a leader trade a listed market against their own account at a loss.
    uint16 public constant MAX_PRICE_BAND_BPS = 200;
    /// @dev Hard floor for the seed: covers the 1 USDC HyperCore account fee and leaves a meaningful first deposit.
    uint256 public constant MIN_SEED = 100e6;
    /// @notice Longest share lock-up a leader may set: how long a depositor waits after their latest deposit.
    uint32 public constant MAX_LOCKUP = 7 days;
    /// @notice Most of the NAV a leader may keep as USDC on HyperEVM for instant withdrawals.
    uint16 public constant MAX_LIQUIDITY_BUFFER_BPS = 2000;
    /// @notice Strict mode: lowest exposure cap a leader may set (1x the NAV): one order may be the whole NAV
    ///         (`maxOrderNotionalBps` up to 10_000), so a lower cap would refuse orders the order cap allows.
    uint32 public constant MIN_EXPOSURE_BPS = uint32(Constants.BPS);
    /// @notice Strict mode: an exposure cap of this (50x) means no cap; nothing higher is accepted. Hyperliquid's
    ///         margin tables go up to 50x (knowledge H3), so a cap at 50x could never bind anyway.
    uint32 public constant NO_EXPOSURE_CAP_BPS = Constants.NO_EXPOSURE_CAP_BPS;

    // Platform parameters every vault reads when it uses them (`tunables`), with the hard bounds the owner can never
    // leave. Defaults are the values the vaults used as constants before they became tunable.
    /// @dev Smallest withdrawal: at least 1 USDC so a withdrawal is never dust for the queue; at most 100 USDC so a
    ///      small holder can always leave in a few steps (a full exit is never refused). Default 10 USDC.
    uint32 public constant MIN_MIN_WITHDRAWAL = 1e6;
    uint32 public constant MAX_MIN_WITHDRAWAL = 100e6;
    /// @dev Taker fee a withdrawer pays on its closes: Hyperliquid's base taker fee is 4.5 bps (rounded to 5); 0
    ///      allows a fee-free promotion; 20 bps covers a fee schedule raised four times over. Default 5.
    uint16 public constant MAX_TAKER_FEE_BPS = 20;
    /// @dev Widest band a withdrawal's retry rounds may reach: at least 1% so a retry can cross a book that moved
    ///      during the few seconds a CoreWriter order waits (knowledge W5); at most 5%, the widest emergency band, so
    ///      a withdrawal's closes never sell worse than the stop's. Default 3% (MAX_CLOSE_SLIPPAGE_BPS).
    uint16 public constant MIN_CLOSE_SLIPPAGE_CAP_BPS = 100;
    uint16 public constant MAX_CLOSE_SLIPPAGE_CAP_BPS = 500;
    /// @dev Wait between a withdrawal's closing rounds: at least 10 s so the orders of the last round have landed
    ///      (up to a few seconds, W5) and been read back; at most 10 minutes so a withdrawal is never held for long.
    ///      Default 30 s.
    uint32 public constant MIN_CLOSE_RETRY_DELAY = 10 seconds;
    uint32 public constant MAX_CLOSE_RETRY_DELAY = 10 minutes;
    /// @dev Longest validity of a strict-mode trading key: at least a day so the site's key is usable; at most 180
    ///      days, Hyperliquid's own API-wallet limit (knowledge X14). Default 180 days.
    uint32 public constant MIN_MAX_TRADER_TTL = 1 days;
    uint32 public constant MAX_MAX_TRADER_TTL = 180 days;
    /// @dev Blocks an action or a USDC credit may take to show on HyperCore: at least 5 (5 s of small blocks, above the
    ///      0.35-0.43 s measured for a credit, X2, and "a few seconds" for actions, W5); at most 60 (a minute), since
    ///      the same window delays every withdrawal after a deposit and every redeploy after a funds request. Default
    ///      10.
    uint16 public constant MIN_CORE_CREDIT_BLOCKS = 5;
    uint16 public constant MAX_CORE_CREDIT_BLOCKS = 60;
    /// @dev Strict mode: highest platform fee on a market order's notional (0.1%), on top of Hyperliquid's own fees
    ///      and in place of the builder fee API vaults pay (knowledge V10: at most 0.1% on perps there too). Default
    ///      from the deploy (1 = 0.01%).
    uint16 public constant MAX_PLATFORM_TRADE_FEE_BPS = 10;

    address public immutable implementation;
    IERC20 public immutable usdc;
    /// @notice Resolves referral codes for `createVault` and the vaults, and keeps what referrers are owed.
    address public immutable referralRouter;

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
    /// @dev Platform fee on deposits into new vaults, in millionths (1 = 0.0001%); 0 until the owner sets it.
    uint32 public platformEntryFeePpm;
    /// @notice Referrers' shares of the platform's fees (ReferralShares), for new vaults (the creation share for
    ///         vaults created from now on); each at most MAX_REFERRAL_SHARE_BPS, the trading fee's at most
    ///         MAX_REFERRAL_TRADE_SHARE_BPS. Taken out of the platform's part: what leaders and depositors pay is the
    ///         same with or without a code.
    ReferralShares public referralShares;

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
    /// @dev One storage slot, so a vault reads all of them with one call.
    PlatformTunables private _tunables;

    event VaultCreated(address indexed vault, address indexed leader, string name, TradingMode mode, uint256 seed);
    event CreationFeeSet(uint256 fee);
    event MinCoreGasSet(uint256 amount);
    event FeeRouterSet(address feeRouter);
    event PlatformFeeShareSet(uint16 bps);
    event BuilderSet(address builder, uint64 maxFeeRate);
    event CreationPausedSet(bool paused);
    event ModeEnabledSet(TradingMode mode, bool enabled);
    event LimitsSet(FactoryLimits limits);
    event PlatformEntryFeeSet(uint32 ppm);
    event ReferralSharesSet(ReferralShares shares);
    /// @notice `vault` was created with referral code `code`: `referrer` (its owner) is the vault's leader referrer.
    event VaultReferred(address indexed vault, address indexed referrer, bytes32 code);
    event SpotMarketSet(uint64 indexed spotIndex, uint32 oraclePerp, bool allowed);
    event Hip3DexSet(uint32 indexed dex, bool allowed);
    /// @notice The platform parameters every vault reads (existing vaults included) are now `tunables`.
    event TunablesSet(PlatformTunables tunables);

    error InvalidParams(string field);
    error InsufficientFee(uint256 required);
    error InsufficientCoreGas(uint256 required);
    error ZeroAddress();
    error TransferFailed();
    error CreationPaused();
    error ModeDisabled(TradingMode mode);
    /// @notice Nobody owns the referral code passed to `createVault`.
    error UnknownReferralCode(bytes32 code);

    constructor(
        address implementation_,
        address owner_,
        address payable feeRouter_,
        uint256 creationFee_,
        uint256 minCoreGas_,
        uint16 platformFeeShareBps_,
        uint32 platformEntryFeePpm_,
        address builder_,
        uint64 builderMaxFeeRate_,
        address referralRouter_,
        ReferralShares memory referralShares_,
        uint16 platformTradeFeeBps_
    ) Ownable(owner_) {
        if (implementation_ == address(0) || feeRouter_ == address(0) || referralRouter_ == address(0)) {
            revert ZeroAddress();
        }
        if (platformFeeShareBps_ > MAX_PLATFORM_FEE_SHARE_BPS) revert InvalidParams("platformFeeShareBps");
        if (platformEntryFeePpm_ > MAX_PLATFORM_ENTRY_FEE_PPM) revert InvalidParams("platformEntryFeePpm");
        if (builderMaxFeeRate_ > MAX_BUILDER_FEE_RATE) revert InvalidParams("builderMaxFeeRate");
        if (platformTradeFeeBps_ > MAX_PLATFORM_TRADE_FEE_BPS) revert InvalidParams("platformTradeFeeBps");
        _checkReferralShares(referralShares_);
        implementation = implementation_;
        usdc = IERC20(HLConstants.usdc());
        referralRouter = referralRouter_;
        feeRouter = feeRouter_;
        creationFee = creationFee_;
        minCoreGas = minCoreGas_;
        platformFeeShareBps = platformFeeShareBps_;
        platformEntryFeePpm = platformEntryFeePpm_;
        referralShares = referralShares_;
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
        _tunables = PlatformTunables({
            minWithdrawal: 10e6,
            takerFeeBps: 5,
            closeSlippageCapBps: MAX_CLOSE_SLIPPAGE_BPS,
            closeRetryDelay: 30 seconds,
            maxTraderTtl: MAX_MAX_TRADER_TTL,
            coreCreditBlocks: 10,
            platformTradeFeeBps: platformTradeFeeBps_
        });
        emit TunablesSet(_tunables);
    }

    /// @notice Creates a vault led by the caller. Pulls `seed` USDC from the caller. An active referrer the router
    ///         keeps for the caller becomes the vault's leader referrer (see the overload with a code).
    /// @dev msg.value = creationFee (HYPE, kept in the FeeRouter) + at least `minCoreGas` HYPE for the vault's
    ///      HyperCore gas (Core -> EVM transfers pay gas from it). From the next block the vault activates itself on
    ///      its first call (or anyone calls `activate()`).
    function createVault(VaultParams calldata params, uint256 seed) external payable returns (address vault) {
        return _createVault(params, seed, bytes32(0));
    }

    /// @notice `createVault` with a referral code (its bytes32 key, as `ReferralRouter.key` gives it; 0 for none). The
    ///         code binds the leader on the router as a deposit with it would (for the router's `referralDuration`,
    ///         unless an active binding stands), and the leader's active referrer becomes the vault's leader referrer
    ///         until that binding runs out (`leaderReferrerUntil`): they get the referrers' share of the creation fee
    ///         now (`referralShares.creationBps`) and, meanwhile, of the platform fees the leader pays: the platform's
    ///         trading fee on a strict vault's orders and the platform entry fee on the leader's own deposits, all out
    ///         of the platform's part; a depositor's fees are shared with the depositor's own referrer alone. A code
    ///         nobody owns reverts `UnknownReferralCode`; the leader's own code is ignored.
    function createVault(VaultParams calldata params, uint256 seed, bytes32 referralCode)
        external
        payable
        returns (address vault)
    {
        return _createVault(params, seed, referralCode);
    }

    function _createVault(VaultParams calldata params, uint256 seed, bytes32 referralCode)
        internal
        returns (address vault)
    {
        if (creationPaused) revert CreationPaused();
        if (!modeEnabled[params.mode]) revert ModeDisabled(params.mode);
        if (msg.value < creationFee) revert InsufficientFee(creationFee);
        if (msg.value - creationFee < minCoreGas) revert InsufficientCoreGas(creationFee + minCoreGas);
        _validate(params, seed);
        (address referrer, uint64 referrerUntil) = _resolveReferrer(referralCode);

        vault = Clones.clone(implementation);
        isVault[vault] = true;
        _vaults.push(vault);
        // The vault may set its depositors' referrers from the codes they pass (the router's owner allowed this
        // factory first).
        IReferralRouter(referralRouter).registerVault(vault);

        if (creationFee > 0) {
            // The referrer's part of the creation fee goes to the router for them; the rest stays the platform's.
            uint256 part = referrer == address(0) ? 0 : creationFee * referralShares.creationBps / Constants.BPS;
            if (part > 0) {
                IReferralRouter(referralRouter).creditHype{value: part}(referrer, vault, msg.sender, FeeKind.Creation);
            }
            (bool ok,) = feeRouter.call{value: creationFee - part}("");
            if (!ok) revert TransferFailed();
        }
        usdc.safeTransferFrom(msg.sender, vault, seed);

        PlatformParams memory platform = PlatformParams({
            feeRouter: feeRouter,
            platformFeeShareBps: platformFeeShareBps,
            builder: builder,
            builderMaxFeeRate: builderMaxFeeRate,
            platformEntryFeePpm: platformEntryFeePpm,
            referralRouter: referralRouter,
            leaderReferrer: referrer,
            leaderReferrerUntil: referrerUntil,
            referralEntryShareBps: referralShares.entryBps,
            referralPerfShareBps: referralShares.perfBps,
            referralTradeShareBps: referralShares.tradeBps
        });
        IOpenVaultCore(vault).initialize{value: msg.value - creationFee}(params, platform, msg.sender, seed);

        emit VaultCreated(vault, msg.sender, params.name, params.mode, seed);
        if (referrer != address(0)) emit VaultReferred(vault, referrer, referralCode);
    }

    /// @dev The leader's referrer for the vault: the router's active binding for the leader, which `referralCode`
    ///      (0 for none) sets first when they have none active, as a deposit with the code would (the leader's own
    ///      code, or oneself, binds nothing; a code nobody owns reverts there). Returns it (0 for none) with the
    ///      moment the binding runs out.
    function _resolveReferrer(bytes32 referralCode) internal returns (address referrer, uint64 until) {
        IReferralRouter router = IReferralRouter(referralRouter);
        if (referralCode != bytes32(0)) router.setReferrerFor(msg.sender, referralCode);
        (referrer, until,) = router.referralOf(msg.sender);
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

    /// @notice The platform parameters every vault created by this factory reads when it uses them.
    function tunables() external view returns (PlatformTunables memory) {
        return _tunables;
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

    /// @notice Platform fee on each deposit into vaults created from now on, in millionths (100 = 0.01%). Existing
    ///         vaults keep theirs.
    function setPlatformEntryFee(uint32 ppm) external onlyOwner {
        if (ppm > MAX_PLATFORM_ENTRY_FEE_PPM) revert InvalidParams("platformEntryFeePpm");
        platformEntryFeePpm = ppm;
        emit PlatformEntryFeeSet(ppm);
    }

    /// @notice Referrers' shares of the platform's fees for vaults created from now on (each at most
    ///         MAX_REFERRAL_SHARE_BPS). Existing vaults keep theirs.
    function setReferralShares(ReferralShares calldata shares) external onlyOwner {
        _checkReferralShares(shares);
        referralShares = shares;
        emit ReferralSharesSet(shares);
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

    /// @notice Sets the platform parameters every vault reads when it uses them, vaults created before included. Each
    ///         must stay within the hard bounds above; the change applies from the next call to a vault.
    function setTunables(PlatformTunables calldata t) external onlyOwner {
        if (t.minWithdrawal < MIN_MIN_WITHDRAWAL || t.minWithdrawal > MAX_MIN_WITHDRAWAL) {
            revert InvalidParams("minWithdrawal");
        }
        if (t.takerFeeBps > MAX_TAKER_FEE_BPS) revert InvalidParams("takerFeeBps");
        if (t.closeSlippageCapBps < MIN_CLOSE_SLIPPAGE_CAP_BPS || t.closeSlippageCapBps > MAX_CLOSE_SLIPPAGE_CAP_BPS) {
            revert InvalidParams("closeSlippageCapBps");
        }
        if (t.closeRetryDelay < MIN_CLOSE_RETRY_DELAY || t.closeRetryDelay > MAX_CLOSE_RETRY_DELAY) {
            revert InvalidParams("closeRetryDelay");
        }
        if (t.maxTraderTtl < MIN_MAX_TRADER_TTL || t.maxTraderTtl > MAX_MAX_TRADER_TTL) {
            revert InvalidParams("maxTraderTtl");
        }
        if (t.coreCreditBlocks < MIN_CORE_CREDIT_BLOCKS || t.coreCreditBlocks > MAX_CORE_CREDIT_BLOCKS) {
            revert InvalidParams("coreCreditBlocks");
        }
        if (t.platformTradeFeeBps > MAX_PLATFORM_TRADE_FEE_BPS) revert InvalidParams("platformTradeFeeBps");
        _tunables = t;
        emit TunablesSet(t);
    }

    /// @notice Allows (or stops allowing) strict vaults created from now on to list spot market `spotIndex`. Its
    ///         orders are banded by, and its token valued at no more than, the oracle of perp `oraclePerp`, which must
    ///         be the same coin (UBTC/USDC -> BTC): a wrong pairing would let a leader buy the token at another
    ///         coin's price.
    function setSpotMarket(uint64 spotIndex, uint32 oraclePerp, bool allowed) external onlyOwner {
        if (allowed) {
            if (PrecompileLib.spotInfo(spotIndex).tokens[1] != 0) revert InvalidParams("spotIndex");
            if (oraclePerp >= Constants.SPOT_ASSET_OFFSET) revert InvalidParams("oraclePerp");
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

    /// @notice Builder and max fee rate (tenths of a basis point, at most MAX_BUILDER_FEE_RATE) that new vaults approve
    ///         at activation and existing ones through `approveBuilder` (a raise only by each vault's leader).
    function setBuilder(address builder_, uint64 maxFeeRate) external onlyOwner {
        if (maxFeeRate > MAX_BUILDER_FEE_RATE) revert InvalidParams("builderMaxFeeRate");
        builder = builder_;
        builderMaxFeeRate = maxFeeRate;
        emit BuilderSet(builder_, maxFeeRate);
    }

    /*//////////////////////////////////////////////////////////////
                              Internal
    //////////////////////////////////////////////////////////////*/

    function _checkReferralShares(ReferralShares memory shares) internal pure {
        if (shares.creationBps > MAX_REFERRAL_SHARE_BPS) revert InvalidParams("referralCreationShareBps");
        if (shares.entryBps > MAX_REFERRAL_SHARE_BPS) revert InvalidParams("referralEntryShareBps");
        if (shares.perfBps > MAX_REFERRAL_SHARE_BPS) revert InvalidParams("referralPerfShareBps");
        if (shares.tradeBps > MAX_REFERRAL_TRADE_SHARE_BPS) revert InvalidParams("referralTradeShareBps");
    }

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
        if (params.maxDrawdownBps < MIN_DRAWDOWN_BPS || params.maxDrawdownBps > Constants.BPS) {
            revert InvalidParams("maxDrawdownBps");
        }
        if (params.lockupSeconds > MAX_LOCKUP) revert InvalidParams("lockupSeconds");
        if (params.liquidityBufferBps > MAX_LIQUIDITY_BUFFER_BPS) revert InvalidParams("liquidityBufferBps");
        if (params.mode == TradingMode.Strict) {
            if (params.markets.length == 0) revert InvalidParams("markets");
            if (params.priceBandBps == 0 || params.priceBandBps > limits_.maxPriceBandBps) {
                revert InvalidParams("priceBandBps");
            }
            // At the minimum seed one order may still reach HyperCore's 10 USD minimum; at most the whole NAV.
            uint256 minOrderBps = (MIN_ORDER_USD * Constants.BPS + limits_.minSeed - 1) / limits_.minSeed;
            if (params.maxOrderNotionalBps < minOrderBps || params.maxOrderNotionalBps > Constants.BPS) {
                revert InvalidParams("maxOrderNotionalBps");
            }
            if (params.maxExposureBps < MIN_EXPOSURE_BPS || params.maxExposureBps > NO_EXPOSURE_CAP_BPS) {
                revert InvalidParams("maxExposureBps");
            }
        }
    }
}
