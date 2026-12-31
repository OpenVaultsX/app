// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

import {CoreWriterLib} from "@hyper-evm-lib/src/CoreWriterLib.sol";
import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {IOpenVault, IOpenVaultCore, IPlatformTunables, ISpotAllowlist} from "./interfaces/IOpenVault.sol";
import {IReferralRouter} from "./interfaces/IReferralRouter.sol";
import {CoreOrders} from "./libraries/CoreOrders.sol";
import {CoreValuation} from "./libraries/CoreValuation.sol";
import {VaultMath} from "./libraries/VaultMath.sol";
import "./types/Constants.sol" as Constants;
import {
    AssetState,
    CloidPlaced,
    FeeKind,
    PlatformTunables,
    Reading,
    RoundWalk,
    Side,
    TrackedSpot,
    TradingMode,
    Withdrawal
} from "./types/VaultTypes.sol";

/// @title OpenVaultBase
/// @notice Storage, constants and helpers shared by OpenVault, OpenVaultQueue, OpenVaultOps, OpenVaultStop and
///         OpenVaultHolders. All five inherit it unchanged and declare no storage of their own, so the modules' code
///         runs on the vault's storage through DELEGATECALL. Storage is append-only once an implementation is
///         deployed: a new variable goes after the last one.
/// @dev The accounting is one model (ARCHITECTURE.md, "One model"; the formulas in libraries/VaultMath.sol): one asset
///      function A = E − R − O + T + C read from one walk per call (`_read`, `_assetsOf`), priced at one of three
///      sides (`_valueAt`: the mark, an entrant's, a leaver's), one account of USDC in transit to HyperCore with one
///      settle point (`_settleAt`), and withdrawals that fix their amount at the exit price, less a fixed closing
///      charge, once and for all (swing pricing: no payout depends on what an order filled).
abstract contract OpenVaultBase is IOpenVault, ERC20, Initializable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @dev Basis points: 10,000 = 100%.
    uint256 public constant BPS = Constants.BPS;
    /// @dev Millionths: 1,000,000 = 100% (the platform entry fee's unit).
    uint256 public constant PPM = Constants.PPM;
    /// @dev Share price = USDC per whole share with 18 decimals: assets (6 dec) * PRICE_SCALE / shares (18 dec).
    uint256 public constant PRICE_SCALE = Constants.PRICE_SCALE;
    /// @dev Share price at creation: 1 USDC per share (18 decimals).
    uint256 public constant INITIAL_PRICE = Constants.INITIAL_PRICE;
    /// @dev Lowest share price a deposit is taken at (1e-6 USDC).
    uint256 public constant MIN_DEPOSIT_PRICE = Constants.MIN_DEPOSIT_PRICE;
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
    // The smallest deposit or withdrawal, the taker fee a withdrawal's closes pay, the longest trading-key validity and
    // the blocks a CoreWriter action or a USDC credit may take to show on HyperCore (`coreCreditBlocks`, 10 by
    // default: actions are "delayed onchain for up to a few seconds", knowledge W5, and small blocks come every
    // second, W9) are platform parameters: read from the factory when used (`_tunables`, `_creditBlocks`), each
    // within the bounds VaultFactory sets in code.
    /// @dev A withdrawal still unpaid this long after its request, with HyperCore unable to free the USDC, lets
    ///      anyone stop the vault.
    uint256 public constant WITHDRAWAL_GRACE = 1 days;
    /// @dev HyperCore refuses orders below 10 USD (knowledge X9): a position or balance below it is dust.
    uint256 public constant DUST_USD = Constants.MIN_ORDER_USD;
    /// @dev Most perp markets an Agent-mode withdrawal may list for the closing rounds.
    uint256 public constant MAX_WITHDRAW_MARKETS = Constants.MAX_WITHDRAW_MARKETS;
    /// @dev One, as the fraction of every position a closing round closes (`openRound`, `ClosingRound`).
    uint256 public constant FRACTION_ONE = Constants.FRACTION_ONE;
    uint256 internal constant ROUND_BUFFER_BPS = Constants.ROUND_BUFFER_BPS;
    uint256 internal constant MIN_FUNDS_REQUEST_USD = Constants.MIN_FUNDS_REQUEST_USD;
    /// @dev During a stop, anyone's `withdrawFromCore` may run at most this often.
    uint256 public constant FUNDS_REQUEST_DELAY = 10 seconds;
    /// @dev How often the drawdown checkpoint price rolls forward.
    uint256 public constant DRAWDOWN_WINDOW = 1 days;
    /// @dev Furthest below the highest daily checkpoint a slow fall may go before the stop can be called: twice the
    ///      vault's daily limit, at most this (90%), so a wide limit still stops short of the whole peak.
    uint256 public constant DRAWDOWN_PEAK_CAP_BPS = Constants.DRAWDOWN_PEAK_CAP_BPS;
    /// @dev A drawdown counts only if anyone sees it continuously this long: sightings at most a quarter of it apart.
    uint256 public constant PRICE_CONFIRM_DELAY = 10 minutes;
    /// @dev After a stop, an untracked spot token is sold this share at a time (`sellUntrackedSpot`).
    uint256 public constant UNTRACKED_STEP_BPS = Constants.UNTRACKED_STEP_BPS;
    /// @dev After a stop, closing what is left of a market again (`emergencyClose`) waits at least this long.
    uint256 public constant EMERGENCY_STEP_DELAY = Constants.EMERGENCY_STEP_DELAY;
    /// @dev Price band of the closes the stop sends around oracle and mark.
    uint256 public constant EMERGENCY_BAND_START_BPS = Constants.EMERGENCY_BAND_START_BPS;
    /// @dev How much the emergency price band widens each hour after the stop.
    uint256 public constant EMERGENCY_BAND_PER_HOUR_BPS = Constants.EMERGENCY_BAND_PER_HOUR_BPS;
    /// @dev Widest emergency price band.
    uint256 public constant EMERGENCY_PRICE_BAND_BPS = Constants.EMERGENCY_PRICE_BAND_BPS;
    /// @dev Withdrawals a withdrawal pays on the side, at most, before its own work (one that sends a closing round
    ///      in the call: 1); also what `processWithdrawal` pays when it sends a closing round. Their walks over 30
    ///      active assets and every perp dex leave room for about this many payments in 2.5M (measured in
    ///      test/audit/M9_MarketsFitASmallBlock.t.sol, review 2: with 5 and 8 perp dexes a one-call round reached
    ///      2.56M).
    uint256 internal constant ON_THE_SIDE = 3;
    /// @dev Withdrawals a deposit pays on the side, at most: its own transfers, its walk and the payments' close fee
    ///      to the FeeRouter leave room for two in 2.5M (M9, review 16).
    uint256 internal constant DEPOSIT_SIDE = 2;
    /// @dev `processWithdrawal` and `distribute` pay at most this many queued withdrawals per call (a deposit or a
    ///      withdrawal at most ON_THE_SIDE): each payment is a USDC transfer (~50-70k gas with Circle's proxied token),
    ///      within a small block (knowledge W9).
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
    /// @dev Strict mode: most orders (perp closes and token sales) one call of a closing round or of the stop sends; the call stops at the last, and also after looking at CoreOrders.MARKETS_PER_CALL markets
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
    /// @dev The drawdown checkpoint: the exit price (`Side.Exit`) when it last rolled, and the highest such price.
    uint256 public checkpointPrice;
    uint256 public checkpointAt;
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
    /// @dev Payouts the USDC contract refused to send (e.g. a blacklisted owner): kept for the owner to claim, so one
    ///      cannot hold up the queue.
    mapping(address owner => uint256) public unclaimed;
    uint256 public totalUnclaimed;

    /// @dev T, the one account of USDC in transit: sent to HyperCore in `pendingToCoreBlock`, counted from here until
    ///      HyperCore shows it (`_inFlight`: both the account and its main perp dex up by all of it since
    ///      `pendingCoreBase` / `_pendingPerpBase`) and at most until `pendingToCoreUntil`; settled at one point
    ///      (`_settleAt`). One send at a time: nothing goes out before `pendingToCoreUntil`.
    uint256 public pendingToCore;
    uint256 public pendingToCoreBlock;
    int256 public pendingCoreBase;
    int256 internal _pendingPerpBase;
    uint64 public pendingToCoreUntil;

    /// @dev Shares locked in the withdrawal queue and not paid yet (they stay in the supply): all records together,
    ///      and per holder (`locked`; a holder's shares free to withdraw are their balance less these).
    uint256 public lockedShares;
    mapping(address holder => uint256) public locked;
    /// @dev USDC the queue needed at the last call that priced it (`_need`): what a call that sends a strict round's
    ///      chunk, and does not price, sizes the round and the funds request on.
    uint256 public queueNeed;
    uint256 public nextWithdrawalId;
    /// @dev First withdrawal with shares not yet paid.
    uint256 public payHead;
    mapping(uint256 id => Withdrawal) internal withdrawals;
    /// @dev Block the last closing round went out in full (`OpenVaultQueue._sendRound`): the next waits for its
    ///      orders to land (`coreCreditBlocks`), so the shortfall it is sized on is what the last one left.
    uint64 public lastRoundBlock;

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
    /// @dev Strict mode: block and time each client order id was placed at, never cleared (an id is used once).
    mapping(uint128 cloid => CloidPlaced) public cloidPlaced;
    /// @dev Strict mode: the closing round partly sent (its fraction) and how far its calls have walked the active set.
    RoundWalk internal _walk;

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
    /// @dev What the last funds request asked HyperCore for (USDC, 6 decimals; `_bridgeUsdcToEvm`); the order gate
    ///      reads it with `lastFundsRequestBlock` (review 11, R11-2).
    uint256 public lastFundsRequestAmount;
    /// @dev Strict mode: the margin the opening orders since `openMarginBlock` take together (`openMarginInBlock`, a
    ///      credit window at most) and the free USDC the first of them read (`openMarginBase`): the order gate counts
    ///      what has not shown in the positions yet (review 11 R11-2, review 12 R12-5).
    uint256 public openMarginInBlock;
    uint64 public openMarginBlock;
    uint256 public openMarginBase;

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
        int256 nav = _navAt(_coreValue());
        uint256 worth = nav > 0 ? VaultMath.sharesAt(uint256(nav), INITIAL_PRICE) : 0;
        uint256 supply = totalSupply();
        if (worth < supply) {
            // The account can exist before the seed lands (gas HYPE arrives first): far less than the seed means it
            // is still on its way, so wait rather than cut the leader's shares by money that is coming.
            if (supply - worth > VaultMath.sharesAt(MAX_ACTIVATION_CUT, INITIAL_PRICE)) revert NotActivated();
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

    function name() public view override returns (string memory) {
        return _vaultName;
    }

    function symbol() public view override returns (string memory) {
        return _vaultSymbol;
    }

    /*//////////////////////////////////////////////////////////////
                      One asset function, one price
    //////////////////////////////////////////////////////////////*/

    /// @notice USDC on HyperEVM the holders own (E − R): what pays the withdrawal queue first, the rest margin.
    function idleAssets() public view returns (uint256) {
        return _cash();
    }

    /// @dev E − R: the vault's USDC on HyperEVM, without payouts held for owners the USDC contract refused or set
    ///      aside for holders after a stop.
    function _cash() internal view returns (uint256) {
        uint256 balance = usdc.balanceOf(address(this));
        uint256 reserved = totalUnclaimed + distributionOwed;
        return balance > reserved ? balance - reserved : 0;
    }

    /// @dev USDC that can pay withdrawals now or within a block: cash on HyperEVM, USDC on its way to HyperCore this
    ///      block, and free USDC on HyperCore (`coreFree`, `_coreFree` read once by the caller).
    function _freeCash() internal view returns (uint256) {
        return _freeCash(_coreFree());
    }

    function _freeCash(uint256 coreFree) internal view returns (uint256) {
        return _cash() + (pendingToCoreBlock == block.number ? pendingToCore : 0) + coreFree;
    }

    /// @dev One walk over the HyperCore account for this call (knowledge P2: the precompiles show the account as of
    ///      the block's start all block, so one read serves the whole call).
    function _read() internal view returns (Reading memory) {
        return CoreValuation.read(_perpDexes, _trackedSpots, _coreVaults, _active);
    }

    function _coreValue() internal view returns (int256) {
        return CoreValuation.coreValue(_perpDexes, _trackedSpots, _coreVaults);
    }

    /// @dev What the one asset function reads, from `r` and the vault's own books, now.
    function _assetsOf(Reading memory r) internal view returns (VaultMath.Assets memory a) {
        a = VaultMath.Assets({
            evm: usdc.balanceOf(address(this)),
            reserved: totalUnclaimed + distributionOwed,
            transit: _inFlight(r.core),
            core: r.core,
            unsellable: r.unsellable,
            gapUp: r.gapUp,
            gapDown: r.gapDown,
            supply: totalSupply()
        });
    }

    /// @dev A at the mark with the HyperCore account worth `core` (no skew: the share price, the drawdown's reads
    ///      before activation, the buffer).
    function _navAt(int256 core) internal view returns (int256) {
        Reading memory r;
        r.core = core;
        return VaultMath.assets(_assetsOf(r));
    }

    /// @dev The one asset function at `side`: what the shares are worth at the mark (A, which may be 0 or less, as 0),
    ///      what an entrant pays for (A + G⁺) or what a leaver gets (A − G⁻ − U); the last two are 0 while the vault
    ///      is worth nothing at the leaver's side (neither side trades then: `VaultInsolvent`).
    function _valueAt(VaultMath.Assets memory a, Side side) internal pure returns (uint256) {
        if (side == Side.Exit) return VaultMath.exitValue(a);
        if (side == Side.Entry) return VaultMath.entryValue(a);
        int256 nav = VaultMath.assets(a);
        return nav > 0 ? uint256(nav) : 0;
    }

    /// @dev Share price from the NAV now (0 if nothing is left). Before activation it is the price activation will
    ///      set, which the first deposit gets: the account fee HyperCore took from the seed is the leader's (see
    ///      `_activate`).
    function _livePrice() internal view returns (uint256) {
        return _priceAt(_coreValue());
    }

    /// @dev The share price with the HyperCore account worth `core` (`_livePrice` with the account read once).
    function _priceAt(int256 core) internal view returns (uint256) {
        int256 nav = _navAt(core);
        if (nav <= 0) return 0;
        return _priceOf(uint256(nav), totalSupply());
    }

    /// @dev `value / supply` as a price, or INITIAL_PRICE before activation while the seed is short of the supply.
    function _priceOf(uint256 value, uint256 supply) internal view returns (uint256) {
        if (!activated && VaultMath.sharesAt(value, INITIAL_PRICE) < supply) return INITIAL_PRICE;
        return VaultMath.price(value, supply);
    }

    /*//////////////////////////////////////////////////////////////
                          T: USDC in transit
    //////////////////////////////////////////////////////////////*/

    /// @dev USDC sent to HyperCore that HyperCore does not show yet: always within its own block; after that until
    ///      both the HyperCore value `core` and the account value of the main perp dex (where the credit lands,
    ///      knowledge X2) have risen by all of it since it was sent, at most until `pendingToCoreUntil` (the larger
    ///      of `coreCreditBlocks` and IN_FLIGHT_FLOOR_BLOCKS when it was sent; W5). No USDC leaves HyperCore while
    ///      some is on its way in, none is sent in before `pendingToCoreUntil`, and nothing adds to the lists the NAV
    ///      reads meanwhile (`_whenListsFixed`): only PnL, fees and funding, moves within the account and USDC
    ///      someone sends to it move the two. A move within the account lifts at most one of them; to lift both by
    ///      the deposit someone must send at least the deposit, which costs more than pricing shares without it can
    ///      return. A loss in the window keeps the deposit counted until `pendingToCoreUntil` (every pricing call
    ///      waits meanwhile, `_settled`); a gain of all of it misreads a late credit (open risks R5).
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

    /// @dev The one settle point of T: forgets USDC sent to HyperCore once HyperCore shows it or its window ended, so a
    ///      later fall of the HyperCore value (the vault's own transfer out, a loss) can never count it again.
    ///      Returns whether some is still on its way (in its send block: always).
    function _settle() internal returns (bool) {
        if (pendingToCore == 0) return false;
        return _settleAt(_coreValue());
    }

    /// @dev `_settle` with the HyperCore account worth `core`.
    function _settleAt(int256 core) internal returns (bool) {
        if (pendingToCore == 0) return false;
        if (_inFlight(core) != 0) return true;
        pendingToCore = 0;
        return false;
    }

    /// @dev `_settleAt`, and reverts while USDC sent to HyperCore in an earlier block is not shown there yet: it may
    ///      have landed and been lost or moved since, so the NAV cannot be told; shares wait until HyperCore shows it
    ///      or the window ends. Every call that prices shares runs it first.
    function _settled(int256 core) internal {
        if (_settleAt(core) && block.number != pendingToCoreBlock) revert NotReady(pendingToCoreUntil);
    }

    /// @dev Reverts while USDC sent to HyperCore is not seen there yet (`_inFlight` judges its landing by what the
    ///      NAV reads, so nothing may add to that meanwhile): adding a token, a perp dex or a HyperCore vault to the
    ///      lists, reactivating one, and moving money in from places the NAV does not read wait a few blocks.
    function _whenListsFixed() internal {
        if (_settle()) revert NotReady(block.number + 1);
    }

    /// @dev The platform parameters, read from the factory now (one call; see PlatformTunables).
    function _tunables() internal view returns (PlatformTunables memory) {
        return IPlatformTunables(factory).tunables();
    }

    /// @dev HyperEVM blocks a CoreWriter action or a USDC credit may take to show on HyperCore (platform parameter
    ///      `coreCreditBlocks`). A deposit counts as in flight this long at most (at least IN_FLIGHT_FLOOR_BLOCKS),
    ///      shares wait this long after their holder's deposit, a market is not pruned within it of its last order
    ///      (at least PRUNE_FLOOR_BLOCKS), and a withdrawal's closes are read this long after they went out.
    function _creditBlocks() internal view returns (uint256) {
        return _tunables().coreCreditBlocks;
    }

    /// @dev Settles T (reverting while unseen, `_settled`), reads the assets and rolls the drawdown checkpoint daily
    ///      at the exit price (the side worse for a leaver: a mark pushed up for a block cannot raise it; the sighting
    ///      reads the entry side, so a mark pushed down cannot start one), but not while a drawdown is being
    ///      confirmed (the fall would be forgiven). Reverts `VaultInsolvent` while the vault is worth nothing at the
    ///      leaver's side.
    function _sync(Reading memory r) internal returns (VaultMath.Assets memory a, uint256 exit) {
        _settled(r.core);
        a = _assetsOf(r);
        exit = VaultMath.exitValue(a);
        if (exit == 0) revert VaultInsolvent();
        bool confirming = drawdownSeenAt != 0 && block.timestamp <= drawdownLastSeenAt + PRICE_CONFIRM_DELAY / 4;
        if (!confirming && block.timestamp >= checkpointAt + DRAWDOWN_WINDOW) {
            uint256 p = VaultMath.price(exit, a.supply);
            checkpointPrice = p;
            checkpointAt = block.timestamp;
            if (p > peakPrice) peakPrice = p;
            emit Checkpoint(p);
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
        (lastFundsRequestBlock, lastFundsRequestAmount) = (uint64(block.number), total);
        if (fromPerp > 0) CoreWriterLib.transferUsdClass(fromPerp, false);
        CoreWriterLib.bridgeToEvm(USDC_TOKEN, uint256(total) * 100, false);
    }

    /// @dev Asks HyperCore for free USDC (spot minus holds, then withdrawable perp margin) so HyperEVM holds `target`,
    ///      at most once per block and never while USDC is on its way in (HyperCore's value would fall under it and
    ///      count it twice), and returns what it asked for. The USDC lands in the next block; a later call pays with
    ///      it.
    function _requestFunds(uint256 target) internal returns (uint256) {
        return _requestFunds(target, true);
    }

    /// @dev `_requestFunds`; without `sweep` the HIP-3 dexes are left alone (a deposit's request: the main account's
    ///      free USDC, within a small block's gas; `processWithdrawal` sweeps).
    function _requestFunds(uint256 target, bool sweep) internal returns (uint256) {
        if (lastFundsRequestBlock == block.number) return 0;
        uint256 balance = _cash();
        // While shares wait in the queue, HyperEVM keeps at least MIN_FUNDS_REQUEST_USD: a sliver the rounding of a
        // payment leaves is paid from it, not asked for as dust.
        uint256 goal = Math.max(target, lockedShares != 0 ? MIN_FUNDS_REQUEST_USD : 0);
        if (goal <= balance || _settle()) return 0;
        uint256 spotFree = _spotFree();
        uint256 want = goal - balance;
        uint256 amount = Math.min(want, spotFree + PrecompileLib.withdrawable(address(this)));
        uint256 fromPerp = amount - Math.min(amount, spotFree);
        if (amount > 0) _bridgeUsdcToEvm(uint64(fromPerp), uint64(amount));
        emit CoreFundsRequested(msg.sender, uint64(amount));
        // Still short: free USDC on HIP-3 dexes goes to the main perp dex, for the next request a block later. Not
        // counted as asked for: HyperCore moves nothing out of a dex whose collateral is not USDC.
        if (sweep && amount < want) _sweepDexes(want - amount);
        return amount;
    }

    /// @dev Sends USDC on HyperEVM not owed to withdrawers to the perp account, counted as in transit from this block,
    ///      but keeps `liquidityBufferBps` of the NAV on HyperEVM so withdrawals are paid at once, and nothing under
    ///      the exchange minimum (a send of a few units would open a transit window for nothing; review 10, R10-13).
    ///      One transit window at a time: sends nothing before `pendingToCoreUntil` of the last send (so deposits
    ///      every block cannot keep the queue's funds requests waiting on an unseen credit, outside finding #12), nor
    ///      within `coreCreditBlocks` of USDC leaving HyperCore (the account would show the credit against the
    ///      debit): the USDC stays on HyperEVM, where the NAV counts it, until a later deposit or `deployToCore`.
    ///      `core` is the HyperCore account's worth (read once by the caller); `need` what the withdrawal queue needs
    ///      (USDC), which stays on HyperEVM.
    function _deployIdle(int256 core, uint256 need) internal returns (uint256 idle) {
        uint256 out = lastFundsRequestBlock;
        uint256 window = _creditBlocks();
        if (block.number < pendingToCoreUntil || (out != 0 && block.number < out + window)) return 0;
        uint256 cash = _cash();
        idle = VaultMath.deployable(cash > need ? cash - need : 0, _navAt(core), liquidityBufferBps);
        if (idle < DUST_USD) return 0;
        CoreWriterLib.bridgeUsdcToCoreFor(address(this), idle, HLConstants.DEFAULT_PERP_DEX);
        (pendingToCore, pendingToCoreBlock, pendingCoreBase, _pendingPerpBase) =
        (idle, block.number, core, _perpValue());
        pendingToCoreUntil = uint64(block.number + Math.max(window, IN_FLIGHT_FLOOR_BLOCKS));
        emit DeployedToCore(idle);
    }

    /*//////////////////////////////////////////////////////////////
                                 Queue
    //////////////////////////////////////////////////////////////*/

    /// @dev Sends USDC, or keeps it for `to` to claim if the USDC contract refuses (it can blacklist an address).
    function _sendOrHold(address to, uint256 amount) internal {
        (bool ok, bytes memory data) = address(usdc).call(abi.encodeCall(IERC20.transfer, (to, amount)));
        if (ok && (data.length == 0 || abi.decode(data, (bool)))) return;
        unclaimed[to] += amount;
        totalUnclaimed += amount;
        emit PaymentHeld(to, amount);
    }

    /// @dev USDC the queue needs at exit price `pOut`: the shares locked at it. Written to `queueNeed` for the calls
    ///      that do not price.
    function _need(uint256 pOut) internal returns (uint256 need) {
        need = VaultMath.valueOf(lockedShares, pOut);
        queueNeed = need;
    }

    /// @dev What the platform's close fee is charged on (USDC, 6 decimals): the perp positions and the tracked token
    ///      balances the walk `r` read, what the closing rounds close.
    function _closeBase(Reading memory r) internal pure returns (uint256 notional) {
        notional = r.perpNotional;
        for (uint256 i = 0; i < r.spots.length; i++) {
            notional += r.spots[i];
        }
    }

    /// @dev Pays the queue in request order, up to record `id` (at most `limit` records), with the USDC on HyperEVM at
    ///      the call's exit price `pOut`: the head gets as many of its shares as the cash covers at its unit price
    ///      (`pOut` less the record's charge per share; `VaultMath.payableShares`), the performance fee on them (their
    ///      gain at the exit price above the owner's entry, moved to the leader and the platform as shares,
    ///      `_payPerformanceFee`), the rest burned and their worth sent; the next record once the head is done. No
    ///      record is closed with shares left, and nothing is paid 0 but a record whose shares left are worth less
    ///      than a unit of USDC (closed for it, so a sliver the rounding left never blocks the queue); a record whose
    ///      charge is more than the exit price waits. The burn goes past the holder's lock-up (a later deposit's) and
    ///      the leader's minimum (locked shares count as gone). Nothing after a stop: the distribution pays the shares
    ///      left as any holder's. Returns what record `id` got in this call and whether it is done.
    function _payInOrder(uint256 id, uint256 limit, uint256 pOut, uint256 notional)
        internal
        returns (uint256 paidTo, bool doneTo)
    {
        if (emergency || pOut == 0) return (0, false);
        uint256 balance = _cash();
        uint256 head = payHead;
        uint256 end = Math.min(_through(id, nextWithdrawalId), head + limit);
        PayCtx memory ctx = PayCtx(pOut, notional, _tunables().takerFeeBps, 0, 0);
        uint256 fees;
        for (; head < end; head++) {
            (uint256 assets, bool done, bool any) = _payRecord(head, ctx, balance);
            if (!any) break;
            balance -= assets + ctx.closeFee;
            fees += ctx.closeFee;
            if (head == id) (paidTo, doneTo) = (assets, done);
            if (!done) break;
        }
        payHead = head;
        // The call's close fees to the FeeRouter in one transfer.
        if (fees != 0) _sendOrHold(feeRouter, fees);
    }

    /// @dev What a call's payments are priced on: its exit price, the positions and tracked balances the fees are
    ///      charged on, and the platform's taker fee rate (the round fee's); `closeFee` and `roundFee` are the last
    ///      payment's (`_paymentFees`).
    struct PayCtx {
        uint256 pOut;
        uint256 notional;
        uint16 takerBps;
        uint256 closeFee;
        uint256 roundFee;
    }

    /// @dev One record's payment in `_payInOrder` (see there): record `id` at exit price `ctx.pOut` from `balance`
    ///      USDC, less the platform's close fee on the paid shares' part of `ctx.notional` (`VaultMath.closeFee`, off
    ///      the payout; the caller sends the call's fees to the FeeRouter in one transfer) and, once a closing round
    ///      went out in the request's block or later (`lastRoundBlock >= requestedBlock`, the request's own call's
    ///      round included), the round fee (`VaultMath.roundFee`: the taker fee on the paid part's slice, for the stayers' part of the
    ///      supply), which stays with the holders. Returns what the owner was paid, the close fee, whether the
    ///      record is done, and whether anything was done for it (a record already done counts as such: the walk
    ///      moves on).
    function _payRecord(uint256 id, PayCtx memory ctx, uint256 balance)
        private
        returns (uint256 assets, bool done, bool any)
    {
        (ctx.closeFee, ctx.roundFee) = (0, 0);
        Withdrawal storage w = withdrawals[id];
        uint256 unpaid = w.shares - w.paidShares;
        if (unpaid == 0) return (0, true, true);
        uint256 shares = VaultMath.payableShares(unpaid, balance, ctx.pOut);
        if (shares == 0) return (0, false, false);
        address owner = w.owner;
        uint256 fee = VaultMath.perfFeeShares(
            shares, entryPrice[owner], ctx.pOut, performanceFeeBps, owner == leader || owner == feeRouter
        );
        assets = _paymentFees(ctx, w.requestedBlock, shares, VaultMath.valueOf(shares - fee, ctx.pOut));
        if (assets == 0 && shares != unpaid) return (0, false, false);
        if (fee != 0) _payPerformanceFee(owner, fee, ctx.pOut);
        ERC20._update(owner, address(0), shares - fee);
        locked[owner] -= shares;
        lockedShares -= shares;
        w.paidShares += uint128(shares);
        w.paidAssets += SafeCast.toUint128(assets);
        done = shares == unpaid;
        any = true;
        _sendOrHold(owner, assets);
        emit WithdrawalPaid(id, owner, shares, assets, ctx.closeFee, ctx.roundFee, done);
    }

    /// @dev The fees off a payment of `shares` worth `payout`: the platform's close fee (`VaultMath.closeFee`) and,
    ///      once a closing round went out in the request's block or later (`lastRoundBlock >= requestedBlock`: the
    ///      request's own call's round counts, so does one another call sent earlier in the same block, block
    ///      granularity being what the vault keeps), the round fee (`VaultMath.roundFee`), written to `ctx`. Returns
    ///      what is left for the owner.
    function _paymentFees(PayCtx memory ctx, uint64 requestedBlock, uint256 shares, uint256 payout)
        private
        view
        returns (uint256)
    {
        uint256 supply = totalSupply();
        ctx.closeFee = VaultMath.closeFee(ctx.notional, closeFeeBps, shares, supply, payout);
        payout -= ctx.closeFee;
        if (lastRoundBlock >= requestedBlock) {
            ctx.roundFee = VaultMath.roundFee(ctx.notional, ctx.takerBps, shares, supply, lockedShares, payout);
            payout -= ctx.roundFee;
        }
        return payout;
    }

    /// @dev One past `id`, at most `next`: the end of a range "up to and including `id`".
    function _through(uint256 id, uint256 next) internal pure returns (uint256) {
        return id < next ? id + 1 : next;
    }

    /// @dev Locks `shares` of the caller in the withdrawal queue, last in the payment order.
    function _record(uint256 shares) internal returns (uint256 id) {
        id = nextWithdrawalId++;
        Withdrawal storage w = withdrawals[id];
        w.owner = msg.sender;
        w.requestedAt = uint64(block.timestamp);
        w.requestedBlock = uint64(block.number);
        w.shares = SafeCast.toUint128(shares);
        locked[msg.sender] += shares;
        lockedShares += shares;
    }

    /// @dev Moves `fee` performance-fee shares of `holder`'s withdrawal at exit `price` from the holder to the leader
    ///      and the platform. The holder's own referrer, if any, gets their part of the platform's shares, which they
    ///      hold as a depositor who bought them at this price would (no exemption: they pay the fee on gains above
    ///      it). ERC20._update: past the no-transfer rule and the holder's lock (the fee is not the holder cashing
    ///      out); the referrer's shares come with no lock or wait, as a trading fee's do (OpenVaultOps._moveTradeFee).
    function _payPerformanceFee(address holder, uint256 fee, uint256 price) internal {
        address referrer = _referrerFor(holder);
        (uint256 referralShares, uint256 platformShares, uint256 leaderShares) =
            VaultMath.referralSplit(fee, platformFeeShareBps, referralPerfShareBps, referrer != address(0));
        if (referralShares > 0) {
            entryPrice[referrer] = _blendedEntry(referrer, referralShares, price);
            ERC20._update(holder, referrer, referralShares);
            _addHolder(referrer);
            emit ReferralSharesPaid(referrer, holder, referralShares, price);
        }
        if (platformShares > 0) {
            ERC20._update(holder, feeRouter, platformShares);
            _addHolder(feeRouter);
        }
        ERC20._update(holder, leader, leaderShares);
        emit PerformanceFeeTaken(holder, leaderShares, platformShares, price);
    }

    /*//////////////////////////////////////////////////////////////
                                Markets
    //////////////////////////////////////////////////////////////*/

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
    ///      pricing) reads it; a HIP-3 perp's dex too, where its margin and PnL sit.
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

    function _bridgeHypeForGas(uint256 amount) internal {
        CoreWriterLib.bridgeToCore(HLConstants.hypeTokenIndex(), amount);
        emit CoreGasFunded(amount);
    }

    /*//////////////////////////////////////////////////////////////
                             Shares, fees
    //////////////////////////////////////////////////////////////*/

    /// @dev Locked shares do not move; the leader cannot drop below the minimum share by moving or burning shares.
    ///      After a stop shares leave only through `distribute`, which pays every holder at one price. The fees paid
    ///      in shares (the performance fee held and then moved by a withdrawal's resolution, `_payPerformanceFee`; a
    ///      strict vault's trading fee in the order, OpenVaultOps._chargeTradeFee) and the shares a resolution gives
    ///      back move with ERC20._update, past these checks: a fee is not its payer cashing out, and the trading fee
    ///      keeps the minimum share by its own count.
    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && block.timestamp < lockedUntil[from]) revert SharesLocked(lockedUntil[from]);
        // As on Hyperliquid's vaults, shares are not a token people pass around: one could otherwise net a loss against
        // another holder's gain, or hand shares to the leader (who pays no fee) to skip it.
        if (from != address(0) && to != address(0)) revert SharesNotTransferable();
        super._update(from, to, value);
        if (from == leader) _requireLeaderShare(0);
    }

    /// @dev Reverts unless the leader holds at least the minimum share of the vault once the shares locked in the
    ///      withdrawal queue are gone (theirs and everyone's: a queued share leaves at the next payment) and `minted`
    ///      more shares are out (a deposit's).
    function _requireLeaderShare(uint256 minted) internal view {
        if (minLeaderShareBps == 0) return;
        uint256 own = balanceOf(leader) - locked[leader];
        if (own * BPS < (totalSupply() - lockedShares + minted) * minLeaderShareBps) {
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
        return VaultMath.blendedEntry(balanceOf(holder), entryPrice[holder], shares, price);
    }

    /// @dev Whom a platform fee paid by `payer` is shared with: their own active referrer (the router's binding, for
    ///      every vault); the leader without one, the vault's leader referrer while that binding lasts. So the leader
    ///      referrer earns from the fees the leader pays alone (the creation fee, the trading fee, the leader's own
    ///      entry fee) and a depositor without a referrer of their own shares with nobody: the platform keeps the
    ///      whole fee. Nobody when that would be the payer (a referral of oneself earns nothing). Also until when
    ///      `payer` pays no platform entry fee (`discountUntil`, 0: no discount), from the router.
    function _referralOf(address payer) internal view returns (address referrer, uint64 discountUntil) {
        (referrer,, discountUntil) = IReferralRouter(referralRouter).referralOf(payer);
        if (referrer == address(0) && payer == leader) referrer = _activeLeaderReferrer();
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

    /*//////////////////////////////////////////////////////////////
                                Emergency
    //////////////////////////////////////////////////////////////*/

    /// @dev Price band of an emergency closing step: narrow at first, wider with time up to the maximum.
    function _emergencyBand() internal view returns (uint256) {
        return VaultMath.emergencyBand(block.timestamp - emergencyAt);
    }

    /// @dev Stops the vault for good: no deposits, withdrawal requests, orders or new API keys; the key is revoked.
    function _enterEmergency(uint8 reason) internal {
        emergency = true;
        emergencyAt = uint64(block.timestamp);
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
}
