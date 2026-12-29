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

import {IOpenVault, IOpenVaultCore, IPlatformTunables, ISpotAllowlist} from "./interfaces/IOpenVault.sol";
import {IReferralRouter} from "./interfaces/IReferralRouter.sol";
import {CoreOrders} from "./libraries/CoreOrders.sol";
import {CoreValuation} from "./libraries/CoreValuation.sol";
import "./types/Constants.sol" as Constants;
import {
    AssetState,
    CloidPlaced,
    CloseCost,
    FeeKind,
    PlatformTunables,
    RoundWalk,
    TrackedSpot,
    TradingMode,
    Withdrawal
} from "./types/VaultTypes.sol";

/// @title OpenVaultBase
/// @notice Storage, constants and helpers shared by OpenVault, OpenVaultQueue, OpenVaultOps and OpenVaultStop. All four
///         inherit it unchanged and declare no storage of their own, so the modules' code runs on the vault's storage
///         through DELEGATECALL. Storage is append-only: a new variable goes after the last one.
abstract contract OpenVaultBase is IOpenVault, ERC20, Initializable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @dev Basis points: 10,000 = 100%.
    uint256 public constant BPS = Constants.BPS;
    /// @dev Millionths: 1,000,000 = 100% (the platform entry fee's unit).
    uint256 public constant PPM = Constants.PPM;
    /// @dev Share price = USDC per whole share with 18 decimals: assets (6 dec) * PRICE_SCALE / shares (18 dec).
    uint256 public constant PRICE_SCALE = 1e30;
    /// @dev Share price at creation: 1 USDC per share (18 decimals).
    uint256 public constant INITIAL_PRICE = 1e18;
    /// @dev Burned at creation so the share supply never returns to zero (inflation-attack guard).
    uint256 public constant DEAD_SHARES = 1e15;
    address public constant DEAD_ADDRESS = 0x000000000000000000000000000000000000dEaD;
    /// @dev At activation the leader's shares are cut by what HyperCore took for opening the account (1 USDC, knowledge
    ///      X3); more missing means the seed has not landed yet, and activation waits. No more slack than that: an
    ///      account someone funded in advance could otherwise let the vault activate on a seed still on its way.
    uint256 public constant MAX_ACTIVATION_CUT = 1e6;
    string public constant AGENT_NAME = "leader";
    /// @dev USDC's token index on HyperCore.
    uint64 public constant USDC_TOKEN = Constants.USDC_TOKEN;
    // The smallest withdrawal, the taker fee and the widest band a withdrawal's closes pay, the wait between closing
    // rounds, the longest trading-key validity and the blocks a CoreWriter action or a USDC credit may take to show on
    // HyperCore (`coreCreditBlocks`, 10 by default: actions are "delayed onchain for up to a few seconds", knowledge
    // W5, and small blocks come every second, W9) are platform parameters: read from the factory when used
    // (`_tunables`, `_creditBlocks`), each within the bounds VaultFactory sets in code.
    /// @dev A withdrawal still unpaid this long after its request, with HyperCore unable to free the USDC, lets
    ///      anyone stop the vault.
    uint256 public constant WITHDRAWAL_GRACE = 1 days;
    /// @dev HyperCore refuses orders below 10 USD (knowledge X9): a position or balance below it is dust.
    uint256 public constant DUST_USD = Constants.MIN_ORDER_USD;
    /// @dev Retries close what is missing plus this margin.
    uint256 public constant CLOSE_RETRY_BUFFER_BPS = 1000;
    /// @dev During a stop, anyone's `withdrawFromCore` may run at most this often.
    uint256 public constant FUNDS_REQUEST_DELAY = 10 seconds;
    /// @dev How often the drawdown checkpoint price rolls forward.
    uint256 public constant DRAWDOWN_WINDOW = 1 days;
    /// @dev Furthest below the highest daily checkpoint a slow fall may go before the stop can be called: twice the
    ///      vault's daily limit, at most this (90%), so a wide limit still stops short of the whole peak.
    uint256 internal constant DRAWDOWN_PEAK_CAP_BPS = 9000;
    /// @dev A drawdown counts only if anyone sees it continuously this long: sightings at most a quarter of it apart.
    uint256 public constant PRICE_CONFIRM_DELAY = 10 minutes;
    /// @dev After a stop, an untracked spot token is sold this share at a time (`sellUntrackedSpot`).
    uint256 public constant UNTRACKED_STEP_BPS = Constants.UNTRACKED_STEP_BPS;
    /// @dev After a stop, closing what is left of a market again (`emergencyClose`) waits at least this long.
    uint256 public constant EMERGENCY_STEP_DELAY = Constants.EMERGENCY_STEP_DELAY;
    /// @dev Price band of the closes the stop sends around oracle and mark.
    uint256 public constant EMERGENCY_BAND_START_BPS = 50;
    /// @dev How much the emergency price band widens each hour after the stop.
    uint256 public constant EMERGENCY_BAND_PER_HOUR_BPS = 50;
    /// @dev Widest emergency price band.
    uint256 public constant EMERGENCY_PRICE_BAND_BPS = 500;
    /// @dev Withdrawals a deposit or a withdrawal pays on the side, at most, before its own work (a withdrawal that
    ///      sends its whole closing round in the call: 1); also what `processWithdrawal` pays when it goes on with a
    ///      closing round, and the holds one `distribute` call settles. Their walks over 30 active assets and every perp
    ///      dex leave room for about this many payments in 2.5M (measured in test/audit/M9_MarketsFitASmallBlock.t.sol,
    ///      review 2: with 5 and 8 perp dexes a one-call round reached 2.56M).
    uint256 internal constant ON_THE_SIDE = 3;
    /// @dev `processWithdrawal` and `distribute` pay at most this many queued withdrawals per call (a deposit or a
    ///      withdrawal at most ON_THE_SIDE): each payment is a USDC transfer (~50-70k gas with Circle's proxied token),
    ///      and the call may also settle a closing cost and send a closing chunk, all within a small block (knowledge
    ///      W9).
    uint256 public constant MAX_PER_CALL = 10;
    /// @dev Fewest blocks a market waits after its last opening order or cancel (or a HIP-3 dex after its last USDC
    ///      move) before `prune`, whatever the platform's `coreCreditBlocks` (5-60). An order that lands after the
    ///      prune fills into a position the walks do not read until someone calls `reactivate`. 30 small blocks are
    ///      30 s (W9), about seven times the longest action delay observed (~4 s, knowledge V7) against "up to a few
    ///      seconds" (W5); pruning only saves gas, so waiting longer costs nothing.
    uint256 public constant PRUNE_FLOOR_BLOCKS = 30;
    /// @dev `cancelOrder` releases a counted resting order (from `maxExposureBps` and its market's count) only once
    ///      the order is at least PRUNE_FLOOR_BLOCKS blocks and this many seconds old. The order of a transaction's or
    ///      neighbouring blocks' actions on HyperCore is not documented (knowledge W8) and a failed action is silent
    ///      (W6): an earlier cancel can run before the order it cancels and find nothing, leaving the order resting.
    ///      An earlier cancel is still sent, and the order stays counted until a cancel call past both floors.
    uint256 public constant CANCEL_RELEASE_SECONDS = 30;
    /// @dev Fewest blocks a deposit sent to HyperCore counts as in flight (until HyperCore shows it), whatever the
    ///      platform's `coreCreditBlocks`: 10 s at one small block a second, the default, about 25 times the measured
    ///      credit delay (0.35-0.43 s, knowledge X2). Fixed per deposit when it is sent (`pendingToCoreUntil`), so a
    ///      later change of the parameter cannot end its count early.
    uint256 public constant IN_FLIGHT_FLOOR_BLOCKS = 10;
    /// @dev Strict mode: most orders (perp closes and token sales) one call of a withdrawal's closing round or of the
    ///      stop sends; the call stops at the last, and also after looking at CoreOrders.MARKETS_PER_CALL markets
    ///      (each costs its precompile reads, orders or not); the next call goes on with the rest. Every call must fit
    ///      a small HyperEVM block (3M gas, knowledge W9) with room to spare: measured at the precompile and CoreWriter
    ///      costs of W9 in test/audit/M9_MarketsFitASmallBlock.t.sol.
    uint256 public constant CLOSES_PER_CALL = 8;
    /// @dev Strict mode: most assets (perps and spot tokens together) the active set holds at once. Every deposit and
    ///      withdrawal walks the active set, so this bounds them to a small block (measured in
    ///      test/audit/M9_MarketsFitASmallBlock.t.sol); an order that would add one more reverts `TooManyOpen`, and
    ///      `prune` frees a slot. Agent-mode vaults keep their own list caps instead.
    uint256 public constant MAX_ACTIVE = 30;
    /// @dev Order asset ids: perps below 10000, spot pairs 10000 + spot index, HIP-3 perps from 100000.
    uint32 public constant SPOT_ASSET_OFFSET = Constants.SPOT_ASSET_OFFSET;
    /// @dev HIP-3 perps have order asset ids 100000 + dex * 10000 + index.
    uint32 public constant HIP3_ASSET_OFFSET = Constants.HIP3_ASSET_OFFSET;
    /// @dev Agent mode: most perp dexes (main and HIP-3) the NAV counts. A strict vault counts the dexes it holds
    ///      USDC on, of those its markets list (the platform's dex allowlist bounds them).
    uint256 public constant MAX_PERP_DEXES = 8;
    /// @dev Agent mode: most spot tokens the NAV counts. A strict vault counts the listed tokens it holds.
    uint256 public constant MAX_TRACKED_SPOTS = 8;
    /// @dev Most Hyperliquid vaults (such as HLP) the NAV counts.
    uint256 public constant MAX_CORE_VAULTS = 4;

    /// @dev Emergency reason: the leader stopped the vault.
    uint8 public constant EMERGENCY_LEADER = 1;
    /// @dev Emergency reason: a drawdown past the limit held for PRICE_CONFIRM_DELAY.
    uint8 public constant EMERGENCY_DRAWDOWN = 2;
    /// @dev Emergency reason: a withdrawal stayed unpaid for WITHDRAWAL_GRACE.
    uint8 public constant EMERGENCY_OVERDUE = 3;
    /// @dev `recover` found money only the API key could have put there (Agent mode).
    uint8 public constant EMERGENCY_KEY_MISUSE = 4;

    // States of `CloseCost.sentBlock` for a withdrawal's first closing round (OpenVaultQueue, OpenVaultHolders).
    /// @dev `CloseCost.sentBlock` of a first round whose window cannot be measured: it keeps `CloseCost.keep`.
    uint64 internal constant UNMEASURED = type(uint64).max;
    /// @dev `CloseCost.sentBlock` of a first round that has no baseline yet.
    uint64 internal constant PENDING = type(uint64).max - 1;
    /// @dev `CloseCost.sentBlock` of a first round that has its baseline and is going out, call by call.
    uint64 internal constant SENDING = type(uint64).max - 2;

    IERC20 public usdc;
    address public factory;
    address public leader;

    string internal _vaultName;
    string internal _vaultSymbol;

    TradingMode public mode;
    uint16 public performanceFeeBps;
    uint16 public entryFeeBps;
    uint16 public closeFeeBps;
    uint16 public minLeaderShareBps;
    uint16 public maxDrawdownBps;
    uint16 public closeSlippageBps;
    uint16 public priceBandBps;
    uint16 public maxOrderNotionalBps;

    address public feeRouter;
    uint16 public platformFeeShareBps;
    address public builder;
    uint64 public builderMaxFeeRate;
    uint32 public platformEntryFeePpm;

    bool public activated;
    bool public emergency;
    address public agent;
    mapping(address => bool) public usedAgent;
    /// @dev Strict mode: a key the leader lets place and cancel orders (and move USDC between perp and spot) until
    ///      `traderExpiry`, so the site can trade without a wallet prompt per order. It can do nothing else.
    address public trader;
    uint64 public traderExpiry;

    /// @dev Average price each holder paid per share, over their deposits. The performance fee is taken at withdrawal
    ///      from the holder's own gain above it, as on Hyperliquid's vaults.
    mapping(address => uint256) public entryPrice;
    uint256 public checkpointPrice;
    uint256 public checkpointAt;
    /// @dev Highest daily checkpoint price: the long-horizon drawdown is measured from it.
    uint256 public peakPrice;
    /// @dev When a drawdown past the limit was first seen (0: none).
    uint64 public drawdownSeenAt;
    uint64 public emergencyAt;
    /// @dev Last emergency step for the HyperCore vault balances (and an Agent-mode vault's tracked tokens), and per
    ///      market: perps by asset id, a strict vault's tokens and `sellUntrackedSpot`'s sales by 10000 + spot index.
    uint64 public lastEmergencyCloseAt;
    mapping(uint32 asset => uint64) public emergencyClosedAt;
    uint64 public lastFundsRequestAt;
    /// @dev Block of the queue's last request for USDC from HyperCore: the precompiles still show the balances from
    ///      before it, so a second request in the same block would count the same free USDC again.
    uint64 public lastFundsRequestBlock;
    /// @dev Payouts and refunds the USDC contract refused to send (e.g. a blacklisted owner): kept for the owner to
    ///      claim, so one cannot hold up the queue.
    mapping(address owner => uint256) public unclaimed;
    uint256 public totalUnclaimed;

    /// @dev USDC sent to HyperCore, last in `pendingToCoreBlock`, and the HyperCore value before it was sent. Until
    ///      HyperCore shows it (see `_inFlight`), for at most `pendingToCoreUntil`, the money is on neither side and is
    ///      counted from here.
    uint256 public pendingToCore;
    uint256 public pendingToCoreBlock;
    int256 public pendingCoreBase;

    /// @dev Withdrawals made but not yet paid.
    uint256 public totalOwed;
    uint256 public nextWithdrawalId;
    /// @dev First withdrawal not yet paid.
    uint256 public payHead;
    /// @dev All USDC ever owed to and paid to withdrawers.
    uint256 public cumOwed;
    uint256 public cumPaid;
    mapping(uint256 id => Withdrawal) public withdrawals;
    mapping(uint256 id => mapping(uint32 asset => uint32 round)) internal _closedInRound;
    mapping(uint256 id => uint32 round) internal _restClosedInRound;

    /// @dev Share lock-up (seconds after a deposit) and the HyperEVM liquidity buffer (bps of the NAV), set at creation.
    uint32 public lockupSeconds;
    uint16 public liquidityBufferBps;
    /// @dev Strict mode: the exposure cap set at creation, in basis points of the NAV (`VaultParams.maxExposureBps`);
    ///      NO_EXPOSURE_CAP_BPS or more: none.
    uint32 public maxExposureBps;
    /// @dev Until when a holder's shares cannot be withdrawn or moved (their latest deposit plus the lock-up).
    mapping(address holder => uint64) public lockedUntil;
    /// @dev Block of each holder's latest deposit: shares wait `coreCreditBlocks` before they can be withdrawn, so
    ///      nobody leaves while their own deposit may still be on its way to HyperCore.
    mapping(address holder => uint64) public depositBlock;
    /// @dev Revocations so far: each emergency revocation registers a fresh, never-used address as the agent.
    uint32 public revocations;

    /// @dev Strict mode: the markets listed at creation, what the leader may trade (`isMarket`). Walks read only the
    ///      active ones: perps in `_active`, spot tokens in `_trackedSpots`, HIP-3 dexes in `_perpDexes`.
    uint32[] internal _markets;
    /// @dev Perp dexes the NAV reads: the main dex, then (Agent mode) the ones the leader adds or (Strict mode) the
    ///      listed HIP-3 dexes the vault moved USDC to or opened a perp on, until `prune` finds them empty.
    uint32[] internal _perpDexes;
    /// @dev Spot tokens the NAV reads: the leader's (Agent mode), or the listed ones the vault bought (Strict mode).
    TrackedSpot[] internal _trackedSpots;
    address[] internal _coreVaults;
    mapping(uint32 asset => bool) public isMarket;
    mapping(uint32 dex => bool) internal _isPerpDex;
    mapping(uint64 token => bool) internal _isTrackedSpot;
    mapping(address vault => bool) internal _isCoreVault;
    /// @dev Strict-mode spot market (10000 + spot index) => its token, spot index and the perp asset index + 1 whose
    ///      oracle bands its orders and values the token, fixed at creation.
    mapping(uint32 asset => TrackedSpot) internal _listedSpot;

    /// @dev Last sighting of the drawdown (`triggerEmergency`): sightings more than PRICE_CONFIRM_DELAY / 4 apart start
    ///      the confirmation again.
    uint64 public drawdownLastSeenAt;
    /// @dev First block a confirmation in progress saw the price back above the limit: only a price that stays up for
    ///      `coreCreditBlocks` forgets the drawdown, so a moment's lift cannot.
    uint64 public drawdownClearBlock;
    /// @dev Strict mode: notional of the opening perp IOCs sent within `coreCreditBlocks` of `recentOpenBlock` and the
    ///      perp notional when the first of them was sent (what the positions grew by since shows what landed), and
    ///      of each resting opening order by its client id until `cancelOrder` releases it (filled or not, so a filled
    ///      one counts twice until then; only once the order is PRUNE_FLOOR_BLOCKS and CANCEL_RELEASE_SECONDS old).
    ///      Both count towards `maxExposureBps`.
    uint256 public recentOpen;
    uint256 public recentOpenBase;
    uint64 public recentOpenBlock;
    uint256 public restingOpen;
    mapping(uint128 cloid => uint256) public restingOpenOf;
    /// @dev Block the vault was created in: Agent-mode `trackSpot` takes only spot pairs the factory set before it.
    uint64 public createdBlock;

    /// @dev For measuring closing costs (Strict mode): the block of the leader's last activity (a strict order, a USD
    ///      move by `moveUsdc`, `moveDexUsdc` or the leader's `withdrawFromCore`, or the leader's stop) and of the last
    ///      closes or sales (a withdrawal's or the stop's), and a count of such sends.
    uint64 public lastOrderBlock;
    uint64 public lastCloseBlock;
    uint64 public closeSends;
    /// @dev Worst-case closing cost held back from a withdrawal until its actual cost is known, and all of it.
    mapping(uint256 id => CloseCost) internal _closeCost;
    uint256 public totalHeld;

    /// @dev Highest spot price seen for each untracked token sold after a stop (1e8 x USD).
    mapping(uint64 token => uint256) public untrackedPeakPx;

    /// @dev Everyone who ever held shares (shares cannot be transferred, so only the seed, deposits and fees add
    ///      holders), for the distribution after a stop.
    address[] internal _holders;
    mapping(address => bool) internal _isHolder;
    /// @dev Distribution after a stop, in rounds: USDC paid per share so far (18 decimals, as a share price), what
    ///      each holder has been paid per share, the next holder of the current round, and USDC set aside for holders
    ///      and not yet sent.
    uint256 public paidPerShare;
    mapping(address holder => uint256) public holderPaidPerShare;
    uint256 public distributeCursor;
    uint256 public distributionOwed;

    /// @dev Strict mode: listed perps (main dex and HIP-3) that may hold a position, in no particular order. Each
    ///      enters on its first order that may open and leaves through `prune`.
    uint32[] internal _active;
    mapping(uint32 asset => AssetState) internal _assetState;
    /// @dev Strict mode: market (asset id + 1) of each resting order that may open or buy, by client id, until
    ///      `cancelOrder` releases it.
    mapping(uint128 cloid => uint32 assetPlusOne) internal _restingAsset;
    /// @dev Strict mode: HIP-3 dexes of the listed markets, the perps of each in `_active`, and the block USDC last
    ///      moved to or from each (`moveDexUsdc`).
    mapping(uint32 dex => bool) internal _listedDex;
    mapping(uint32 dex => uint32) internal _activeOnDex;
    mapping(uint32 dex => uint64) internal _dexMovedBlock;

    /// @dev Last block in which USDC sent to HyperCore (`pendingToCore`) may still count as in flight: fixed when it is
    ///      sent, at least IN_FLIGHT_FLOOR_BLOCKS ahead.
    uint64 public pendingToCoreUntil;
    /// @dev Strict mode: withdrawal id + 1 of the one closing-cost measurement in progress (0: none), from the first
    ///      call that tries to start its round until the round is out and its cost settled. Meanwhile no other
    ///      withdrawal's closes, no funds request and no deposit to HyperCore are sent, so nothing but its own orders
    ///      changes what it measures (see OpenVaultQueue._closeOwnMarkets).
    uint256 internal _measuring;
    /// @dev Last block of the last measurement settled with every position where its orders leave them: those
    ///      orders have landed.
    uint64 internal _landedThrough;
    /// @dev Strict mode: block and time each client order id was placed at, never cleared (an id is used once).
    mapping(uint128 cloid => CloidPlaced) public cloidPlaced;
    /// @dev After a stop: the first withdrawal id that may still hold back a closing cost (`distribute` settles them).
    uint256 internal _holdCursor;
    /// @dev Strict mode: the closing round partly sent and how far its calls have walked the active set.
    RoundWalk internal _walk;
    /// @dev The main perp dex's account value before the USDC in `pendingToCore` was sent (the dex it is credited
    ///      to): with `pendingCoreBase`, what tells that it landed (`_inFlight`).
    int256 internal _pendingPerpBase;

    /// @dev Referrals (see ReferralRouter): the router that keeps each depositor's referrer and is credited with
    ///      referrers' parts; the leader's referrer at creation (0: none) and when that binding runs out, after which
    ///      the platform keeps its whole part again; and the referrer's share of the platform entry fee, of the
    ///      platform's part of a performance fee and of the platform's trading fee (basis points of that platform
    ///      part), fixed at creation like the other fee settings.
    address public referralRouter;
    address public leaderReferrer;
    uint16 public referralEntryShareBps;
    uint16 public referralPerfShareBps;
    uint64 public leaderReferrerUntil;
    uint16 public referralTradeShareBps;
    /// @dev Strict mode: platform trading fees sent from the HyperCore account in `_tradeFeeOutBlock` (USDC, 6
    ///      decimals). HyperCore runs the send after the block and the precompiles show the account as of the block's
    ///      start (knowledge P2), so the NAV takes them off itself until the next block: nobody buys or sells shares
    ///      priced on money already on its way out. The leader's shares worth each fee are burnt in the order's call
    ///      (OpenVaultOps.placeOrder), so the share price is the same with the fee off the NAV here and once HyperCore
    ///      shows it gone. The window that stays: if a send lands late (W5, a few seconds at most), the NAV counts the
    ///      fee again from the next block until it shows, while the shares are already burnt; shares bought or sold
    ///      then are priced high by at most that block's fees, one order's at most `platformTradeFeeBps` ×
    ///      `maxOrderNotionalBps` × the leader's share of the NAV.
    uint128 internal _tradeFeeOut;
    uint64 internal _tradeFeeOutBlock;
    /// @dev Set while OpenVaultOps burns the leader's shares for a trading fee, so the burn passes a deposit lock-up
    ///      on them: the fee is not the leader cashing out, nothing leaves to them. Transient: no storage slot.
    bool internal transient _feeBurn;

    // The checks live in functions so each modifier use costs a jump, not a copy (the contract is near 24 KB).
    modifier onlyLeader() {
        _onlyLeader();
        _;
    }

    modifier notEmergency() {
        _notEmergency();
        _;
    }

    modifier whenActivated() {
        _whenActivated();
        _;
    }

    function _onlyLeader() internal view {
        if (msg.sender != leader) revert NotLeader();
    }

    /// @dev The leader, or the strict-mode trading key while it is valid.
    function _onlyTrader() internal view {
        if (msg.sender != leader && (msg.sender != trader || block.timestamp >= traderExpiry)) revert NotLeader();
    }

    function _notEmergency() internal view {
        if (emergency) revert EmergencyActive();
    }

    /// @dev Activates the vault on its first call once its HyperCore account exists (from the block after creation),
    ///      so nobody has to send `activate` first. Before that block every such call reverts. The activation runs in
    ///      OpenVaultOps (a call to the vault's own `activate`), so the other modules do not carry its code.
    function _whenActivated() internal virtual {
        if (activated) return;
        if (!PrecompileLib.coreUserExists(address(this))) revert NotActivated();
        IOpenVaultCore(address(this)).activate();
    }

    /// @dev Sets the account to standard mode (separate spot and perp balances, which the NAV assumes), approves the
    ///      builder and registers the API key. It always runs before the call that triggered it does anything, so
    ///      nobody but the leader (and a platform fee share, if a gift lifted the price before) holds shares yet and
    ///      nothing has been traded. HyperCore takes a fee for the new account out of the seed; the leader's shares are
    ///      cut to what is left, so the share price starts at INITIAL_PRICE and the fee does not show as the vault's
    ///      loss. The amount is read from the account itself.
    function _activate() internal {
        // In the creation block the seed still counts as in flight, so an account someone opened in advance at this
        // address would let the vault activate on money HyperCore may not show the next block.
        if (block.number <= createdBlock) revert NotActivated();
        activated = true;
        int256 nav = _netAssets();
        uint256 worth = nav > 0 ? Math.mulDiv(uint256(nav), PRICE_SCALE, INITIAL_PRICE) : 0;
        uint256 supply = totalSupply();
        if (worth < supply) {
            // The account can exist before the seed lands (gas HYPE arrives first): far less than the seed means it
            // is still on its way, so wait rather than cut the leader's shares by money that is coming.
            if (supply - worth > Math.mulDiv(MAX_ACTIVATION_CUT, PRICE_SCALE, INITIAL_PRICE)) revert NotActivated();
            // Past the minimum-share check in _update: the cut only makes the seed match what HyperCore holds.
            ERC20._update(leader, address(0), Math.min(supply - worth, balanceOf(leader)));
        }

        CoreWriterLib.setAbstraction(address(this), Constants.ABSTRACTION_STANDARD);
        if (builder != address(0)) CoreWriterLib.approveBuilderFee(builderMaxFeeRate, builder);
        if (mode == TradingMode.Agent && agent != address(0)) _registerAgent(agent);
        emit Activated(builder, agent);
    }

    constructor() ERC20("", "") {
        _disableInitializers();
    }

    /// @notice USDC on HyperEVM that is not owed to withdrawers.
    function idleAssets() public view returns (uint256) {
        uint256 cash = _cash();
        return cash > totalOwed ? cash - totalOwed : 0;
    }

    /// @dev The vault's USDC on HyperEVM, without payouts held for owners the USDC contract refused or set aside for
    ///      holders after a stop.
    function _cash() internal view returns (uint256) {
        uint256 balance = usdc.balanceOf(address(this));
        uint256 reserved = totalUnclaimed + distributionOwed;
        return balance > reserved ? balance - reserved : 0;
    }

    /// @dev USDC that can pay withdrawals now or within a block: cash on HyperEVM, USDC on its way to HyperCore this
    ///      block, and free USDC on HyperCore.
    function _freeCash() internal view returns (uint256) {
        return _cash() + (pendingToCoreBlock == block.number ? pendingToCore : 0) + _coreFree();
    }

    /// @dev Sends USDC, or keeps it for `to` to claim if the USDC contract refuses (it can blacklist an address).
    function _sendOrHold(address to, uint256 amount) internal {
        (bool ok, bytes memory data) = address(usdc).call(abi.encodeCall(IERC20.transfer, (to, amount)));
        if (ok && (data.length == 0 || abi.decode(data, (bool)))) return;
        unclaimed[to] += amount;
        totalUnclaimed += amount;
        emit PaymentHeld(to, amount);
    }

    /// @dev Below the daily checkpoint by the limit, or below the highest daily checkpoint by twice the limit (a slow
    ///      bleed under the daily limit is caught by the second). Never, when the limit is 100% (the stop is off).
    function _belowDrawdown(uint256 price) internal view returns (bool) {
        if (maxDrawdownBps >= BPS) return false;
        return price * BPS < checkpointPrice * (BPS - maxDrawdownBps)
            || price * BPS < peakPrice * (BPS - Math.min(2 * uint256(maxDrawdownBps), DRAWDOWN_PEAK_CAP_BPS));
    }

    function name() public view override returns (string memory) {
        return _vaultName;
    }

    function symbol() public view override returns (string memory) {
        return _vaultSymbol;
    }

    /// @dev What the shares are worth: USDC on HyperEVM not owed to withdrawers, the HyperCore account (less any
    ///      debt), and USDC on its way to HyperCore.
    function _netAssets() internal view returns (int256) {
        return _netAssetsAt(_coreValue());
    }

    /// @dev `_netAssets` with the HyperCore account worth `core`. The precompiles show the account as of the block's
    ///      start all block (knowledge P2), so one read serves a whole call; platform trading fees sent this block
    ///      are already taken off (`_tradeFeeOut`).
    function _netAssetsAt(int256 core) internal view returns (int256) {
        int256 leaving = _tradeFeeOutBlock == block.number ? int256(uint256(_tradeFeeOut)) : int256(0);
        return int256(_cash() + _inFlight(core)) - int256(totalOwed) + core - leaving;
    }

    /// @dev Counts a platform trading fee of `fee` USDC sent this block as leaving (see `_tradeFeeOut`).
    function _noteTradeFeeOut(uint256 fee) internal {
        if (_tradeFeeOutBlock != block.number) (_tradeFeeOut, _tradeFeeOutBlock) = (0, uint64(block.number));
        _tradeFeeOut += uint128(fee);
    }

    function _coreValue() internal view returns (int256) {
        return CoreValuation.coreValue(_perpDexes, _trackedSpots, _coreVaults);
    }

    /// @dev Forgets USDC sent to HyperCore once HyperCore shows it or the window ends, so a later fall of the HyperCore
    ///      value (the vault's own transfer out, a loss) can never count it again. Returns whether some is still on
    ///      its way.
    function _settleInFlight() internal returns (bool) {
        if (pendingToCore == 0) return false;
        return _settleInFlightAt(_coreValue());
    }

    /// @dev `_settleInFlight` with the HyperCore account worth `core`.
    function _settleInFlightAt(int256 core) internal returns (bool) {
        if (pendingToCore == 0) return false;
        if (_inFlight(core) != 0) return true;
        pendingToCore = 0;
        return false;
    }

    /// @dev USDC sent to HyperCore that HyperCore does not show yet: always within its own block; after that until
    ///      both the HyperCore value `core` and the account value of the main perp dex (where the credit lands,
    ///      knowledge X2) have risen by all of it since it was sent, at most until `pendingToCoreUntil` (the larger
    ///      of `coreCreditBlocks` and IN_FLIGHT_FLOOR_BLOCKS when it was sent; W5). No USDC leaves HyperCore while
    ///      some is on its way in, none is sent in within `coreCreditBlocks` of USDC leaving, and nothing adds to the
    ///      lists the NAV reads meanwhile (`_whenListsFixed`): only PnL, fees and funding, moves within the account and
    ///      USDC someone sends to it move the two. A move within the account lifts at most one of them; to lift both
    ///      by the deposit someone must send at least the deposit, which costs more than pricing shares without it
    ///      can return. A loss in the window keeps the deposit counted until `pendingToCoreUntil` (deposits and
    ///      withdrawals wait meanwhile); a gain of all of it misreads a late credit (open risks R5).
    function _inFlight(int256 core) internal view returns (uint256) {
        uint256 pending = pendingToCore;
        if (block.number == pendingToCoreBlock || pending == 0) return pending;
        if (block.number >= pendingToCoreUntil) return 0;
        if (core < pendingCoreBase + int256(pending) || _perpValue() < _pendingPerpBase + int256(pending)) {
            return pending;
        }
        return 0;
    }

    /// @dev Account value of the main perp dex (6 decimals), as of the block's start.
    function _perpValue() internal view returns (int256) {
        return CoreValuation.mainPerpValue();
    }

    /// @dev Reverts while USDC sent to HyperCore is not seen there yet (`_inFlight` judges its landing by what the
    ///      NAV reads, so nothing may add to that meanwhile) or a closing cost is measured (the measured USD and
    ///      positions are read from the same lists): adding a token, a perp dex or a HyperCore vault to the lists,
    ///      reactivating one, and moving money in from places the NAV does not read wait a few blocks.
    function _whenListsFixed() internal {
        if (_measuring != 0 || _settleInFlight()) revert NotReady(block.number + 1);
    }

    /// @dev The platform parameters, read from the factory now (one call; see PlatformTunables).
    function _tunables() internal view returns (PlatformTunables memory) {
        return IPlatformTunables(factory).tunables();
    }

    /// @dev HyperEVM blocks a CoreWriter action or a USDC credit may take to show on HyperCore (platform parameter
    ///      `coreCreditBlocks`). A deposit counts as in flight this long at most (at least IN_FLIGHT_FLOOR_BLOCKS),
    ///      shares wait this long after their holder's deposit, a market is not pruned within it of its last order
    ///      (at least PRUNE_FLOOR_BLOCKS), and a closing cost is measured only in a window this long without other
    ///      actions.
    function _creditBlocks() internal view returns (uint256) {
        return _tunables().coreCreditBlocks;
    }

    /// @dev Reads NAV and rolls the drawdown checkpoint daily, but not while a drawdown is being confirmed (the fall
    ///      would be forgiven). Reverts while USDC sent to HyperCore in an earlier block is not shown there yet.
    function _sync() internal returns (uint256 nav, uint256 supply, uint256 price) {
        return _syncAt(_coreValue());
    }

    /// @dev `_sync` with the HyperCore account worth `core`.
    function _syncAt(int256 core) internal returns (uint256 nav, uint256 supply, uint256 price) {
        // A deposit sent in an earlier block that HyperCore does not show yet may have landed and been lost or moved
        // since, so the NAV cannot be told: shares wait until HyperCore shows it or the window ends.
        if (_settleInFlightAt(core) && block.number != pendingToCoreBlock) revert NotReady(pendingToCoreUntil);
        int256 signedNav = _netAssetsAt(core);
        if (signedNav <= 0) revert VaultInsolvent();
        nav = uint256(signedNav);
        supply = totalSupply();
        price = Math.mulDiv(nav, PRICE_SCALE, supply);

        bool confirming = drawdownSeenAt != 0 && block.timestamp <= drawdownLastSeenAt + PRICE_CONFIRM_DELAY / 4;
        if (!confirming && block.timestamp >= checkpointAt + DRAWDOWN_WINDOW) {
            checkpointPrice = price;
            checkpointAt = block.timestamp;
            if (price > peakPrice) peakPrice = price;
            emit Checkpoint(price);
        }
    }

    /// @dev USDC HyperCore can send to HyperEVM now: spot USDC not held by orders plus withdrawable perp margin.
    function _coreFree() internal view returns (uint256) {
        return _spotFree() + PrecompileLib.withdrawable(address(this));
    }

    /// @dev Spot USDC not held by resting orders (6 decimals; HyperCore's spot USDC has 8).
    function _spotFree() internal view returns (uint256) {
        PrecompileLib.SpotBalance memory spot = PrecompileLib.spotBalance(address(this), USDC_TOKEN);
        return (spot.total > spot.hold ? spot.total - spot.hold : 0) / 100;
    }

    /// @param fromPerp Perp USD moved to spot first. @param total Spot USDC sent to HyperEVM (both 6 decimals).
    function _bridgeUsdcToEvm(uint64 fromPerp, uint64 total) internal {
        lastFundsRequestBlock = uint64(block.number);
        if (fromPerp > 0) CoreWriterLib.transferUsdClass(fromPerp, false);
        CoreWriterLib.bridgeToEvm(USDC_TOKEN, uint256(total) * 100, false);
    }

    /// @dev Pays withdrawals in request order, up to `id` (at most `limit`), while HyperEVM holds their USDC. After a
    ///      stop no more is coming for them than what is there, so the first unpaid one takes what there is.
    function _payInOrder(uint256 id, uint256 limit) internal {
        uint256 balance = _cash();
        uint256 head = payHead;
        uint256 end = Math.min(_through(id, nextWithdrawalId), head + limit);
        for (; head < end; head++) {
            Withdrawal storage withdrawal = withdrawals[head];
            if (withdrawal.paid) continue;
            uint256 assets = withdrawal.assets;
            if (balance < assets) {
                if (!emergency || balance == 0) break;
                assets = balance;
                withdrawal.assets -= assets;
            } else {
                withdrawal.paid = true;
            }
            balance -= assets;
            totalOwed -= assets;
            cumPaid += assets;
            _sendOrHold(withdrawal.owner, assets);
            emit WithdrawalPaid(head, withdrawal.owner, assets);
            if (!withdrawal.paid) break;
        }
        payHead = head;
    }

    /// @dev One past `id`, at most `next`: the end of a range "up to and including `id`".
    function _through(uint256 id, uint256 next) internal pure returns (uint256) {
        return id < next ? id + 1 : next;
    }

    /// @dev Asks HyperCore for free USDC (spot minus holds, then withdrawable perp margin) so HyperEVM holds `target`,
    ///      at most once per block, never while a deposit is on its way in nor while a closing cost is measured (it
    ///      reads the account's USD, and a refused or late transfer could not be told from the closes' cost), and
    ///      returns what it asked for. The USDC lands in the next block; a later call pays with it.
    function _requestFunds(uint256 target) internal returns (uint256) {
        if (lastFundsRequestBlock == block.number || _measuring != 0) return 0;
        uint256 balance = _cash();
        if (target <= balance || _settleInFlight()) return 0;
        uint256 spotFree = _spotFree();
        uint256 amount = Math.min(target - balance, spotFree + PrecompileLib.withdrawable(address(this)));
        uint256 fromPerp = amount - Math.min(amount, spotFree);
        if (amount > 0) _bridgeUsdcToEvm(uint64(fromPerp), uint64(amount));
        emit CoreFundsRequested(msg.sender, uint64(amount));
        // Still short: free USDC on HIP-3 dexes goes to the main perp dex, for the next request a block later. Not
        // counted as asked for: HyperCore moves nothing out of a dex whose collateral is not USDC.
        if (amount < target - balance) _sweepDexes(target - balance - amount);
        return amount;
    }

    function _registerAgent(address newAgent) internal {
        if (usedAgent[newAgent]) revert AgentReused(newAgent);
        usedAgent[newAgent] = true;
        agent = newAgent;
        CoreWriterLib.addApiWallet(newAgent, AGENT_NAME);
        emit AgentSet(newAgent);
    }

    /// @dev Strict-mode markets are fixed at creation: validator-operated perps (asset ids below 10000), the spot
    ///      pairs the factory allows, each banded by and valued at the oracle of the same coin's perp, and the perps
    ///      of the HIP-3 dexes the factory allows. Any other spot pair or dex is refused. Listing reads nothing into
    ///      the NAV: a market counts from the vault's first order that may open it (see OpenVaultOps).
    function _addMarket(uint32 asset) internal {
        if (isMarket[asset]) return;
        if (asset >= HIP3_ASSET_OFFSET) {
            uint32 dex = _dexOf(asset);
            if (!ISpotAllowlist(factory).hip3Dex(dex)) revert MarketNotAllowed(asset);
            _listedDex[dex] = true;
        } else if (asset >= SPOT_ASSET_OFFSET) {
            uint64 spotIndex = asset - SPOT_ASSET_OFFSET;
            uint32 oracle = ISpotAllowlist(factory).spotOracle(spotIndex);
            if (oracle == 0) revert MarketNotAllowed(asset);
            _listedSpot[asset] = CoreValuation.spotOf(spotIndex, oracle);
        } else {
            // A perp id HyperCore does not know would make every position read, and so every close, revert.
            PrecompileLib.perpAssetInfo(asset);
        }
        isMarket[asset] = true;
        _markets.push(asset);
        emit MarketAdded(asset);
    }

    /// @dev Strict mode: puts listed perp `asset` in the active set, so every walk (closes, the stop, the worse-side
    ///      pricing, the positions hash) reads it; a HIP-3 perp's dex too, where its margin and PnL sit.
    function _activatePerp(uint32 asset) internal {
        _assetState[asset].active = true;
        _active.push(asset);
        if (asset >= HIP3_ASSET_OFFSET) {
            uint32 dex = _dexOf(asset);
            _activeOnDex[dex]++;
            _trackPerpDex(dex);
        }
        emit MarketActivated(asset);
    }

    /// @dev HIP-3 dex of HIP-3 perp `asset` (order asset id 100000 + dex × 10000 + index).
    function _dexOf(uint32 asset) internal pure returns (uint32) {
        return (asset - HIP3_ASSET_OFFSET) / Constants.HIP3_DEX_ASSETS;
    }

    /// @dev Whether order asset id `asset` is a spot pair (10000 + spot index), not a perp.
    function _isSpotAsset(uint32 asset) internal pure returns (bool) {
        return asset >= SPOT_ASSET_OFFSET && asset < HIP3_ASSET_OFFSET;
    }

    /// @dev Counts perp dex `dex` in the NAV (reading it once, so one that does not exist reverts here).
    function _trackPerpDex(uint32 dex) internal {
        if (_isPerpDex[dex]) return;
        if (mode == TradingMode.Agent && _perpDexes.length >= MAX_PERP_DEXES) revert TooMany();
        PrecompileLib.accountMarginSummary(dex, address(this));
        _isPerpDex[dex] = true;
        _perpDexes.push(dex);
        emit PerpDexAdded(dex);
    }

    /// @dev Moves up to `need` (6 decimals) of free USDC from the vault's HIP-3 dexes to its main perp dex, where the
    ///      next funds request finds it; returns what it sent. HyperCore may move less (R8): the next call retries.
    function _sweepDexes(uint256 need) internal returns (uint256 sent) {
        for (uint256 i = 0; i < _perpDexes.length && sent < need; i++) {
            uint32 dex = _perpDexes[i];
            if (dex == 0) continue;
            PrecompileLib.AccountMarginSummary memory s = PrecompileLib.accountMarginSummary(dex, address(this));
            uint256 free = s.accountValue > int64(s.marginUsed) ? uint256(uint64(s.accountValue) - s.marginUsed) : 0;
            uint256 amount = Math.min(free, need - sent);
            if (amount == 0) continue;
            CoreWriterLib.sendAsset(address(this), address(0), dex, 0, USDC_TOKEN, uint64(amount * 100));
            sent += amount;
        }
    }

    /// @dev Strict mode: the active set (perps and spot tokens) has room for one more asset.
    function _requireRoom() internal view {
        if (_active.length + _trackedSpots.length >= MAX_ACTIVE) revert TooManyOpen(MAX_ACTIVE);
    }

    /// @dev Counts a spot token in the NAV; a strict vault's list is bounded by its markets, not MAX_TRACKED_SPOTS.
    function _trackSpot(TrackedSpot memory spot) internal {
        CoreValuation.trackSpot(
            _trackedSpots, _isTrackedSpot, spot, mode == TradingMode.Agent ? MAX_TRACKED_SPOTS : type(uint256).max
        );
    }

    /// @dev Sends USDC on HyperEVM not owed to withdrawers to the perp account, counted as in flight this block, but
    ///      keeps `liquidityBufferBps` of the NAV on HyperEVM so withdrawals are paid at once. Sends nothing while USDC
    ///      sent in an earlier block is still on its way in, or within `coreCreditBlocks` of USDC leaving HyperCore:
    ///      the USDC stays on HyperEVM, where the NAV counts it, until a later deposit or `deployToCore`. Sends in the
    ///      same block add up against one baseline, since the precompiles show the same account all block.
    ///      `core` is the HyperCore account's worth (read once by the caller).
    function _deployIdle(int256 core) internal returns (uint256 idle) {
        // Nothing goes in while a closing cost is measured: the credit would show in the account's USD it reads.
        if (_measuring != 0) return 0;
        bool sameBlock = pendingToCore != 0 && pendingToCoreBlock == block.number;
        uint256 out = lastFundsRequestBlock;
        uint256 window = _creditBlocks();
        if (!sameBlock && (_settleInFlightAt(core) || (out != 0 && block.number < out + window))) return 0;
        idle = idleAssets();
        if (liquidityBufferBps > 0 && idle > 0) {
            int256 nav = _netAssetsAt(core);
            uint256 keep = nav > 0 ? uint256(nav) * liquidityBufferBps / BPS : 0;
            idle = idle > keep ? idle - keep : 0;
        }
        if (idle == 0) return 0;
        CoreWriterLib.bridgeUsdcToCoreFor(address(this), idle, HLConstants.DEFAULT_PERP_DEX);
        if (!sameBlock) {
            (pendingCoreBase, _pendingPerpBase) = (core, _perpValue());
            pendingToCoreUntil = uint64(block.number + Math.max(window, IN_FLIGHT_FLOOR_BLOCKS));
        }
        pendingToCore += idle;
        pendingToCoreBlock = block.number;
        emit DeployedToCore(idle);
    }

    function _bridgeHypeForGas(uint256 amount) internal {
        CoreWriterLib.bridgeToCore(HLConstants.hypeTokenIndex(), amount);
        emit CoreGasFunded(amount);
    }

    /// @dev Locked shares do not move (a trading fee's burn of the leader's shares aside, `_feeBurn`); the leader
    ///      cannot drop below the minimum share by moving or burning shares. After a stop shares leave only through
    ///      `distribute`, which pays every holder at one price.
    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && !_feeBurn && block.timestamp < lockedUntil[from]) {
            revert SharesLocked(lockedUntil[from]);
        }
        // As on Hyperliquid's vaults, shares are not a token people pass around: one could otherwise net a loss against
        // another holder's gain, or hand shares to the leader (who pays no fee) to skip it. The fee moves with
        // ERC20._update in the withdrawal itself.
        if (from != address(0) && to != address(0)) revert SharesNotTransferable();
        super._update(from, to, value);
        if (from == leader && minLeaderShareBps > 0 && balanceOf(leader) * BPS < totalSupply() * minLeaderShareBps) {
            revert LeaderShareTooLow(minLeaderShareBps);
        }
    }

    /// @dev Adds `holder` to the list the distribution after a stop pays.
    function _addHolder(address holder) internal {
        if (_isHolder[holder]) return;
        _isHolder[holder] = true;
        _holders.push(holder);
    }

    /// @dev `holder`'s average entry price after buying `shares` at `price`.
    function _blendedEntry(address holder, uint256 shares, uint256 price) internal view returns (uint256) {
        uint256 held = balanceOf(holder);
        return Math.mulDiv(held, entryPrice[holder], held + shares) + Math.mulDiv(shares, price, held + shares);
    }

    /// @dev Shares of a withdrawal of `shares` at `price` that go to the leader and the platform: performanceFeeBps of
    ///      the holder's gain above their entry price. The leader and the platform pay none on their own shares.
    function _performanceFeeShares(address holder, uint256 shares, uint256 price) internal view returns (uint256) {
        uint256 entry = entryPrice[holder];
        if (performanceFeeBps == 0 || price <= entry || holder == leader || holder == feeRouter) return 0;
        return Math.mulDiv(shares, (price - entry) * performanceFeeBps, price * BPS);
    }

    /// @dev Whom a platform fee paid by `payer` is shared with: their own active referrer (the router's binding, for
    ///      every vault), else the vault's leader referrer while that binding lasts; nobody when that would be the
    ///      payer (a referral of oneself earns nothing). Also until when `payer` pays no platform entry fee
    ///      (`discountUntil`, 0: no discount), from the router.
    function _referralOf(address payer) internal view returns (address referrer, uint64 discountUntil) {
        (referrer,, discountUntil) = IReferralRouter(referralRouter).referralOf(payer);
        if (referrer == address(0)) referrer = _activeLeaderReferrer();
        if (referrer == payer) referrer = address(0);
    }

    /// @dev `_referralOf`'s referrer alone.
    function _referrerFor(address payer) internal view returns (address referrer) {
        (referrer,) = _referralOf(payer);
    }

    /// @dev The vault's leader referrer while their binding lasts (0 afterwards: the platform keeps its whole part).
    function _activeLeaderReferrer() internal view returns (address) {
        return block.timestamp < leaderReferrerUntil ? leaderReferrer : address(0);
    }

    /// @dev `referrer`'s part of a platform fee `fee` (0 for nobody): `shareBps` of it, taken out of it.
    function _referralPart(address referrer, uint256 fee, uint256 shareBps) internal pure returns (uint256) {
        return referrer == address(0) ? 0 : fee * shareBps / BPS;
    }

    /// @dev Sends `amount` USDC of a `kind` platform fee that `payer` paid to the ReferralRouter and credits it to
    ///      `referrer` there. Returns what was credited: 0 if the USDC contract refused the transfer to the router (it
    ///      can blacklist an address), when the whole fee stays the platform's, so a refused router can hold up
    ///      neither a deposit nor the distribution after a stop.
    function _creditReferral(address referrer, address payer, FeeKind kind, uint256 amount) internal returns (uint256) {
        (bool ok, bytes memory data) = address(usdc).call(abi.encodeCall(IERC20.transfer, (referralRouter, amount)));
        if (!ok || !(data.length == 0 || abi.decode(data, (bool)))) return 0;
        IReferralRouter(referralRouter).creditUsdc(referrer, address(this), payer, kind, amount);
        return amount;
    }

    /// @dev Share price from the NAV now (0 if nothing is left). Before activation it is the price activation will
    ///      set, which the first deposit gets: the account fee HyperCore took from the seed is the leader's (see
    ///      `_activate`).
    function _livePrice() internal view returns (uint256) {
        int256 nav = _netAssets();
        if (nav <= 0) return 0;
        uint256 supply = totalSupply();
        if (!activated && Math.mulDiv(uint256(nav), PRICE_SCALE, INITIAL_PRICE) < supply) return INITIAL_PRICE;
        return Math.mulDiv(uint256(nav), PRICE_SCALE, supply);
    }

    /// @dev Price band of an emergency closing step: narrow at first, wider with time up to the maximum.
    function _emergencyBand() internal view returns (uint256) {
        return Math.min(
            EMERGENCY_BAND_START_BPS + (block.timestamp - emergencyAt) * EMERGENCY_BAND_PER_HOUR_BPS / 1 hours,
            EMERGENCY_PRICE_BAND_BPS
        );
    }

    /// @dev Stops the vault for good: no deposits, withdrawal requests, orders or new API keys; the key is revoked.
    function _enterEmergency(uint8 reason) internal {
        emergency = true;
        emergencyAt = uint64(block.timestamp);
        // The leader's stop is leader activity: a closing cost measured across it cannot be told (_settleCost).
        if (reason == EMERGENCY_LEADER) lastOrderBlock = uint64(block.number);
        if (mode == TradingMode.Agent) _revokeAgent();
        emit EmergencyTriggered(msg.sender, reason);
    }

    /// @dev Replaces the API key with a fresh address nobody holds a key for and HyperCore has never seen: CoreWriter
    ///      may ignore an address that already exists on HyperCore (knowledge A13), which would leave the old key. The
    ///      address depends on the last block hash, so nobody can register it in advance to make the stop revert, and
    ///      a used one is skipped.
    function _revokeAgent() internal {
        address fresh;
        do {
            revocations++;
            fresh = address(
                uint160(
                    uint256(keccak256(abi.encode(address(this), "revoked", revocations, blockhash(block.number - 1))))
                )
            );
        } while (usedAgent[fresh]);
        _registerAgent(fresh);
    }

    /// @dev Records a withdrawal owed `assets` to `owner`, last in the payment order.
    function _record(address owner, uint256 shares, uint256 price, uint256 assets) internal returns (uint256 id) {
        id = nextWithdrawalId++;
        Withdrawal storage withdrawal = withdrawals[id];
        withdrawal.owner = owner;
        withdrawal.requestedAt = uint64(block.timestamp);
        withdrawal.shares = shares;
        withdrawal.price = price;
        withdrawal.assets = assets;
        totalOwed += assets;
        cumOwed += assets;
        withdrawal.cumAssets = cumOwed;
    }

    /// @dev Settles the closing-cost measurement in progress if it can: nothing leaves HyperCore while one runs. After a
    ///      stop the slot frees once its cost is settled, even if the round's rest never goes out (the stop closes it):
    ///      a round kept unmeasured before it was out would otherwise hold it until someone sent its last chunk, and
    ///      no funds request, so no `distribute` round, could bring HyperCore's USDC over.
    function _settleOpen() internal {
        uint256 open = _measuring;
        if (open == 0) return;
        _settleCost(open - 1);
        if (emergency && _closeCost[open - 1].held == 0) _measuring = 0;
    }

    /// @dev Settles what withdrawal `id` held back for closing (if anything): its closes' actual cost stays in the
    ///      vault and the rest is owed back to its owner as a new withdrawal record. The cost is measured over the
    ///      whole first round, however many calls it took, and only while nothing but its own orders changed the
    ///      account: from the baseline before its first call, the account's USD where its orders add it
    ///      (`CoreValuation.roundCost`: realised USD of every perp dex with HyperCore vault equity for perp closes,
    ///      spot USDC for token sales, all as of a block's start) must have grown by what its orders add at their send
    ///      blocks' prices, less the cost, and by no more (USDC someone sent keeps the fixed estimate; a place its
    ///      orders do not add to is not read); every perp position and token balance
    ///      must be exactly where its orders, filled in full, leave them; no strict order or leader USD move came
    ///      within `coreCreditBlocks` before the baseline or since, nor any other close or stop step (`closeSends`
    ///      counted from the baseline, before, between or after the round's own calls), funds request or deposit to
    ///      HyperCore; and no funding hour has passed (funding is paid every hour, knowledge M6). Only one
    ///      measurement runs at a time (`_measuring`), and while it does no other withdrawal's closes, no funds
    ///      request and no deposit go out, so only the leader, the stop, a funding hour, a partial fill or a token
    ///      someone sends can spoil it. A window that cannot be measured keeps one fixed estimate (`keep`) from
    ///      every withdrawer alike; a round that sent nothing keeps nothing. Returns whether it settled.
    function _settleCost(uint256 id) internal returns (bool) {
        CloseCost storage hold = _closeCost[id];
        uint256 held = hold.held;
        if (held == 0) return false;
        uint256 sentBlock = hold.sentBlock;
        // A round with more to send settles only after a stop (whose closes spoil its window anyway).
        if (sentBlock >= SENDING && sentBlock != UNMEASURED && !emergency) return false;
        uint256 cost = sentBlock == 0 ? 0 : hold.keep;
        if (sentBlock != 0 && sentBlock < SENDING) {
            if (block.number == sentBlock) return false;
            uint256 window = _creditBlocks();
            uint256 base = hold.baseBlock;
            if (
                lastOrderBlock + window < base && closeSends == hold.closeSends && lastFundsRequestBlock < base
                    && pendingToCoreBlock < base && block.timestamp / 1 hours == hold.sentAt / 1 hours
            ) {
                if (CoreOrders.positionsHash(_active, _trackedSpots) == hold.positions) {
                    // -1: USDC its orders cannot explain arrived; it keeps the fixed estimate.
                    int256 spent = CoreValuation.roundCost(hold, _perpDexes, _coreVaults);
                    if (spent >= 0) cost = Math.min(uint256(spent), held);
                    _landedThrough = uint64(sentBlock);
                } else if (block.number < sentBlock + window) {
                    // The orders may still be on their way (knowledge W5): measure later.
                    return false;
                }
            }
        }
        // The slot frees once the round is out too (or at once after a stop), so no later close of it lands in the
        // next measurement's window.
        if (_measuring == id + 1 && (emergency || _restClosedInRound[id] == withdrawals[id].round)) _measuring = 0;
        delete _closeCost[id];
        totalOwed -= held;
        totalHeld -= held;
        uint256 refund = held - cost;
        uint256 refundId;
        if (refund > 0) {
            Withdrawal storage withdrawal = withdrawals[id];
            refundId = _record(withdrawal.owner, 0, withdrawal.price, refund);
            withdrawals[refundId].tried = true;
        }
        emit CloseCostSettled(id, cost, refund, refundId);
        return true;
    }
}
