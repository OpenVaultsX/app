// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {CoreWriterLib} from "@hyper-evm-lib/src/CoreWriterLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {IOpenVaultCore} from "./interfaces/IOpenVault.sol";
import {CoreOrders} from "./libraries/CoreOrders.sol";
import {VaultMath} from "./libraries/VaultMath.sol";
import {
    AssetState,
    PlatformParams,
    Reading,
    TrackedSpot,
    TradingMode,
    VaultParams,
    VaultState,
    Withdrawal
} from "./types/VaultTypes.sol";

import {OpenVaultBase} from "./OpenVaultBase.sol";

/// @title OpenVault
/// @notice A pooled trading vault whose funds live on its own HyperCore account (same address as this contract).
///         Depositors hold ERC-20 shares. The leader can trade the account but has no way to withdraw it: funds leave
///         HyperCore only through this contract, pro rata to shares.
/// @dev An EIP-1167 clone made by VaultFactory; the model and flows are in ARCHITECTURE.md. Most functions run by
///      DELEGATECALL in a module shared by every vault: withdrawals in OpenVaultQueue, the leader and trading functions
///      in OpenVaultOps, the stop, recovery and NAV-list changes in OpenVaultStop, deposits and the distribution in
///      OpenVaultHolders.
contract OpenVault is OpenVaultBase, IOpenVaultCore {
    using SafeERC20 for IERC20;

    /// @notice Shared OpenVaultOps the forwarded functions run in. Immutable in the implementation's code, so every
    ///         clone forwards to the same one.
    address public immutable OPS;

    /// @notice Shared OpenVaultQueue the withdrawal functions run in.
    address public immutable QUEUE;

    /// @notice Shared OpenVaultStop the stop and recovery functions (and `prune`, `reactivate`, `approveBuilder`) run
    ///         in.
    address public immutable STOP;

    /// @notice Shared OpenVaultHolders the deposit and distribution functions run in.
    address public immutable HOLDERS;

    constructor(address ops, address queue, address stop, address holders) {
        if (ops == address(0) || queue == address(0) || stop == address(0) || holders == address(0)) {
            revert ZeroAddress();
        }
        OPS = ops;
        QUEUE = queue;
        STOP = stop;
        HOLDERS = holders;
    }

    /*//////////////////////////////////////////////////////////////
                               Creation
    //////////////////////////////////////////////////////////////*/

    /// @notice Called once by the factory right after cloning. The factory has already sent `seed` USDC here. msg.value
    ///         is HYPE for the vault's HyperCore gas.
    function initialize(VaultParams calldata params, PlatformParams calldata platform, address leader_, uint256 seed)
        external
        payable
        initializer
    {
        factory = msg.sender;
        usdc = IERC20(HLConstants.usdc());
        leader = leader_;
        _vaultName = params.name;
        _vaultSymbol = params.symbol;
        mode = params.mode;
        performanceFeeBps = params.performanceFeeBps;
        entryFeeBps = params.entryFeeBps;
        closeFeeBps = params.closeFeeBps;
        minLeaderShareBps = params.minLeaderShareBps;
        maxDrawdownBps = params.maxDrawdownBps;
        priceBandBps = params.priceBandBps;
        maxOrderNotionalBps = params.maxOrderNotionalBps;
        lockupSeconds = params.lockupSeconds;
        liquidityBufferBps = params.liquidityBufferBps;
        maxExposureBps = params.maxExposureBps;
        // A strict vault has no API key: it keeps none, so `state().agent` reads zero.
        if (params.mode == TradingMode.Agent) agent = params.initialAgent;
        createdBlock = uint64(block.number);

        feeRouter = platform.feeRouter;
        platformFeeShareBps = platform.platformFeeShareBps;
        builder = platform.builder;
        builderMaxFeeRate = platform.builderMaxFeeRate;
        platformEntryFeePpm = platform.platformEntryFeePpm;
        referralRouter = platform.referralRouter;
        leaderReferrer = platform.leaderReferrer;
        leaderReferrerUntil = platform.leaderReferrerUntil;
        referralEntryShareBps = platform.referralEntryShareBps;
        referralPerfShareBps = platform.referralPerfShareBps;
        referralTradeShareBps = platform.referralTradeShareBps;

        // A strict vault starts as a draft: its leader may list more markets (`listMarkets`) until `start`.
        if (params.mode == TradingMode.Strict) _addMarkets(params.markets);
        _perpDexes.push(HLConstants.DEFAULT_PERP_DEX);
        _isPerpDex[HLConstants.DEFAULT_PERP_DEX] = true;

        _mint(DEAD_ADDRESS, DEAD_SHARES);
        _mint(leader_, Math.mulDiv(seed, PRICE_SCALE, INITIAL_PRICE) - DEAD_SHARES);
        _addHolder(leader_);

        checkpointPrice = INITIAL_PRICE;
        peakPrice = INITIAL_PRICE;
        checkpointAt = block.timestamp;

        // The whole seed goes to the vault's perp account: its first credit creates the HyperCore account (HyperCore
        // keeps 1 USDC for that) and the rest is margin the leader trades from the start. CoreWriter works from the
        // next block.
        CoreWriterLib.bridgeUsdcToCoreFor(address(this), seed, HLConstants.DEFAULT_PERP_DEX);
        if (msg.value > 0) _bridgeHypeForGas(msg.value);
        (pendingToCore, pendingToCoreBlock) = (seed, block.number);
        // The seed counts in flight only in this block: activation reads the account itself and waits for it (R4).
        pendingCoreBase = type(int128).min;
    }

    /*//////////////////////////////////////////////////////////////
                       Deposits and withdrawals
    //////////////////////////////////////////////////////////////*/

    /// @notice Takes `assets` USDC (first argument, 6 decimals) and mints shares at once at the entry price, less the
    ///         leader's entry fee (kept by the vault) and the platform's entry fee (sent to the FeeRouter). The entry
    ///         price values held perps at the side worse for the depositor (`quotePrices`). The USDC first pays waiting
    ///         withdrawals, then goes to the perp account as margin, except `liquidityBufferBps` of the NAV kept on
    ///         HyperEVM. The new shares are locked for `lockupSeconds`, and for the platform's `coreCreditBlocks` in
    ///         any case. Flow: ARCHITECTURE.md, "2. Deposit".
    /// @dev Reverts `Slippage` above `maxPrice` (second argument, USDC per share, 18 decimals), `BelowMinimum` below
    ///      the platform's `minWithdrawal` (the smallest deposit too), `NotReady` while USDC sent to HyperCore in an
    ///      earlier block does not show there yet, `OracleUnavailable` while a tracked token's oracle cannot be read,
    ///      and `VaultInsolvent` below MIN_DEPOSIT_PRICE (so while the vault is worth nothing at the leaver's side).
    ///      Returns the shares minted.
    function deposit(uint256, uint256) external returns (uint256) {
        _delegate(HOLDERS);
    }

    /// @notice `deposit` with a referral code (third argument: the code's key, as `ReferralRouter.key` gives it; 0 for
    ///         none). If the caller has no active binding (`ReferralRouter.referralOf`), the code's owner becomes their
    ///         referrer in every vault for the router's `referralDuration` and gets the referrer's share of the
    ///         platform's part of the caller's fees (`referralEntryShareBps`, `referralPerfShareBps`); for the router's
    ///         `refereeDiscount` after binding, the caller pays no platform entry fee. Reverts `UnknownReferralCode`
    ///         for a code nobody owns; the caller's own code is ignored.
    function deposit(uint256, uint256, bytes32) external returns (uint256) {
        _delegate(HOLDERS);
    }

    /// @notice `deposit` with an EIP-2612 permit for the USDC instead of a separate approve transaction.
    function depositWithPermit(uint256, uint256, uint256, uint8, bytes32, bytes32) external returns (uint256) {
        _delegate(HOLDERS);
    }

    /// @notice `depositWithPermit` with a referral code (third argument), as `deposit` takes it.
    function depositWithPermit(uint256, uint256, bytes32, uint256, uint8, bytes32, bytes32) external returns (uint256) {
        _delegate(HOLDERS);
    }

    /// @notice Locks `shares` (first argument) of the caller in the withdrawal queue. They stay in the caller's balance
    ///         (`locked`) and in the supply until paid; there is no cancellation. Records are paid in request order, in
    ///         parts, by every call that prices the vault (a deposit, a withdrawal, anyone's `processWithdrawal`), at
    ///         that call's exit price less the platform's close fee and, once a closing round went out for the request,
    ///         the round fee; `performanceFeeBps` of the gain above the caller's `entryPrice` is taken as shares. This
    ///         call pays what the USDC on HyperEVM covers (at most ON_THE_SIDE records before the caller's, 1 when it
    ///         sends a closing round), sends a closing round when one is due and asks HyperCore for the USDC still
    ///         needed. Fees, rounds and payment order: ARCHITECTURE.md, "3. Withdrawal".
    /// @dev `minAssets` (second argument, USDC, 6 decimals) applies only when the request is paid whole in this call
    ///      (`Slippage`). Agent mode: `markets` lists the perps this call's closing round reduces (strictly sorted, at
    ///      most MAX_WITHDRAW_MARKETS, one holding a position while perps are open, else `NothingToClose`); a strict
    ///      vault closes its own active markets and ignores it. Reverts `SharesLocked` during the lock-up,
    ///      `ERC20InsufficientBalance` for more shares than the caller holds free of the queue, `NotReady` within
    ///      `coreCreditBlocks` of the caller's last deposit or while USDC sent to HyperCore does not show yet,
    ///      `BelowMinimum` below the platform's `minWithdrawal` unless it takes every free share, `VaultInsolvent`
    ///      while the vault is worth nothing at the leaver's side, `LeaderShareTooLow` when the leader would hold less
    ///      than the minimum share once the queue is paid, and after a stop (`distribute` pays everyone then). Returns
    ///      the withdrawal id.
    function withdraw(uint256, uint256, uint32[] calldata) external returns (uint256) {
        _delegate(QUEUE);
    }

    /// @notice Pays out to `to` what the USDC contract refused to send the caller earlier (see `PaymentHeld`).
    function claimHeld(address) external {
        _delegate(HOLDERS);
    }

    /// @notice Records the share price for the drawdown check.
    function checkpoint() external {
        _delegate(HOLDERS);
    }

    /*//////////////////////////////////////////////////////////////
                         Forwarded to the modules
    //////////////////////////////////////////////////////////////*/

    /// @notice Pays the queue as far as the USDC on HyperEVM allows; anyone can call it. Pays records in request order
    ///         up to `id` (at most MAX_PER_CALL, ON_THE_SIDE when the call also sends a closing round), sends a closing
    ///         round when the queue is short and none went out within `coreCreditBlocks`, and asks HyperCore for the
    ///         free USDC still needed, which a later call pays out. Does nothing when everything is paid. Rounds:
    ///         ARCHITECTURE.md, "3. Withdrawal".
    /// @dev Strict mode ignores `markets` and closes the active set at most CLOSES_PER_CALL orders per call (a call
    ///      that sends a chunk pays nothing; see `openRound`). Agent mode closes the perps in `markets` (strictly
    ///      sorted, at most MAX_WITHDRAW_MARKETS) and reverts `NothingToClose` when a round is due and none of them
    ///      holds a position while the vault holds perps.
    function processWithdrawal(uint256, uint32[] calldata) external {
        _delegate(QUEUE);
    }

    /// @notice Finishes setup once the HyperCore account exists (from the block after creation): standard account mode,
    ///         the platform builder fee and, in Agent mode, the leader's API wallet; the seed pays HyperCore's account
    ///         fee. Anyone can call it, and the first deposit, order, withdrawal or stop does it by itself; in Agent
    ///         mode the leader calls it to trade before anyone deposits. Reverts `NotStarted` for a strict vault its
    ///         leader has not started (`start`).
    function activate() external {
        _delegate(OPS);
    }

    /// @notice Sends HyperCore the vault's approval of the VaultFactory's current builder fee (`builder`,
    ///         `builderMaxFeeRate`), so a builder set after creation reaches the vault. Anyone can send a new builder
    ///         or a rate no higher than the vault's; a higher rate (at most MAX_BUILDER_FEE_RATE), or resending the
    ///         same approval, is leader only. Does nothing otherwise, or while the factory has no builder.
    /// @dev Builder fees apply only to orders sent through the HyperCore API (the Agent-mode key); a strict vault's
    ///      orders carry no builder.
    function approveBuilder() external {
        _delegate(STOP);
    }

    /// @notice Strict mode, while a draft: lists more markets, each checked as at creation (validator perps HyperCore
    ///         knows, the spot pairs and HIP-3 dexes the VaultFactory allows now; one already listed is skipped), so a
    ///         long list fits several small-block transactions. Leader only. Reverts `AlreadyStarted` once the vault
    ///         started: the list is then fixed.
    function listMarkets(uint32[] calldata) external {
        _delegate(STOP);
    }

    /// @notice Strict mode: the leader starts the draft, fixing the market list for good and activating the vault as
    ///         `activate` does (from the block after creation, once the seed shows on HyperCore). Until then deposits,
    ///         orders and withdrawals revert `NotStarted`. Leader only.
    function start() external {
        _delegate(OPS);
    }

    /// @notice Leader only: moves all idle USDC from HyperEVM to the vault's perp account on HyperCore. Deposits do
    ///         this by themselves; this is for USDC brought back with `withdrawFromCore`.
    function deployToCore() external {
        _delegate(OPS);
    }

    /// @notice Moves `usd` USDC (6 decimals) from the vault's perp account back to HyperEVM. The leader at any time,
    ///         anyone during an emergency; at most once per FUNDS_REQUEST_DELAY, whoever calls.
    function withdrawFromCore(uint64) external {
        _delegate(QUEUE);
    }

    /// @notice Sends the attached HYPE to the vault's HyperCore account, which pays the gas of Core -> EVM transfers.
    function fundCoreGas() external payable {
        _delegate(OPS);
    }

    /// @notice Agent mode, leader only: replaces the leader's API wallet on the vault account.
    /// @dev The private key never touches the chain: the leader passes only the address. An address can be used once;
    ///      after a key is replaced HyperCore prunes its nonces, so a reused address would let old signed actions be
    ///      replayed (`AgentReused`).
    function setAgent(address) external {
        _delegate(OPS);
    }

    /// @notice Strict mode, leader only: lets `trader` (first argument) place and cancel orders and move USDC between
    ///         perp and spot until `expiry` (at most the platform's `maxTraderTtl` ahead); HYPE sent along goes to it
    ///         for gas. It can do nothing else: no withdrawal, no transfer, no setting. While the withdrawal queue is
    ///         owed it may only reduce (`QueueOwed`). The zero address revokes it.
    function setTrader(address, uint64) external payable {
        _delegate(OPS);
    }

    /// @notice Strict mode: places a limit order (a listed perp or spot pair) after checking it against the vault
    ///         rules. The leader or the trading key (`setTrader`). An order that may open a perp position or buy a
    ///         token makes its market active (read by every NAV and close until `prune`); none goes while the withdrawal
    ///         queue needs USDC HyperEVM does not hold (`QueueOwed`: only reduce-only orders and spot sells then). A
    ///         resting order (not IOC)
    ///         needs a client order id; a client id other than 0 is used once (`CloidRequired`). Trading flow:
    ///         ARCHITECTURE.md, "4. Trading".
    /// @dev A market order (IOC) pays the platform's trading fee, which the leader alone pays in their own shares:
    ///      `tunables().platformTradeFeeBps` of its notional (size × limit price, at most the order cap
    ///      `maxOrderNotionalBps` of the NAV, so an unsized reduce-only order pays no more than a sized one) × the
    ///      leader's share of the supply, as shares at the withdrawal price (rounded up) moved to the FeeRouter
    ///      (`PlatformTradeFeePaid`); the leader referrer's `referralTradeShareBps` of them go to theirs while the
    ///      binding lasts (`ReferralSharesPaid`). Nothing leaves the vault and the supply is unchanged. When the
    ///      leader's shares above the minimum leader share cannot cover the fee, an order that may open reverts
    ///      `LeaderStakeTooLow` (`VaultInsolvent` while the vault is worth nothing at the leaver's side) and one that
    ///      only closes (reduce-only, a spot sell) pays nothing. Resting orders (Gtc, Alo) and the vault's own closes
    ///      for withdrawals and the stop pay no fee.
    // Spot orders are banded by the oracle of the perp the factory mapped to the same coin.
    function placeOrder(uint32, bool, uint64, uint64, bool, uint8, uint128) external {
        _delegate(OPS);
    }

    /// @notice Strict mode: cancels an order by its client order id. The leader or the trading key. It also releases a
    ///         resting opening order or buy from the exposure cap and its market's count, but only once the order is
    ///         PRUNE_FLOOR_BLOCKS blocks and CANCEL_RELEASE_SECONDS old; an earlier cancel is sent and the order stays
    ///         counted until a later call (resending is harmless). A counted order is cancelled on the market it was
    ///         placed on, whatever the first argument says.
    function cancelOrder(uint32, uint128) external {
        _delegate(OPS);
    }

    /// @notice Strict mode: anyone takes active market `asset` off the walks once it holds nothing (no perp position; a
    ///         token under 10 USD at its oracle), no resting order on it is counted, and no order or cancel on it is
    ///         newer than `coreCreditBlocks` (at least PRUNE_FLOOR_BLOCKS). A token also waits while any spot buy or a
    ///         sell of it rests. A HIP-3 dex goes with its last market once it holds no position, under 10 USD and no
    ///         recent USDC move. Nothing is pruned while a closing round is partly sent.
    function prune(uint32) external {
        _delegate(STOP);
    }

    /// @notice Strict mode: anyone puts listed market `asset` back in the active set when the vault holds something
    ///         there the walks do not read: a perp position (an order that ran after the prune) or a token balance
    ///         worth at least 10 USD at its oracle. Works after a stop and past MAX_ACTIVE (a token past it only if
    ///         worth at least 1% of the NAV, never past 32 assets walked, else `TooManyOpen`).
    /// @dev Reverts `NotReady` while a deposit HyperCore does not show yet is in flight, `MarketNotAllowed` for an
    ///      unlisted market, and `NothingToClose` if the market is active, flat or dust.
    function reactivate(uint32) external {
        _delegate(STOP);
    }

    /// @notice Moves `usd` USDC (6 decimals) between the vault's perp and spot balances on HyperCore (spot orders pay
    ///         from spot). The leader or, in strict mode, the trading key; not while the withdrawal queue needs USDC
    ///         HyperEVM does not hold (`QueueOwed`: a move ahead of the queue's request in its block would fail it).
    function moveUsdc(uint64, bool) external {
        _delegate(QUEUE);
    }

    /// @notice Strict mode: moves `usd` USDC (6 decimals) from the main perp dex to HIP-3 dex `dex` (`toDex`), or back.
    ///         Only a dex one of the vault's markets is on; a move to it makes the NAV read the dex until `prune`. The
    ///         leader or the trading key; not while the withdrawal queue needs USDC HyperEVM does not hold (`QueueOwed`,
    ///         either way).
    function moveDexUsdc(uint32, uint64, bool) external {
        _delegate(OPS);
    }

    /// @notice Leader only: counts another perp dex (HIP-3) in the NAV (a strict vault: a dex of its markets). Reverts
    ///         `NotReady` while a deposit HyperCore does not show yet is in flight, as do `trackSpot`, `trackCoreVault`
    ///         and `recover`.
    /// @dev Reads the dex once, so one that does not exist reverts here instead of breaking every later NAV read.
    function addPerpDex(uint32) external {
        _delegate(STOP);
    }

    /// @notice Agent mode: the leader stops counting HIP-3 dex `dex` once it holds no position and no USDC.
    function removePerpDex(uint32) external {
        _delegate(STOP);
    }

    /// @notice Leader only: counts a non-USDC spot token in the NAV at the oracle of the same coin's perp. Only pairs
    ///         the factory allows (a strict vault: its listed ones).
    /// @dev `spotIndex` must be the token's own market against USDC: pricing a token by another pair's price would let
    ///      a worthless token count as BTC.
    function trackSpot(uint64, uint64) external {
        _delegate(STOP);
    }

    /// @notice Agent mode: the leader stops counting spot token `token` once the vault holds none of it.
    function untrackSpot(uint64) external {
        _delegate(STOP);
    }

    /// @notice Leader only: counts the vault's equity in a HyperCore vault (e.g. HLP) in the NAV.
    function trackCoreVault(address) external {
        _delegate(STOP);
    }

    /// @notice The leader stops counting HyperCore vault `vault` once the vault's equity in it is zero.
    function untrackCoreVault(address) external {
        _delegate(STOP);
    }

    /// @notice Turns on the emergency stop and, in the same transaction, cancels the resting orders given
    ///         (`cancelAssets[i]`, `cancelOids[i]`: HyperCore order ids) and sends reduce-only IOC closes for every
    ///         position and tracked balance (a strict vault's own markets, an Agent-mode vault's sorted `markets`)
    ///         within EMERGENCY_BAND_START_BPS of oracle and mark. Afterwards only `distribute` pays holders. Flow:
    ///         ARCHITECTURE.md, "5. Emergency stop".
    /// @dev The leader can always call it. Anyone can when withdrawal `overdueId` has waited longer than
    ///      WITHDRAWAL_GRACE and free USDC cannot pay it, or when the share price stays more than `maxDrawdownBps`
    ///      below the last checkpoint (or twice that below the highest): each call records a sighting, and once
    ///      sightings at most PRICE_CONFIRM_DELAY / 4 apart span PRICE_CONFIRM_DELAY the call stops the vault. A
    ///      `maxDrawdownBps` of 100% turns the drawdown case off.
    function triggerEmergency(uint256, uint32[] calldata, uint32[] calldata, uint64[] calldata) external {
        _delegate(STOP);
    }

    /// @notice After a stop anyone closes what is left of every position, as `triggerEmergency` does (a strict vault
    ///         also takes a listed perp outside its active set that holds a position). At most CLOSES_PER_CALL orders
    ///         and 16 markets per call (call again until `NotReady`), each market at most once per
    ///         EMERGENCY_STEP_DELAY, in a band around oracle and mark from EMERGENCY_BAND_START_BPS widening by
    ///         EMERGENCY_BAND_PER_HOUR_BPS an hour to EMERGENCY_PRICE_BAND_BPS. The contract sizes and prices the
    ///         orders, so nobody can buy the positions at a discount.
    function emergencyClose(uint32[] calldata) external {
        _delegate(STOP);
    }

    /// @notice After a stop anyone pays the holders, in rounds, shares in the withdrawal queue as any holder's; shares
    ///         are not burned. Once the last round reached every holder, a new one shares the USDC on HyperEVM nobody
    ///         is owed over all shares (`paidPerShare`): the first waits until nothing above dust (10 USD) is left to
    ///         close (tracked tokens at most 7 days after the stop), later ones need at least 10 USDC. Each call pays
    ///         up to `maxHolders` holders, less the performance fee on their own gain (`DistributionFeePaid`), and asks
    ///         HyperCore for its free USDC, which lands a block later: call again after a call that paid nothing.
    ///         Returns how many holders it paid.
    function distribute(uint256) external returns (uint256) {
        _delegate(HOLDERS);
    }

    /// @notice After a stop anyone sells a quarter of an untracked spot token (one the NAV values at zero) on its book,
    ///         at most once per EMERGENCY_STEP_DELAY per token, within the emergency band under the spot price or under
    ///         the highest spot price seen for it, if higher (lowered 1% at each sale priced under it). It also sells
    ///         a tracked token whose perp oracle cannot be read, stopped or not, and any tracked token a day after the
    ///         stop. What it fetches is the depositors'.
    function sellUntrackedSpot(uint64 token, uint64 spotIndex) external nonReentrant {
        // The checks run in CoreOrders, so the vault does not carry their code (24 KB limit).
        uint256 sold = CoreOrders.sellOffList(
            _trackedSpots,
            _isTrackedSpot,
            emergencyClosedAt,
            untrackedPeakPx,
            token,
            spotIndex,
            emergency ? emergencyAt : 0,
            _emergencyBand()
        );
        emit UntrackedSpotSold(msg.sender, token, sold);
    }

    /// @notice During an emergency anyone can resend the API key revocation (if HyperCore dropped the first), to a
    ///         fresh address each time.
    function revokeAgent() external {
        _delegate(STOP);
    }

    /// @notice During an emergency anyone can cancel resting orders by their HyperCore order id.
    function emergencyCancel(uint32, uint64) external {
        _delegate(STOP);
    }

    /// @notice Anyone brings money an API key moved within the vault's HyperCore account (an untracked HyperCore vault,
    ///         a HIP-3 dex, staking, a sub-account, lending, another account mode) back where the NAV counts it and
    ///         withdrawals can reach it. See CoreRecovery for `kind` and `args`. In Agent mode, money found where only
    ///         the API key can put it stops the vault.
    function recover(uint8, bytes calldata) external {
        _delegate(STOP);
    }

    /*//////////////////////////////////////////////////////////////
                                Views
    //////////////////////////////////////////////////////////////*/

    /// @notice Live net assets A in USDC (6 decimals): USDC on HyperEVM not reserved or owed, plus USDC on its way to
    ///         HyperCore, plus the HyperCore account value at the mark (ARCHITECTURE.md, "One model").
    /// @dev Reverts if any precompile read fails: an unreadable balance is never counted as zero.
    function netAssets() external view returns (int256) {
        return _navAt(_coreValue());
    }

    /// @notice Live share price at the mark, USDC per share with 18 decimals (A over the supply; before activation, the
    ///         price activation sets). The drawdown stop and the performance fee (`entryPrice`) read it.
    function sharePrice() external view returns (uint256) {
        return _livePrice();
    }

    /// @notice What a deposit and a withdrawal would be priced at now, USDC per share with 18 decimals, before the
    ///         entry and performance fees: held perps at the side worse for the one entering (longs at the higher of
    ///         mark and oracle, shorts at the lower) or leaving (the other way round), and, for a withdrawal, without
    ///         the tracked token balances no sale can take. Before activation both are INITIAL_PRICE. The site sets
    ///         `maxPrice` and `minAssets` from it.
    /// @return depositPrice The entry price.
    /// @return withdrawalPrice The exit price; (0, 0) while the vault is worth nothing at the leaver's side, when both
    ///     revert.
    function quotePrices() external view returns (uint256 depositPrice, uint256 withdrawalPrice) {
        VaultMath.Assets memory a = _assetsOf(_read());
        uint256 exit = VaultMath.exitValue(a);
        if (exit == 0) return (0, 0);
        return (_priceOf(VaultMath.entryValue(a), a.supply), _priceOf(exit, a.supply));
    }

    /// @notice Whether the vault is a draft: a strict vault its leader has not started (`start`), which may list more
    ///         markets and takes no deposit yet.
    function draft() external view returns (bool) {
        return mode == TradingMode.Strict && !activated;
    }

    /// @notice Everyone who ever held shares: what `distribute` walks after a stop (`distributeCursor` of them done).
    function holderCount() external view returns (uint256) {
        return _holders.length;
    }

    /// @notice Withdrawal `id` as a struct (the `withdrawals` getter returns its fields one by one).
    function withdrawal(uint256 id) external view returns (Withdrawal memory) {
        return withdrawals[id];
    }

    /// @notice Strict-mode listed markets and what the NAV counts: perp dexes, spot tokens and HyperCore vaults.
    function lists() external view returns (uint32[] memory, uint32[] memory, TrackedSpot[] memory, address[] memory) {
        return (_markets, _perpDexes, _trackedSpots, _coreVaults);
    }

    /// @notice Strict mode: the active perps (in no particular order) and what the vault keeps about market `asset`.
    function activeMarkets(uint32 asset) external view returns (uint32[] memory, AssetState memory) {
        return (_active, _assetState[asset]);
    }

    /// @notice Strict mode: the closing round partly out and how far its calls have walked the active perps and the
    ///         tracked tokens. Anyone's `processWithdrawal` or `withdraw` sends its next chunk; `prune` waits for it.
    /// @return fraction Its fraction of every position (FRACTION_ONE = all; 0: no round out).
    function openRound() external view returns (uint256 fraction, uint32 perpsWalked, uint32 spotsWalked) {
        return (_walk.fraction, _walk.perps, _walk.spots);
    }

    function state() external view returns (VaultState memory) {
        return VaultState({
            leader: leader,
            mode: mode,
            activated: activated,
            emergency: emergency,
            agent: agent,
            totalSupply: totalSupply(),
            checkpointPrice: checkpointPrice,
            checkpointAt: checkpointAt,
            lockedShares: lockedShares,
            idleAssets: idleAssets(),
            nextWithdrawalId: nextWithdrawalId,
            emergencyAt: emergencyAt
        });
    }

    /*//////////////////////////////////////////////////////////////
                               Internal
    //////////////////////////////////////////////////////////////*/

    /// @dev Runs the same calldata in `module` (OpenVaultOps, OpenVaultQueue, OpenVaultStop or OpenVaultHolders) on
    ///      this vault's storage and returns or reverts with its result.
    function _delegate(address module) private {
        assembly ("memory-safe") {
            calldatacopy(0, 0, calldatasize())
            let ok := delegatecall(gas(), module, 0, calldatasize(), 0, 0)
            returndatacopy(0, 0, returndatasize())
            if iszero(ok) { revert(0, returndatasize()) }
            return(0, returndatasize())
        }
    }

    receive() external payable {}
}
