// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {CoreWriterLib} from "@hyper-evm-lib/src/CoreWriterLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {IOpenVaultCore} from "./interfaces/IOpenVault.sol";
import {CoreOrders} from "./libraries/CoreOrders.sol";
import {CoreValuation} from "./libraries/CoreValuation.sol";
import {
    AssetState,
    CloseCost,
    PlatformParams,
    TrackedSpot,
    TradingMode,
    VaultParams,
    VaultState,
    Withdrawal
} from "./types/VaultTypes.sol";

import {OpenVaultBase} from "./OpenVaultBase.sol";

/// @title OpenVault
/// @notice A pooled trading vault whose funds live on its own HyperCore account (same address as this contract).
///         Depositors hold ERC-20 shares. The leader can trade the account but has no way to withdraw it:
///         funds leave HyperCore only through this contract, pro rata to shares.
/// @dev Deployed as an EIP-1167 clone by VaultFactory. Deposits and withdrawals are priced at once at the live share
///      price (NAV read from HyperCore precompiles); a withdrawal closes its share of every position, and each is paid
///      once the USDC is on HyperEVM. Withdrawals and the distribution after a stop are forwarded to OpenVaultQueue,
///      the leader and trading functions to OpenVaultOps, the stop, recovery, `prune`, `reactivate`,
///      `approveBuilder` and the leader's changes to what the NAV counts to OpenVaultStop, and deposits and the distribution after a stop to OpenVaultHolders (all
///      shared by every vault), by DELEGATECALL; their code is there.
contract OpenVault is OpenVaultBase, IOpenVaultCore {
    using SafeERC20 for IERC20;

    /// @notice Shared OpenVaultOps the forwarded functions run in. Immutable in the implementation's code, so every
    ///         clone forwards to the same one.
    address public immutable OPS;

    /// @notice Shared OpenVaultQueue the withdrawal and distribution functions run in.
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

    /// @notice Called once by the factory right after cloning. The factory has already sent `seed` USDC here.
    ///         msg.value is HYPE for the vault's HyperCore gas.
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
        closeSlippageBps = params.closeSlippageBps;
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

        if (params.mode == TradingMode.Strict) {
            for (uint256 i = 0; i < params.markets.length; i++) {
                _addMarket(params.markets[i]);
            }
        }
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

    /// @notice Takes `assets` USDC and mints shares at once at the deposit price, minus the leader's entry fee (which
    ///         stays in the vault); the platform's fee goes to the FeeRouter. The deposit price is the live share price
    ///         with held perps (strict mode) valued at the side worse for the depositor: longs at the higher of mark
    ///         and oracle, shorts at the lower (`quotePrices`). Reverts above `maxPrice` (the second argument, 18
    ///         decimals). The shares are locked for `lockupSeconds`, and for the platform's `coreCreditBlocks` in any
    ///         case. The USDC first pays withdrawals waiting for theirs, then goes to the perp account as margin,
    ///         except `liquidityBufferBps` of the NAV kept on HyperEVM (and all of it within `coreCreditBlocks` of
    ///         USDC leaving HyperCore). Reverts `NotReady` while USDC sent to HyperCore in an earlier block does not
    ///         show there yet; so does `withdraw`.
    function deposit(uint256, uint256) external returns (uint256) {
        _delegate(HOLDERS);
    }

    /// @notice `deposit` with a referral code (third argument, the code's bytes32 key as `ReferralRouter.key` gives
    ///         it; 0 for none): the code's owner becomes the caller's referrer in every vault for the router's
    ///         `referralDuration`, if they have no active binding (`ReferralRouter.referralOf`), and meanwhile gets the
    ///         referrer's share of the platform's part of the caller's fees (`referralEntryShareBps`,
    ///         `referralPerfShareBps`), out of the platform's part; for the router's `refereeDiscount` after the
    ///         binding the caller pays no platform entry fee at all. A code nobody owns reverts `UnknownReferralCode`;
    ///         the caller's own code is ignored.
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

    /// @notice Burns `shares` and fixes the USDC owed at once, at the withdrawal price: the live share price with held
    ///         perps (strict mode) valued at the side worse for the leaver, longs at the lower of mark and oracle,
    ///         shorts at the higher (`quotePrices`). First `performanceFeeBps` of the caller's gain above their entry
    ///         price (`entryPrice`) moves to the leader and the platform as shares, as on Hyperliquid's vaults; the
    ///         rest is burned. Every withdrawal closes its share of every position (a strict vault its own active
    ///         markets, in this call when they are at most CLOSES_PER_CALL, otherwise through `processWithdrawal` and
    ///         `closeFor`; an Agent-mode vault `markets`, the perp markets with positions; slices under the exchange's
    ///         10 USD minimum are skipped and not charged; slices are sized on the shares burned, after the performance
    ///         fee) and pays `closeFeeBps` of the slices it sends, kept by the vault. A strict vault also holds back the
    ///         worst case (`closeSlippageBps` + the platform's taker fee on that notional) and keeps only what its
    ///         round's perp closes and token sales actually cost against their send blocks' mark and oracle, measured
    ///         over all the round's calls (one measurement runs at a time and waits for a quiet account, so its closes
    ///         may wait a few blocks); a round that cannot be measured keeps one fixed estimate, half the worst case and
    ///         at most 5% of the withdrawal, from everyone alike. The rest is owed back as a later withdrawal record
    ///         (`processWithdrawal` settles it; `closeCost` shows the state). An Agent-mode vault charges the taker fee
    ///         instead. Reverts below the platform's `minWithdrawal` (unless it takes all the caller's shares), below
    ///         `minAssets` (the second argument), while the shares are locked or the caller's last deposit is within
    ///         `coreCreditBlocks`, while the vault is worth nothing at the leaver's side (`VaultInsolvent`, as a deposit
    ///         then), or after a stop (`distribute` pays everyone then). Paid in the same call as far as HyperEVM holds
    ///         the USDC (it pays at most 3 queued withdrawals, 1 when it sends its whole round itself); otherwise the
    ///         USDC is asked from HyperCore and `processWithdrawal` (anyone, a block later) pays it, in request order.
    function withdraw(uint256, uint256, uint32[] calldata) external returns (uint256) {
        _delegate(QUEUE);
    }

    /// @notice Pays out to `to` what the USDC contract refused to send the caller earlier (see PaymentHeld).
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

    /// @notice Finishes withdrawal `id` as far as it can; anyone can call it, no signature of the withdrawer's needed.
    ///         First settles what it held back for closing (a refund becomes a new withdrawal record), then pays
    ///         withdrawals in request order up to `id` while HyperEVM holds the USDC (MAX_PER_CALL of them, 3 when the
    ///         call may also go on with a closing round, its own or the one it is redirected to, or settle a
    ///         measurement). A strict vault's closing round that needs more calls, or that waited, goes on (at most
    ///         CLOSES_PER_CALL orders per call, paid or not); while another withdrawal's round holds the closing-cost
    ///         measurement (`measuring`) or is partly sent, the call sends that round's next chunk instead. If USDC is
    ///         still missing it closes what free USDC can no longer cover (a strict vault its own markets, with no list
    ///         needed; an Agent-mode vault `markets`, the perp markets with positions) and asks HyperCore for free USDC
    ///         (never while a measurement runs), which a later call pays out. Does nothing, without an error, if it is
    ///         paid.
    function processWithdrawal(uint256, uint32[] calldata) external {
        _delegate(QUEUE);
    }

    /// @notice Closes withdrawal `id`'s share of the positions (a strict vault's own active markets and tokens, in list
    ///         order, whatever is listed: a call stops at its CLOSES_PER_CALL-th order or after looking at 16 markets;
    ///         an Agent-mode vault's listed ones, as many per call as fit in a block) and of tracked spot and HyperCore
    ///         vault balances; anyone can call it (also once the withdrawal is paid), and the withdrawal has already
    ///         paid for it. Each market is closed once per round, and a call goes on with the round where the last one
    ///         stopped (so does `processWithdrawal`; while another withdrawal's round holds the measurement or is partly
    ///         sent, with that one: one strict round is partly sent at a time). When every one is done and USDC is still
    ///         missing the platform's `closeRetryDelay` after the round's last call, and `coreCreditBlocks` after the
    ///         vault's last close, and its own measurement is settled, the next call starts a new round sized to what is
    ///         missing, with the price band widened by `closeSlippageBps`.
    function closeFor(uint256, uint32[] calldata) external {
        _delegate(QUEUE);
    }

    /// @notice Finishes setup once the HyperCore account exists (from the block after creation): standard account mode,
    ///         the platform builder fee and, in Agent mode, the leader's API wallet; the leader's seed pays HyperCore's
    ///         account fee. The first deposit, order, withdrawal or stop does this by itself, so nobody has to call
    ///         it; in Agent mode the leader calls it to trade with the key before anyone deposits. Anyone can call it.
    function activate() external {
        _delegate(OPS);
    }

    /// @notice Sends HyperCore the vault account's approval of the VaultFactory's current builder fee (its `builder`
    ///         and `builderMaxFeeRate`), so a builder the platform sets after the vault was created reaches it (the
    ///         vault approved the one of its creation at activation). Does nothing while the factory has no builder.
    ///         Anyone can call it when the factory's builder or rate differs from the vault's (`builder`,
    ///         `builderMaxFeeRate`) and the rate is no higher than the vault's; a higher rate (at most the factory's
    ///         MAX_BUILDER_FEE_RATE) only the leader can accept, and the leader can also resend the same approval (a
    ///         failed HyperCore action is silent); otherwise it does nothing. Builder fees apply only to orders sent
    ///         through the HyperCore API (the Agent-mode key); a strict vault's orders carry no builder.
    function approveBuilder() external {
        _delegate(STOP);
    }

    /// @notice Leader moves all idle USDC from HyperEVM to the vault's perp account on HyperCore. Deposits do this by
    ///         themselves; this is for USDC the leader brought back with withdrawFromCore.
    function deployToCore() external {
        _delegate(OPS);
    }

    /// @notice Moves USDC from the vault's perp account back to HyperEVM. Leader any time; anyone in an emergency.
    function withdrawFromCore(uint64) external {
        _delegate(OPS);
    }

    /// @notice Sends HYPE to the vault's HyperCore account. Core -> EVM transfers pay gas in HYPE from that balance.
    function fundCoreGas() external payable {
        _delegate(OPS);
    }

    /// @notice Agent mode: replaces the leader's API wallet on the vault account.
    /// @dev The private key never touches the chain; the leader generates it and passes only the address. An
    ///      address can be used once: after a key is replaced HyperCore prunes its nonces, so a reused address
    ///      would let old signed actions be replayed.
    function setAgent(address) external {
        _delegate(OPS);
    }

    /// @notice Strict mode: lets `trader` (the first argument) place and cancel orders and move USDC between perp and
    ///         spot until `expiry` (at most the platform's `maxTraderTtl` ahead), so the site trades without a wallet
    ///         prompt per order; HYPE sent along goes to it for gas. It can do nothing else: no withdrawal, no transfer,
    ///         no setting. The zero address revokes it. Leader only.
    function setTrader(address, uint64) external payable {
        _delegate(OPS);
    }

    /// @notice Strict mode: places a limit order (perp, or an allowed spot pair) after checking it against the vault
    ///         rules. The leader or the trading key (`setTrader`). An order that may open a perp position or buy a token
    ///         makes its market active (read by every NAV, mark check and close until `prune`); a resting one
    ///         (not IOC) needs a client order id of its own, by which `cancelOrder` releases it. A client id (not 0)
    ///         is used once: an order naming one used before reverts `CloidRequired` (`cloidPlaced`). A market order
    ///         (tif Ioc) pays the platform's trading fee, which the leader pays alone, in their own shares: the
    ///         factory's `tunables().platformTradeFeeBps` of its notional (size × limit price, at most the order cap
    ///         `maxOrderNotionalBps` of the NAV, so a reduce-only order, which is not sized, pays no more than a sized
    ///         one) × the leader's share of the vault (their shares / supply), as shares at the withdrawal price
    ///         (`quotePrices`; rounded up), moved from the leader to the platform's FeeRouter in the same call
    ///         (`PlatformTradeFeePaid`); the leader referrer's `referralTradeShareBps` of them go to theirs while their
    ///         binding lasts (`ReferralSharesPaid`). Nothing leaves the vault and the supply does not change, so the
    ///         other holders' share price does not move. An order that may open reverts `LeaderStakeTooLow` when the
    ///         leader's shares above the vault's minimum leader share cannot cover the fee (and `VaultInsolvent` while
    ///         the vault is worth nothing at the leaver's side); one that only closes (reduce-only, a spot sell) then
    ///         pays nothing. Resting orders (Gtc, Alo) and the vault's own closes for withdrawals and the stop pay
    ///         none.
    // Spot orders are banded by the oracle of the perp the factory mapped to the same coin.
    function placeOrder(uint32, bool, uint64, uint64, bool, uint8, uint128) external {
        _delegate(OPS);
    }

    /// @notice Strict mode: cancels an order by its client order id. The leader or the trading key. It also releases a
    ///         resting opening order or buy from the exposure cap and from its market's count, so cancel one that has
    ///         filled to free its room, but only once the order is PRUNE_FLOOR_BLOCKS blocks and
    ///         CANCEL_RELEASE_SECONDS old: an earlier cancel is sent to HyperCore and the order stays counted until
    ///         a later call (resending the cancel is harmless). A counted order is cancelled on the market it was
    ///         placed on, whatever the first argument says.
    function cancelOrder(uint32, uint128) external {
        _delegate(OPS);
    }

    /// @notice Strict mode: anyone takes active market `asset` off the walks once it holds nothing (a perp with no
    ///         position, a token worth less than 10 USD at its oracle), no resting order on it is counted and no order
    ///         or cancel on it is newer than the platform's `coreCreditBlocks`, and never newer than
    ///         PRUNE_FLOOR_BLOCKS; a token also only while no spot buy of any token rests (no USDC on hold) and no
    ///         sell of it rests (none of it on hold); for a HIP-3 market, also its dex
    ///         once no perp of it is active, it holds no position and less than 10 USD, and no USDC move to or from it
    ///         is that recent. Neither a token nor a HIP-3 dex is pruned while a closing-cost measurement runs (the
    ///         measurement reads them), and no market while a closing round is partly sent (its calls go on by list
    ///         position; anyone can send its rest with `closeFor`).
    function prune(uint32) external {
        _delegate(STOP);
    }

    /// @notice Strict mode: anyone puts listed market `asset` back in the active set when the vault holds something in
    ///         it that the walks do not read: a perp position (an order HyperCore ran after the market was pruned), or
    ///         a token balance worth at least 10 USD at its oracle (a buy that filled after a prune, or tokens sent to
    ///         the account), so the NAV, withdrawals, the stop and the worse-side pricing see it again. Works after a
    ///         stop and past MAX_ACTIVE (a token past MAX_ACTIVE only if worth at least 1% of the NAV, otherwise
    ///         `TooManyOpen`: anyone can send tokens); waits (`NotReady`) while a closing-cost measurement runs (except
    ///         after a stop) and while a deposit HyperCore does not show yet is in flight. Reverts `MarketNotAllowed`
    ///         for an unlisted market, `NothingToClose` if it is active, flat or dust.
    function reactivate(uint32) external {
        _delegate(STOP);
    }

    /// @notice Moves USDC between the vault's perp and spot balances on HyperCore (spot orders pay from spot). The
    ///         leader or, in strict mode, the trading key.
    function moveUsdc(uint64, bool) external {
        _delegate(OPS);
    }

    /// @notice Strict mode: moves `usd` USDC (6 decimals) from the main perp dex to HIP-3 dex `dex` (`toDex`), or back.
    ///         Only a dex one of the vault's markets is on, so only one the platform allowed; a move to it makes the
    ///         NAV read the dex (until `prune`). The leader or the trading key.
    function moveDexUsdc(uint32, uint64, bool) external {
        _delegate(OPS);
    }

    /// @notice Counts another perp dex (HIP-3) in the NAV (a strict vault: a dex of its markets). Leader only. Waits
    ///         (`NotReady`) while a deposit HyperCore does not show yet is in flight or a closing cost is measured, as
    ///         do `trackSpot`, `trackCoreVault` and `recover`.
    /// @dev Reads the dex once, so one that does not exist reverts here instead of breaking every later NAV read.
    function addPerpDex(uint32) external {
        _delegate(STOP);
    }

    /// @notice Agent mode: the leader stops counting HIP-3 dex `dex` once it holds no position and no USDC.
    function removePerpDex(uint32) external {
        _delegate(STOP);
    }

    /// @notice Counts a non-USDC spot token in the NAV at the oracle of the same coin's perp.
    ///         Only pairs the factory allows (a strict vault: its listed ones). Leader only.
    /// @dev `spotIndex` must be the token's own market against USDC: pricing a token by another pair's price would
    ///      let a worthless token count as BTC.
    function trackSpot(uint64, uint64) external {
        _delegate(STOP);
    }

    /// @notice Agent mode: the leader stops counting spot token `token` once the vault holds none of it.
    function untrackSpot(uint64) external {
        _delegate(STOP);
    }

    /// @notice Counts the vault's equity in a HyperCore vault (e.g. HLP) in the NAV. Leader only.
    function trackCoreVault(address) external {
        _delegate(STOP);
    }

    /// @notice The leader stops counting HyperCore vault `vault` once the vault's equity in it is zero.
    function untrackCoreVault(address) external {
        _delegate(STOP);
    }

    /// @notice Turns on the emergency stop and, in the same transaction, cancels the resting orders given
    ///         (`cancelAssets[i]`, `cancelOids[i]`, HyperCore order ids from the Hyperliquid API) and sends reduce-only
    ///         IOC closes for all of every position: a strict vault's own markets, an Agent-mode vault's `markets`
    ///         (sorted), tracked spot and HyperCore vault balances, within EMERGENCY_BAND_START_BPS of oracle and
    ///         mark. The leader can always call it. Anyone can call it when withdrawal `overdueId` tried to close,
    ///         has waited longer than WITHDRAWAL_GRACE and free USDC cannot pay it, or when the share price stays more
    ///         than `maxDrawdownBps` below the last checkpoint (or twice that below the highest checkpoint): each call
    ///         records a sighting, and once sightings no more than PRICE_CONFIRM_DELAY / 4 apart span
    ///         PRICE_CONFIRM_DELAY the call stops the vault. A `maxDrawdownBps` of 100% turns the drawdown case off.
    ///         `recover` stops it too (Agent mode). After a stop nobody withdraws one by one: `distribute` pays every
    ///         holder the same amount per share, in rounds.
    function triggerEmergency(uint256, uint32[] calldata, uint32[] calldata, uint64[] calldata) external {
        _delegate(STOP);
    }

    /// @notice After a stop anyone closes what is left of every position (as `triggerEmergency` does; listed markets
    ///         sorted, a strict vault's own active ones, at most CLOSES_PER_CALL orders and 16 markets looked at per
    ///         call, so call it again until it reverts
    ///         `NotReady`; a strict vault also takes any listed perp named that holds a position outside its active
    ///         set, as `reactivate` does), at most once per EMERGENCY_STEP_DELAY per market, at no worse than a
    ///         band around the oracle and mark that starts at EMERGENCY_BAND_START_BPS and widens by
    ///         EMERGENCY_BAND_PER_HOUR_BPS an hour up to EMERGENCY_PRICE_BAND_BPS. The contract sizes and prices the
    ///         orders, so nobody can sell the vault's positions into their own order at a discount.
    function emergencyClose(uint32[] calldata) external {
        _delegate(STOP);
    }

    /// @notice After a stop anyone pays the holders, in rounds. First it settles up to 3 closing costs withdrawals
    ///         still hold back (in request order; the stop spoiled their windows, so each keeps the fixed estimate, or
    ///         nothing if its round sent nothing) and the refunds join the queue, so `distribute` calls alone resolve
    ///         every hold. Withdrawals requested before the stop are paid first at their fixed amounts (the first
    ///         unpaid one takes what there is); a call that settled or paid any of these does not revert even while
    ///         positions are still open before the first round (it returns 0 instead of `PositionsOpen`). Once the last
    ///         round has reached every holder, a call asks HyperCore for its free USDC and starts a new round with the
    ///         USDC on HyperEVM nobody is owed, shared over all shares (`paidPerShare`); the first round waits until
    ///         nothing above dust (10 USD) is left to close, later ones need at least 10 USDC. Each call pays up to
    ///         `maxHolders` holders their part of every round so far, less the performance fee on their own gain (paid
    ///         to the leader and the platform). Shares are not burned. USDC asked for lands a block later, so call
    ///         again after a call that paid nothing.
    function distribute(uint256) external returns (uint256) {
        _delegate(HOLDERS);
    }

    /// @notice After a stop, anyone sells a quarter of an untracked spot token (one the NAV values at zero) on its
    ///         book, at most once per EMERGENCY_STEP_DELAY per token, within the emergency price band under the spot
    ///         price, or under the highest spot price seen for it if that is higher, so a book pushed down for a
    ///         moment cannot buy it cheap. Whatever it fetches is a gain for the depositors. It also sells a tracked
    ///         token whose perp oracle cannot be read (the NAV counts it at zero and the closes, which price it by that
    ///         oracle, cannot sell it), stopped or not, and any tracked token a day after the stop.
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

    /// @notice During an emergency anyone can send the API key revocation again (if HyperCore dropped the first), to a
    ///         fresh address each time.
    function revokeAgent() external {
        _delegate(STOP);
    }

    /// @notice During an emergency anyone can cancel resting orders by their HyperCore order id.
    function emergencyCancel(uint32, uint64) external {
        _delegate(STOP);
    }

    /// @notice Anyone can bring money an API key moved within the vault's HyperCore account (an untracked Hyperliquid
    ///         vault, a HIP-3 dex, staking, a sub-account, lending, another account mode) back where the NAV counts
    ///         it and withdrawals can reach it. See CoreRecovery for `kind` and `args`. In
    ///         Agent mode, money found where only the API key can put it stops the vault.
    function recover(uint8, bytes calldata) external {
        _delegate(STOP);
    }

    /*//////////////////////////////////////////////////////////////
                                Views
    //////////////////////////////////////////////////////////////*/

    /// @notice Live net assets in USDC units: HyperEVM USDC not owed to anyone plus the HyperCore account value.
    /// @dev Reverts if any precompile read fails: an unreadable balance is never counted as zero.
    function netAssets() external view returns (int256) {
        return _netAssets();
    }

    /// @notice Live share price, USDC per share with 18 decimals. A holder's withdrawal pays the performance fee on
    ///         their own gain from it (`entryPrice`).
    function sharePrice() external view returns (uint256) {
        return _livePrice();
    }

    /// @notice What a deposit and a withdrawal would be priced at now (USDC per share, 18 decimals; 0 if nothing is
    ///         left, or while the vault is worth nothing at the leaver's side, when both revert), before the entry and
    ///         performance fees: the live share price with held perps valued at the side
    ///         worse for the person entering (longs at the higher of mark and oracle, shorts at the lower) or leaving
    ///         (the other way round), for a deposit the closing costs held back from withdrawals counted, and for a
    ///         withdrawal the tracked token balances no sale can take (whole lots under the exchange's 10 USD
    ///         minimum, the sub-lot rest) left out. The site sets `maxPrice` and `minAssets` from it; `sharePrice`
    ///         (at the mark) is what the drawdown stop reads.
    function quotePrices() external view returns (uint256 depositPrice, uint256 withdrawalPrice) {
        int256 nav = _netAssets();
        if (nav <= 0) return (0, 0);
        uint256 supply = totalSupply();
        (uint256 up, uint256 down) = CoreValuation.quoteSkew(_active, _trackedSpots);
        // Neither side trades while the vault is worth nothing at the side worse for a leaver (both revert).
        if (uint256(nav) <= down) return (0, 0);
        depositPrice = Math.mulDiv(uint256(nav) + totalHeld + up, PRICE_SCALE, supply);
        withdrawalPrice = Math.mulDiv(uint256(nav) - down, PRICE_SCALE, supply);
    }

    /// @notice Everyone who ever held shares: what `distribute` goes through after a stop (`distributeCursor` of them
    ///         done).
    function holderCount() external view returns (uint256) {
        return _holders.length;
    }

    /// @notice Withdrawal `id` as a struct (the `withdrawals` getter returns its fields one by one).
    function withdrawal(uint256 id) external view returns (Withdrawal memory) {
        return withdrawals[id];
    }

    /// @notice Strict mode: what withdrawal `id` holds back for its closes until measured (`held`, USDC; 0: nothing
    ///         held, or settled: see CloseCostSettled for the refund record), what an unmeasured round keeps (`keep`),
    ///         and its state in `sentBlock`: 2^64-2 waits to go out (its first call takes the measurement once the
    ///         account is quiet), 2^64-3 is going out call by call, 2^64-1 cannot be measured (keeps `keep`), any other
    ///         value the block its last call went out (measured from the next block, within `coreCreditBlocks`).
    ///         `vault.measuring()` tells whose round holds the measurement.
    function closeCost(uint256 id) external view returns (CloseCost memory) {
        return _closeCost[id];
    }

    /// @notice Strict mode: id + 1 of the withdrawal whose closing round holds the closing-cost measurement (0: none).
    ///         While it does, no funds request or deposit goes to HyperCore and other rounds wait; any
    ///         `processWithdrawal` or `closeFor` call sends its next chunk.
    function measuring() external view returns (uint256) {
        return _measuring;
    }

    /// @notice Strict-mode listed markets and what the NAV counts: perp dexes, spot tokens and HyperCore vaults.
    function lists() external view returns (uint32[] memory, uint32[] memory, TrackedSpot[] memory, address[] memory) {
        return (_markets, _perpDexes, _trackedSpots, _coreVaults);
    }

    /// @notice Strict mode: the active perps (in no particular order) and what the vault keeps about market `asset`.
    function activeMarkets(uint32 asset) external view returns (uint32[] memory, AssetState memory) {
        return (_active, _assetState[asset]);
    }

    /// @notice The last closing round of withdrawal `id` that closed market `asset` (spot tokens as 10000 + spot
    ///         index; 0: none), and whether its current round has gone out in full (no more calls needed for it). A
    ///         strict vault keeps no mark per market: for an active market the current round once it is out or its
    ///         calls have walked the market, otherwise the round before.
    function closedInRound(uint256 id, uint32 asset) external view returns (uint32, bool) {
        uint32 round = withdrawals[id].round;
        bool out = _restClosedInRound[id] == round;
        if (mode == TradingMode.Agent) return (_closedInRound[id][asset], out);
        bool walked = out ? _assetState[asset].active : CoreOrders.walked(_active, _trackedSpots, _walk, id, asset);
        return (walked ? round : (round == 0 ? 0 : round - 1), out);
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
            totalOwed: totalOwed,
            idleAssets: idleAssets(),
            nextWithdrawalId: nextWithdrawalId,
            emergencyAt: emergencyAt
        });
    }

    /*//////////////////////////////////////////////////////////////
                               Internal
    //////////////////////////////////////////////////////////////*/

    /// @dev Runs the same calldata in `module` (OpenVaultOps, OpenVaultQueue or OpenVaultStop) on this vault's storage
    ///      and returns or reverts with its result.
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
