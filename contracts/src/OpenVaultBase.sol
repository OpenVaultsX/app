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
    CloseCost,
    PlatformParams,
    TrackedSpot,
    TradingMode,
    VaultParams,
    VaultState,
    Withdrawal
} from "./types/VaultTypes.sol";

/// @title OpenVaultBase
/// @notice Storage, constants and helpers shared by OpenVault, OpenVaultQueue and OpenVaultOps. All three inherit it
///         unchanged and declare no storage of their own, so the modules' code runs on the vault's storage through
///         DELEGATECALL.
abstract contract OpenVaultBase is IOpenVault, ERC20, Initializable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @dev Basis points: 10,000 = 100%.
    uint256 public constant BPS = 10_000;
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
    uint64 public constant USDC_TOKEN = 0;
    /// @dev Smallest withdrawal, 10 USDC, unless it takes all of the holder's shares.
    uint256 public constant MIN_WITHDRAWAL = 10e6;
    /// @dev A withdrawal still unpaid this long after its request, with HyperCore unable to free the USDC, lets
    ///      anyone stop the vault.
    uint256 public constant WITHDRAWAL_GRACE = 1 days;
    /// @dev A holder's withdrawals above this share of their own position (within UNCLOSED_WINDOW) close their share of
    ///      positions, so the ones who stay are not left with the leverage of a vault whose free margin walked out.
    uint256 public constant UNCLOSED_WITHDRAWAL_BPS = 1000;
    /// @dev Hyperliquid's base taker fee, rounded up: part of what a withdrawer pays for closing their share.
    uint256 public constant TAKER_FEE_BPS = 5;
    /// @dev Widest price band a closing round may use: each retry round widens the band by `closeSlippageBps`, up to
    ///      this (VaultFactory.MAX_CLOSE_SLIPPAGE_BPS).
    uint256 public constant CLOSE_SLIPPAGE_CAP_BPS = 300;
    /// @dev HyperEVM blocks a CoreWriter action or a CoreDepositWallet credit may take to show on HyperCore: actions
    ///      are "delayed onchain for up to a few seconds" (knowledge W5) and small blocks come every second (W9), so
    ///      10 blocks is about twice "a few seconds". A deposit counts as in flight this long at most, and a
    ///      withdrawal's closing cost is measured within this many blocks of sending its closes.
    uint256 public constant CORE_CREDIT_BLOCKS = 10;
    /// @dev HyperCore refuses orders below 10 USD (knowledge X9): a position or balance below it is dust.
    uint256 public constant DUST_USD = 10e6;
    /// @dev A new closing round for a withdrawal waits this long after the last one, so queued orders can land.
    uint256 public constant CLOSE_RETRY_DELAY = 30 seconds;
    /// @dev Retries close what is missing plus this margin.
    uint256 public constant CLOSE_RETRY_BUFFER_BPS = 1000;
    /// @dev During a stop, anyone's `withdrawFromCore` may run at most this often.
    uint256 public constant FUNDS_REQUEST_DELAY = 10 seconds;
    /// @dev How often the drawdown checkpoint price rolls forward.
    uint256 public constant DRAWDOWN_WINDOW = 1 days;
    /// @dev A drawdown counts only if anyone sees it continuously this long: sightings at most a quarter of it apart.
    uint256 public constant PRICE_CONFIRM_DELAY = 10 minutes;
    /// @dev Longest a strict-mode trading key stays valid (Hyperliquid's API wallets: 180 days).
    uint256 public constant MAX_TRADER_TTL = 180 days;
    /// @dev After a stop, an untracked spot token is sold this share at a time (`sellUntrackedSpot`).
    uint256 public constant UNTRACKED_STEP_BPS = 2500;
    /// @dev After a stop, closing what is left of a market again (`emergencyClose`) waits at least this long.
    uint256 public constant EMERGENCY_STEP_DELAY = 1 minutes;
    /// @dev Price band of the closes the stop sends around oracle and mark.
    uint256 public constant EMERGENCY_BAND_START_BPS = 50;
    /// @dev How much the emergency price band widens each hour after the stop.
    uint256 public constant EMERGENCY_BAND_PER_HOUR_BPS = 50;
    /// @dev Widest emergency price band.
    uint256 public constant EMERGENCY_PRICE_BAND_BPS = 500;
    /// @dev A holder's withdrawals that close nothing may take at most UNCLOSED_WITHDRAWAL_BPS of their position within
    ///      this window in total, so splitting one into many small ones does not get around the rule.
    uint256 public constant UNCLOSED_WINDOW = 1 days;
    /// @dev Pays at most this many withdrawals per call, so a long queue fits in a block.
    uint256 public constant MAX_PER_CALL = 30;
    /// @dev Most markets a strict vault can list: a withdrawal and the stop close all of them in one transaction,
    ///      which must fit a small HyperEVM block (3M gas, knowledge W9). A withdrawal closing 6 markets is about 2.2M
    ///      at the precompile and CoreWriter costs of W9 (test/audit/M9_MarketsFitASmallBlock.t.sol), 8 about 2.6M.
    uint256 public constant MAX_MARKETS = 6;
    /// @dev Order asset ids: perps below 10000, spot pairs 10000 + spot index, HIP-3 perps from 100000.
    uint32 public constant SPOT_ASSET_OFFSET = 10_000;
    /// @dev HIP-3 perps have order asset ids 100000 + dex * 10000 + index.
    uint32 public constant HIP3_ASSET_OFFSET = 100_000;
    /// @dev Strict mode: most perp notional the vault may hold or have on its way, in basis points of its NAV. With no
    ///      cap, orders each within the per-order limit could add up to the market's top leverage, where a mark pushed
    ///      a few percent liquidates the account at prices no band checks.
    uint256 public constant MAX_EXPOSURE_BPS = 30_000;
    /// @dev Most perp dexes (main and HIP-3) the NAV counts.
    uint256 public constant MAX_PERP_DEXES = 8;
    /// @dev Strict mode: most of the NAV one HIP-3 dex may hold, so a deployer who misbehaves (H3) costs at most this.
    uint256 public constant HIP3_MAX_SHARE_BPS = 2500;
    /// @dev Most spot tokens the NAV counts.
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
    uint16 public closeSlippageBps;
    uint16 public priceBandBps;
    uint16 public maxOrderNotionalBps;

    address public feeRouter;
    uint16 public platformFeeShareBps;
    address public builder;
    uint64 public builderMaxFeeRate;
    uint16 public platformEntryFeeBps;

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
    /// @dev Last emergency step for tracked spot and HyperCore vault balances, and per perp market.
    uint64 public lastEmergencyCloseAt;
    mapping(uint32 asset => uint64) public emergencyClosedAt;
    uint64 public lastFundsRequestAt;
    /// @dev Block of the queue's last request for USDC from HyperCore: the precompiles still show the balances from
    ///      before it, so a second request in the same block would count the same free USDC again.
    uint64 public lastFundsRequestBlock;
    /// @dev Each holder's withdrawals made without closing within their current UNCLOSED_WINDOW (USDC), and when it
    ///      started.
    mapping(address holder => uint256) public unclosedOut;
    mapping(address holder => uint64) public unclosedSince;
    /// @dev Payouts and refunds the USDC contract refused to send (e.g. a blacklisted owner): kept for the owner to
    ///      claim, so one cannot hold up the queue.
    mapping(address owner => uint256) public unclaimed;
    uint256 public totalUnclaimed;

    /// @dev USDC sent to HyperCore, last in `pendingToCoreBlock`, and the HyperCore value before it was sent. Until
    ///      HyperCore shows it (its value up by at least half of it), for at most CORE_CREDIT_BLOCKS, the money is on
    ///      neither side and is counted from here.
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
    /// @dev Until when a holder's shares cannot be withdrawn or moved (their latest deposit plus the lock-up).
    mapping(address holder => uint64) public lockedUntil;
    /// @dev Block of each holder's latest deposit: shares wait CORE_CREDIT_BLOCKS before they can be withdrawn, so
    ///      nobody leaves while their own deposit may still be on its way to HyperCore.
    mapping(address holder => uint64) public depositBlock;
    /// @dev Revocations so far: each emergency revocation registers a fresh, never-used address as the agent.
    uint32 public revocations;

    uint32[] internal _markets;
    uint32[] internal _perpDexes;
    TrackedSpot[] internal _trackedSpots;
    address[] internal _coreVaults;
    mapping(uint32 asset => bool) public isMarket;
    mapping(uint32 dex => bool) internal _isPerpDex;
    mapping(uint64 token => bool) internal _isTrackedSpot;
    mapping(address vault => bool) internal _isCoreVault;
    /// @dev Strict-mode spot market (10000 + spot index) => perp asset index + 1 whose oracle bands its orders.
    mapping(uint32 asset => uint32 oracle) internal _spotOracle;

    /// @dev Last sighting of the drawdown (`triggerEmergency`): sightings more than PRICE_CONFIRM_DELAY / 4 apart start
    ///      the confirmation again.
    uint64 public drawdownLastSeenAt;
    /// @dev First block a confirmation in progress saw the price back above the limit: only a price that stays up for
    ///      CORE_CREDIT_BLOCKS forgets the drawdown, so a moment's lift cannot.
    uint64 public drawdownClearBlock;
    /// @dev Block of the last move of USDC to a HIP-3 dex (`moveDexUsdc`).
    uint64 public lastDexMoveBlock;
    /// @dev Strict mode: notional of the opening perp IOCs sent within CORE_CREDIT_BLOCKS of `recentOpenBlock` and the
    ///      perp notional when the first of them was sent (what the positions grew by since shows what landed), and
    ///      of each resting opening order by its client id until `cancelOrder` releases it (filled or not, so a filled
    ///      one counts twice until then). Both count towards MAX_EXPOSURE_BPS.
    uint256 public recentOpen;
    uint256 public recentOpenBase;
    uint64 public recentOpenBlock;
    uint256 public restingOpen;
    mapping(uint128 cloid => uint256) public restingOpenOf;
    /// @dev Block the vault was created in: Agent-mode `trackSpot` takes only spot pairs the factory set before it.
    uint64 public createdBlock;

    /// @dev For measuring closing costs (Strict mode): the blocks of the last strict order and of the last closing
    ///      orders, a count of closing sends, and perp USD the contract moved from the perp dexes to spot.
    uint64 public lastOrderBlock;
    uint64 public lastCloseBlock;
    uint64 public closeSends;
    uint256 public perpOut;
    /// @dev Block of the last move of perp USD to spot, the one before it, and `perpOut` before that block's moves:
    ///      precompiles show the account as of the block's start, so a closing cost is measured against `perpOut`
    ///      as of then too.
    uint64 public perpOutBlock;
    uint64 internal _perpOutPrevBlock;
    uint256 internal _perpOutStart;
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
    ///      so nobody has to send `activate` first. Before that block every such call reverts.
    function _whenActivated() internal {
        if (activated) return;
        if (!PrecompileLib.coreUserExists(address(this))) revert NotActivated();
        _activate();
    }

    /// @dev Sets the account to standard mode (separate spot and perp balances, which the NAV assumes), approves the
    ///      builder and registers the API key. It always runs before
    ///      the call that triggered it does anything, so nobody but the leader (and a platform fee share, if a gift
    ///      lifted the price before) holds shares yet and nothing has been traded. HyperCore takes a fee for the new
    ///      account out of the seed; the leader's shares are cut to what is left, so the share price starts at
    ///      INITIAL_PRICE and the fee does not show as the vault's loss. The amount is read from the account itself.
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

        CoreWriterLib.setAbstraction(address(this), 1);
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
            || price * BPS < peakPrice * (BPS - Math.min(2 * uint256(maxDrawdownBps), 9000));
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
        int256 core = CoreValuation.coreValue(_perpDexes, _trackedSpots, _coreVaults);
        return int256(_cash() + _inFlight(core)) - int256(totalOwed) + core;
    }

    /// @dev Forgets USDC sent to HyperCore once HyperCore shows it or the window ends, so a later fall of the HyperCore
    ///      value (the vault's own transfer out, a loss) can never count it again. Returns whether some is still on
    ///      its way.
    function _settleInFlight() internal returns (bool) {
        if (pendingToCore == 0) return false;
        if (_inFlight(CoreValuation.coreValue(_perpDexes, _trackedSpots, _coreVaults)) != 0) return true;
        pendingToCore = 0;
        return false;
    }

    /// @dev USDC sent to HyperCore that HyperCore does not show yet: always within its own block; after that while the
    ///      HyperCore value `core` has not risen by half of it, for at most CORE_CREDIT_BLOCKS (knowledge W5, X2). No
    ///      USDC leaves HyperCore while some is on its way in, and none is sent in within CORE_CREDIT_BLOCKS of USDC
    ///      leaving, so `core` moves only by the vault's trading meanwhile.
    function _inFlight(int256 core) internal view returns (uint256) {
        uint256 sentIn = pendingToCoreBlock;
        if (block.number == sentIn) return pendingToCore;
        if (block.number < sentIn + CORE_CREDIT_BLOCKS && core < pendingCoreBase + int256(pendingToCore / 2)) {
            return pendingToCore;
        }
        return 0;
    }

    /// @dev Reads NAV and rolls the drawdown checkpoint daily, but not while a drawdown is being confirmed (the fall
    ///      would be forgiven). Reverts while USDC sent to HyperCore in an earlier block is not shown there yet.
    function _sync() internal returns (uint256 nav, uint256 supply, uint256 price) {
        // A deposit sent in an earlier block that HyperCore does not show yet may have landed and been lost or moved
        // since, so the NAV cannot be told: shares wait until HyperCore shows it or the window ends.
        if (_settleInFlight() && block.number != pendingToCoreBlock) {
            revert NotReady(pendingToCoreBlock + CORE_CREDIT_BLOCKS);
        }
        int256 signedNav = _netAssets();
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
        PrecompileLib.SpotBalance memory spot = PrecompileLib.spotBalance(address(this), USDC_TOKEN);
        return (spot.total > spot.hold ? spot.total - spot.hold : 0) / 100 + PrecompileLib.withdrawable(address(this));
    }

    /// @param fromPerp Perp USD moved to spot first. @param total Spot USDC sent to HyperEVM (both 6 decimals).
    function _bridgeUsdcToEvm(uint64 fromPerp, uint64 total) internal {
        lastFundsRequestBlock = uint64(block.number);
        if (fromPerp > 0) {
            _addPerpOut(fromPerp);
            CoreWriterLib.transferUsdClass(fromPerp, false);
        }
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
    ///      at most once per block and never while a deposit is on its way in, and returns what it asked for. The USDC
    ///      lands in the next block; a later call pays with it.
    function _requestFunds(uint256 target) internal returns (uint256) {
        if (lastFundsRequestBlock == block.number) return 0;
        uint256 balance = _cash();
        if (target <= balance || _settleInFlight()) return 0;
        PrecompileLib.SpotBalance memory spot = PrecompileLib.spotBalance(address(this), USDC_TOKEN);
        uint256 spotFree = (spot.total > spot.hold ? spot.total - spot.hold : 0) / 100;
        uint256 amount = Math.min(target - balance, spotFree + PrecompileLib.withdrawable(address(this)));
        if (amount > 0) _bridgeUsdcToEvm(uint64(amount - Math.min(amount, spotFree)), uint64(amount));
        emit CoreFundsRequested(msg.sender, uint64(amount));
        // Still short: free USDC on HIP-3 dexes goes to the main perp dex, for the next request a block later. Not
        // counted as asked for: HyperCore moves nothing out of a dex whose collateral is not USDC.
        if (amount < target - balance) _sweepDexes(target - balance - amount);
        return amount;
    }

    /// @dev Records `usd` of perp USD moved to spot, keeping the count as of this block's start.
    function _addPerpOut(uint256 usd) internal {
        if (perpOutBlock != block.number) {
            (_perpOutPrevBlock, perpOutBlock, _perpOutStart) = (perpOutBlock, uint64(block.number), perpOut);
        }
        perpOut += usd;
    }

    function _registerAgent(address newAgent) internal {
        if (usedAgent[newAgent]) revert AgentReused(newAgent);
        usedAgent[newAgent] = true;
        agent = newAgent;
        CoreWriterLib.addApiWallet(newAgent, AGENT_NAME);
        emit AgentSet(newAgent);
    }

    /// @dev Strict-mode markets are fixed at creation: validator-operated perps (asset ids below 10000) and the spot
    ///      pairs the factory allows, each tracked in the NAV and banded by the oracle of the same coin's perp. HIP-3
    ///      perps, whose oracle the dex deployer sets, and any other spot pair are refused.
    function _addMarket(uint32 asset) internal {
        if (isMarket[asset]) return;
        if (asset >= HIP3_ASSET_OFFSET) {
            // A HIP-3 perp of a dex the platform allows: its dex balance then counts in the NAV.
            uint32 dex = (asset - HIP3_ASSET_OFFSET) / 10_000;
            if (!ISpotAllowlist(factory).hip3Dex(dex)) revert MarketNotAllowed(asset);
            _trackPerpDex(dex);
        } else if (asset >= SPOT_ASSET_OFFSET) {
            uint64 spotIndex = asset - SPOT_ASSET_OFFSET;
            uint32 oracle = ISpotAllowlist(factory).spotOracle(spotIndex);
            if (oracle == 0) revert MarketNotAllowed(asset);
            _spotOracle[asset] = oracle;
            _trackSpot(CoreValuation.spotToken(spotIndex), spotIndex, oracle);
        } else {
            // A perp id HyperCore does not know would make every position read, and so every close, revert.
            PrecompileLib.perpAssetInfo(asset);
        }
        if (_markets.length >= MAX_MARKETS) revert TooMany();
        isMarket[asset] = true;
        _markets.push(asset);
        emit MarketAdded(asset);
    }

    /// @dev Counts perp dex `dex` in the NAV (reading it once, so one that does not exist reverts here).
    function _trackPerpDex(uint32 dex) internal {
        if (_isPerpDex[dex]) return;
        if (_perpDexes.length >= MAX_PERP_DEXES) revert TooMany();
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

    function _trackSpot(uint64 token, uint64 spotIndex, uint32 oracle) internal {
        CoreValuation.trackSpot(_trackedSpots, _isTrackedSpot, TrackedSpot(token, spotIndex, oracle), MAX_TRACKED_SPOTS);
    }

    /// @dev Sends USDC on HyperEVM not owed to withdrawers to the perp account, counted as in flight this block, but
    ///      keeps `liquidityBufferBps` of the NAV on HyperEVM so withdrawals are paid at once. Sends nothing while USDC
    ///      sent in an earlier block is still on its way in, or within CORE_CREDIT_BLOCKS of USDC leaving HyperCore:
    ///      the USDC stays on HyperEVM, where the NAV counts it, until a later deposit or `deployToCore`. Sends in the
    ///      same block add up against one baseline, since the precompiles show the same account all block.
    function _deployIdle() internal returns (uint256 idle) {
        bool sameBlock = pendingToCore != 0 && pendingToCoreBlock == block.number;
        uint256 out = lastFundsRequestBlock;
        if (!sameBlock && (_settleInFlight() || (out != 0 && block.number < out + CORE_CREDIT_BLOCKS))) return 0;
        idle = idleAssets();
        if (liquidityBufferBps > 0 && idle > 0) {
            int256 nav = _netAssets();
            uint256 keep = nav > 0 ? uint256(nav) * liquidityBufferBps / BPS : 0;
            idle = idle > keep ? idle - keep : 0;
        }
        if (idle == 0) return 0;
        CoreWriterLib.bridgeUsdcToCoreFor(address(this), idle, HLConstants.DEFAULT_PERP_DEX);
        if (!sameBlock) pendingCoreBase = CoreValuation.coreValue(_perpDexes, _trackedSpots, _coreVaults);
        pendingToCore += idle;
        pendingToCoreBlock = block.number;
        emit DeployedToCore(idle);
    }

    function _bridgeHypeForGas(uint256 amount) internal {
        CoreWriterLib.bridgeToCore(HLConstants.hypeTokenIndex(), amount);
        emit CoreGasFunded(amount);
    }

    /// @dev Locked shares do not move; the leader cannot drop below the minimum share by moving or burning shares.
    ///      After a stop shares leave only through `distribute`, which pays every holder at one price.
    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && block.timestamp < lockedUntil[from]) {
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

    /// @dev Share price from the NAV now (0 if nothing is left). Before
    ///      activation it is the price activation will set, which the first deposit gets: the account fee HyperCore
    ///      took from the seed is the leader's (see `_activate`).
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
