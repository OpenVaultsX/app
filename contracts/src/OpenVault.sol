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
///         Depositors hold ERC-20 shares. The leader can trade the account but has no way to withdraw it:
///         funds leave HyperCore only through this contract, pro rata to shares.
/// @dev Deployed as an EIP-1167 clone by VaultFactory. Deposits and withdrawals are priced at once from one asset
///      function read from HyperCore precompiles (ARCHITECTURE.md, "One model"; the formulas in VaultMath); a
///      withdrawal closes its share of every position once, at the band its owner chose, and is paid once the USDC is
///      on HyperEVM. Withdrawals are forwarded to OpenVaultQueue, the leader and trading functions to OpenVaultOps,
///      the stop, recovery, `prune`, `reactivate`, `approveBuilder` and the leader's changes to what the NAV counts
///      to OpenVaultStop, and deposits and the distribution after a stop to OpenVaultHolders (all shared by every
///      vault), by DELEGATECALL; their code is there.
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

    /// @notice Takes `assets` USDC and mints shares at once at the entry price, minus the leader's entry fee (which
    ///         stays in the vault); the platform's fee goes to the FeeRouter. The entry price is the share price with
    ///         held perps (strict mode) valued at the side worse for the depositor: longs at the higher of mark and
    ///         oracle, shorts at the lower (`quotePrices`). Reverts above `maxPrice` (the second argument, 18
    ///         decimals), below the platform's `minWithdrawal` (the smallest deposit too), and `NotReady` while USDC
    ///         sent to HyperCore in an earlier block does not show there yet (so does `withdraw`). The shares are
    ///         locked for `lockupSeconds`, and for the platform's `coreCreditBlocks` in any case. The USDC first pays
    ///         withdrawals waiting for theirs, then goes to the perp account as margin, except `liquidityBufferBps` of
    ///         the NAV kept on HyperEVM, and all of it while USDC sent earlier may still be on its way (one send at a
    ///         time, at most once per credit window) or within `coreCreditBlocks` of USDC leaving HyperCore.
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

    /// @notice Locks `shares` of the caller in the withdrawal queue (ERC-7540-style, paid at fulfilment): they stay in
    ///         the caller's balance (`locked`) and in the supply, cannot be withdrawn again, and are paid in request
    ///         order, as many as the USDC on HyperEVM covers in each call that prices the vault (a deposit, a
    ///         withdrawal, anyone's `processWithdrawal`), at that call's exit price (held perps valued at the side
    ///         worse for a leaver, longs at the lower of mark and oracle, shorts at the higher, without the tracked
    ///         token value no sale can take; `quotePrices`), less the platform's close fee: `closeFeeBps` of the paid
    ///         shares' part of the positions and tracked balances at the payment, at most the payout, sent to the
    ///         FeeRouter (nothing with no positions), and, once a closing round went out for the request (in its own
    ///         call or later), the round fee: the platform's `takerFeeBps` on the paid part's slice of the
    ///         positions, for the part of the supply not in the queue, kept by the vault for the holders (what they
    ///         bear of the rounds' fees for the leaver; nothing when the cash was there without a round). What the
    ///         closing rounds' fills cost or earn is the account's,
    ///         every holder's pro rata, the queued shares' included. Of the shares paid, `performanceFeeBps` of the gain
    ///         above the caller's entry price (`entryPrice`) goes to the leader and the platform as shares, as on
    ///         Hyperliquid's vaults; the rest are burned and their worth sent (`WithdrawalPaid`). Nothing is fixed at
    ///         the request: a move of the vault while shares wait is theirs as any holder's; no cancellation. An
    ///         Agent-mode vault takes `markets`, the perp markets the closing round this call sends reduces (sorted,
    ///         at most MAX_WITHDRAW_MARKETS, holding a position while perps are open; later rounds take their list
    ///         from the `processWithdrawal` that sends them); a strict vault closes its own active markets. This call
    ///         pays the queue as far as HyperEVM holds the USDC (at most 3 records before the caller's, 1 when it
    ///         sends a closing round); `minAssets` (the second argument) applies when the request is paid whole in it
    ///         (`Slippage`), what waits is paid at the price of the moment it is paid. Otherwise the call sends a
    ///         closing round when one is due (see `processWithdrawal`), asks HyperCore for the USDC and anyone's
    ///         `processWithdrawal` (a block later) pays. Reverts below the platform's `minWithdrawal` (unless it takes
    ///         all the caller's free shares), for more shares than the caller holds free of the queue, while the
    ///         shares are locked up or the caller's last deposit is within `coreCreditBlocks` (`NotReady`), while the
    ///         vault is worth nothing at the leaver's side (`VaultInsolvent`, as a deposit then), when the leader
    ///         would hold less than the minimum share once the queue is paid, or after a stop (`distribute` pays
    ///         everyone then, the shares in the queue as any holder's).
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

    /// @notice Pays the queue as far as it can; anyone can call it, no signature of the withdrawer's needed. It prices
    ///         the vault and pays records in request order up to `id` while HyperEVM holds the USDC (MAX_PER_CALL of
    ///         them, 3 when the call also sends a closing round; the head as many shares as the cash covers at this
    ///         call's unit price, see `withdraw`); when the queue needs more than the free USDC it sends a closing
    ///         round (unless one went out within `coreCreditBlocks`: its orders are landing): reduce-only IOCs for the
    ///         fraction of every position and balance that the need beyond the free USDC is of what closing
    ///         everything would free (the HyperCore account's value less its free USDC), each within its market's
    ///         closing band, a strict vault's active set at most CLOSES_PER_CALL orders per call (the next call goes
    ///         on with the rest; a strict call that sends a chunk pays nothing, the two do not fit a small block
    ///         together, and sizes the round on the need at the last pricing, `queueNeed`), an Agent-mode vault's
    ///         perps in `markets`, the caller's list (sorted, at most MAX_WITHDRAW_MARKETS perps; the site lists every
    ///         open position; `NothingToClose` when the round is due and none of them holds a position while the
    ///         vault holds perps; a strict vault ignores it); and it asks HyperCore for the free USDC the queue
    ///         still needs, which a later call pays out. Does nothing, without an error, if everything is paid.
    function processWithdrawal(uint256, uint32[] calldata) external {
        _delegate(QUEUE);
    }

    /// @notice Finishes setup once the HyperCore account exists (from the block after creation): standard account mode,
    ///         the platform builder fee and, in Agent mode, the leader's API wallet; the leader's seed pays HyperCore's
    ///         account fee. The first deposit, order, withdrawal or stop does this by itself, so nobody has to call
    ///         it; in Agent mode the leader calls it to trade with the key before anyone deposits. Anyone can call it.
    ///         A strict vault activates only by its leader's `start` (`NotStarted` here before).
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

    /// @notice Strict mode, while a draft (created, not started): lists more markets, each as the creation lists
    ///         them (validator perps HyperCore knows, the spot pairs and HIP-3 dexes the VaultFactory allows now; one
    ///         already listed is skipped), so a long list goes in several transactions that each fit a small block.
    ///         Leader only. Reverts `AlreadyStarted` once the vault started: its list is then fixed for good.
    function listMarkets(uint32[] calldata) external {
        _delegate(STOP);
    }

    /// @notice Strict mode: the leader starts the draft. It fixes the market list for good (no `listMarkets` ever
    ///         after) and activates the vault as `activate` does for an Agent-mode one (from the block after creation,
    ///         once the seed shows on HyperCore); deposits, orders and withdrawals work from then on. Until then they
    ///         revert `NotStarted`, and nobody else can activate the vault. Leader only.
    function start() external {
        _delegate(OPS);
    }

    /// @notice Leader moves all idle USDC from HyperEVM to the vault's perp account on HyperCore. Deposits do this by
    ///         themselves; this is for USDC the leader brought back with withdrawFromCore.
    function deployToCore() external {
        _delegate(OPS);
    }

    /// @notice Moves USDC from the vault's perp account back to HyperEVM. Leader any time; anyone in an emergency.
    function withdrawFromCore(uint64) external {
        _delegate(QUEUE);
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
    ///         sell of it rests (none of it on hold); for a HIP-3 market, also its dex once no perp of it is active, it
    ///         holds no position and less than 10 USD, and no USDC move to or from it is that recent. No market is
    ///         pruned while a closing round is partly sent (its calls go on by list position; anyone can send its
    ///         rest with `processWithdrawal`).
    function prune(uint32) external {
        _delegate(STOP);
    }

    /// @notice Strict mode: anyone puts listed market `asset` back in the active set when the vault holds something in
    ///         it that the walks do not read: a perp position (an order HyperCore ran after the market was pruned), or
    ///         a token balance worth at least 10 USD at its oracle (a buy that filled after a prune, or tokens sent to
    ///         the account), so the NAV, withdrawals, the stop and the worse-side pricing see it again. Works after a
    ///         stop and past MAX_ACTIVE (a token past MAX_ACTIVE only if worth at least 1% of the NAV, and never past
    ///         32 assets walked, otherwise `TooManyOpen`: anyone can send tokens); waits (`NotReady`) while a deposit HyperCore does not show yet
    ///         is in flight. Reverts `MarketNotAllowed`
    ///         for an unlisted market, `NothingToClose` if it is active, flat or dust.
    function reactivate(uint32) external {
        _delegate(STOP);
    }

    /// @notice Moves USDC between the vault's perp and spot balances on HyperCore (spot orders pay from spot). The
    ///         leader or, in strict mode, the trading key.
    function moveUsdc(uint64, bool) external {
        _delegate(QUEUE);
    }

    /// @notice Strict mode: moves `usd` USDC (6 decimals) from the main perp dex to HIP-3 dex `dex` (`toDex`), or back.
    ///         Only a dex one of the vault's markets is on, so only one the platform allowed; a move to it makes the
    ///         NAV read the dex (until `prune`). The leader or the trading key.
    function moveDexUsdc(uint32, uint64, bool) external {
        _delegate(OPS);
    }

    /// @notice Counts another perp dex (HIP-3) in the NAV (a strict vault: a dex of its markets). Leader only. Waits
    ///         (`NotReady`) while a deposit HyperCore does not show yet is in flight, as do `trackSpot`,
    ///         `trackCoreVault` and `recover`.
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
    ///         mark. The leader can always call it. Anyone can call it when withdrawal `overdueId` has waited longer
    ///         than WITHDRAWAL_GRACE unpaid and free USDC cannot pay it, or when the share price stays more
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

    /// @notice After a stop anyone pays the holders, in rounds. First it pays the withdrawals requested before the stop
    ///         at their fixed amounts, in request order (the first unpaid one takes what there is); a call that paid
    ///         any does not revert even while positions are still open before the first round (it returns 0 instead
    ///         of `PositionsOpen`). Every call asks HyperCore for its free USDC. Once the last round has reached every
    ///         holder, a call starts a new round with the USDC on HyperEVM nobody is owed, shared over all shares
    ///         (`paidPerShare`); the first round waits until nothing above dust (10 USD) is left to close, later ones
    ///         need at least 10 USDC. Each call pays up to `maxHolders` holders their part of every round so far, less
    ///         the performance fee on their own gain (paid to the leader and the platform, `DistributionFeePaid`).
    ///         Shares are not burned. USDC asked for lands a block later, so call again after a call that paid
    ///         nothing.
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

    /// @notice Live net assets in USDC units: A = USDC on HyperEVM not reserved or owed, plus USDC on its way to
    ///         HyperCore, plus the HyperCore account value at the mark (ARCHITECTURE.md, "One model").
    /// @dev Reverts if any precompile read fails: an unreadable balance is never counted as zero.
    function netAssets() external view returns (int256) {
        return _navAt(_coreValue());
    }

    /// @notice Live share price, USDC per share with 18 decimals (A over the supply; before activation the price
    ///         activation sets). A holder's withdrawal pays the performance fee on their own gain from it
    ///         (`entryPrice`).
    function sharePrice() external view returns (uint256) {
        return _livePrice();
    }

    /// @notice What a deposit and a withdrawal would be priced at now (USDC per share, 18 decimals; (0, 0) while the
    ///         vault is worth nothing at the leaver's side, when both revert), before the entry and performance fees:
    ///         the share price with held perps valued at the side worse for the person entering (longs at the higher
    ///         of mark and oracle, shorts at the lower) or leaving (the other way round), and for a withdrawal the
    ///         tracked token balances no sale can take (whole lots under the exchange's 10 USD minimum, the sub-lot
    ///         rest) left out: the entry and exit sides of the one asset function. Before activation both are the
    ///         price activation sets (INITIAL_PRICE), as `sharePrice` and the first deposit. The site sets `maxPrice`
    ///         and `minAssets` from it; `sharePrice` (at the mark) is what the drawdown stop reads.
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

    /// @notice Everyone who ever held shares: what `distribute` goes through after a stop (`distributeCursor` of them
    ///         done).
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

    /// @notice Strict mode: the closing round partly out (its fraction of every position, FRACTION_ONE = all; 0:
    ///         none) and how far its calls have walked the active perps and the tracked tokens. Anyone's
    ///         `processWithdrawal` or `withdraw` sends its next chunk; `prune` waits for it.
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
