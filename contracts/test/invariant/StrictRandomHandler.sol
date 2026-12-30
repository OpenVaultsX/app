// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Test} from "forge-std/Test.sol";
import {Vm, VmSafe} from "forge-std/Vm.sol";
import {console} from "forge-std/console.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {VaultFactory} from "../../src/VaultFactory.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {IReferralRouter} from "../../src/interfaces/IReferralRouter.sol";
import {BPS, HIP3_ASSET_OFFSET, SPOT_ASSET_OFFSET} from "../../src/types/Constants.sol";
import {AssetState, PlatformTunables, TrackedSpot, Withdrawal} from "../../src/types/VaultTypes.sol";
import {MockCoreDepositWallet} from "../mocks/MockCoreDepositWallet.sol";
import {ChaosCoreWriter, FillRec, OrderRec, PxStub, SIM_CORE, SIM_WRITER, SimHyperCore} from "./StrictRandomSim.sol";

/// @notice Random actions by many depositors, the leader, the trading key and outsiders against one strict (Public)
///         vault holding many markets, while prices move and HyperCore runs orders late, refuses actions and ignores
///         cancels. Nothing in the handler reverts on a broken rule (the campaign runs with fail_on_revert = false):
///         every rule that breaks is recorded (`violations`, `firstViolation`) and the invariant asserts none did.
///         See StrictRandomInvariants.t.sol for the list of rules.
contract StrictRandomHandler is Test {
    uint256 internal constant PRICE_SCALE = 1e30;
    uint64 public constant BASE_PX = 250_000;
    /// @dev Chain gas a call may use (a small HyperEVM block, knowledge W9) and the platform's own budget under it.
    uint256 public constant CHAIN_GAS_LIMIT = 3_000_000;
    uint256 public constant CHAIN_GAS_BUDGET = 2_500_000;
    /// @dev M9 estimator constants (test/utils/ManyMarketsGasBase.sol).
    uint256 internal constant CW_GAS = 30_000;
    uint256 internal constant CDW_GAS = 80_000;
    uint256 internal constant USDC_PROXY_GAS = 40_000;
    uint256 internal constant FAILED_READ_GAS = 30_000;

    // Call kinds (also the CoreWriter tag of the orders they send).
    uint8 internal constant K_DEPOSIT = 1;
    uint8 internal constant K_WITHDRAW = 2;
    uint8 internal constant K_PROCESS = 3;
    uint8 internal constant K_UNUSED = 4;
    uint8 internal constant K_ORDER = 5;
    uint8 internal constant K_CANCEL = 6;
    uint8 internal constant K_PRUNE = 7;
    uint8 internal constant K_REACTIVATE = 8;
    uint8 internal constant K_STOP = 9;
    uint8 internal constant K_ECLOSE = 10;
    uint8 internal constant K_DISTRIBUTE = 11;
    uint8 internal constant K_OTHER = 12;
    uint8 internal constant KINDS = 13;

    /// @dev OpenVaultStop.REACTIVATE_PAST_MAX_BPS (internal): past MAX_ACTIVE a token comes back only if worth this
    ///      share of the NAV (1%).
    uint256 internal constant REACTIVATE_PAST_MAX_BPS = 100;
    /// @dev Longest delay `chaos` gives an order (seconds; one block a second).
    uint256 internal constant MAX_CHAOS_DELAY = 40;
    /// @dev Most pay rounds the liveness drive runs before it calls a withdrawal stuck, and most distribution rounds.
    uint256 internal constant PAY_ROUNDS = 120;
    uint256 internal constant DIST_ROUNDS = 60;

    OpenVault public immutable vault;
    VaultFactory public immutable factory;
    IERC20 internal immutable usdc;
    SimHyperCore internal immutable core;
    ChaosCoreWriter internal immutable writer;
    PxStub internal immutable oracle;
    address public immutable leader;
    address public immutable trader;
    address internal immutable platformOwner;
    address internal immutable feeRouter;

    address[] public depositors;
    address[] public outsiders;
    uint32[] public perps;
    uint32[] public spotAssets;
    mapping(uint32 asset => uint64 token) public spotToken;
    mapping(uint32 asset => uint32 perp) public spotOraclePerp;

    // ---------------------------------------------------------------- violations

    uint256 public violations;
    string public firstViolation;
    uint256 public step;
    mapping(bytes32 what => uint256) public violationCount;
    /// @dev Categories a regression test already pins: counted, not failed, so the campaign goes on with the others.
    mapping(bytes32 what => bool) public tolerated;

    // ---------------------------------------------------------------- withdrawals

    struct WGhost {
        address owner;
        /// @dev What it was owed when made (provisional), the fixed closing charge, the shares burned and the
        ///      performance-fee shares the vault holds for it, and the band it chose.
        uint256 assets0;
        uint256 charge;
        uint256 burned;
        uint256 feeShares;
        uint16 slipBps;
        uint256 received;
        bool resolved;
    }

    uint256[] public ids;
    mapping(uint256 id => WGhost) public wg;
    uint256 public paidGhost;
    /// @dev USDC withdrawals were made for and then cancelled at their resolution (booked as paid by the vault).
    uint256 public cancelledGhost;

    // ---------------------------------------------------------------- resting orders (client ids)

    struct CloidGhost {
        uint32 asset;
        uint256 notional;
        bool counted;
    }

    uint128 public nextCloid = 1;
    uint128[] public cloids;
    uint128[] internal counted;
    uint256 internal ledgerCursor;
    bool internal restingTouched;
    mapping(uint128 cloid => CloidGhost) public cg;

    // ---------------------------------------------------------------- per-call context

    struct Ctx {
        uint8 kind;
        bool outsider;
        bool wasEmergency;
        int256 navBefore;
        uint256 priceBefore;
        uint256 supplyBefore;
        uint256 owedBefore;
        uint256 quoteDeposit;
        uint256 quoteWithdraw;
        uint256 ordersBefore;
        bytes32 balancesBefore;
        uint256 trackedBefore;
        /// @dev USDC sent to HyperCore before the call and whether it was sent in an earlier block (so the NAV may
        ///      read it landed inside the call, R3-R5).
        uint256 pendingBefore;
        bool pendingStale;
        // accumulated from the call's events
        int256 depNet;
        uint256 minted;
        uint256 burned;
        uint256 paid;
        uint256 setAside;
        /// @dev Platform trading fees the call charged (PlatformTradeFeePaid's `fee`, USDC with 6 decimals).
        uint256 fees;
        /// @dev The leader's shares the call moved for those fees (PlatformTradeFeePaid's `shares` to the FeeRouter
        ///      and ReferralSharesPaid's to the leader referrer), and the leader's shares before the call.
        uint256 feeShares;
        uint256 leaderBefore;
        uint256 events;
        /// @dev What resolutions in the call may lower the stayers' price by (the burned shares given back were
        ///      priced at the mark, the amount dropped at the exit side less the charge); resolutions and closing
        ///      chunks the call made.
        uint256 cancelSlack;
        uint256 resolvedInCall;
        bool reduced;
    }

    /// @dev Share balances of the leader and the depositors before the call, and what the call's events move for each
    ///      (deposits, burns, fee shares held and paid, shares given back): every share must move by an event.
    uint256[] internal balBefore;
    int256[] internal balExpected;

    Ctx internal c;
    /// @dev The band the last withdrawal action chose (`withdraw`'s `maxSlippageBps`).
    uint16 internal slipBps;

    // ---------------------------------------------------------------- block hooks (applied at the next block start)

    bool internal pendingPrices;
    mapping(uint32 perp => uint64) internal nextOracle;
    mapping(uint32 perp => uint64) internal nextMark;
    uint256 internal pendingWarp;
    int256 internal pendingDonation;
    uint8 internal pendingDonationKind;
    uint64 internal pendingDonationToken;

    // ---------------------------------------------------------------- stats

    mapping(uint8 kind => uint256) public calls;
    mapping(uint8 kind => uint256) public callsOk;
    mapping(uint8 kind => uint256) public maxChainGas;
    uint256 public overBudget;
    uint256 public gasEstimates;
    uint256 public gasEvery = 1;
    uint256 internal gasTick;
    uint256 public maxActiveSeen;
    uint256 public maxOpenPerpsSeen;
    /// @dev Closing rounds that took more than one call; resolutions in full, in part and cancelled in full; those
    ///      whose fill the simulator's own records confirm, and those another order on the same market made
    ///      unattributable.
    uint256 public chunkedRounds;
    uint256 public resolvedFull;
    uint256 public resolvedPartial;
    uint256 public cancelled;
    uint256 public resolutionsConfirmed;
    uint256 public resolutionsUnattributed;
    /// @dev Per simulated order of a closing round: the price the contract sized its slice at (raw, as the simulator's
    ///      `refPx`): the worse of mark and oracle for the leaver (CoreOrders._closePerp), the token's price for a sale.
    mapping(uint256 order => uint64) internal closeRef;
    /// @dev The last block a token was given to the vault in: a sale's fill read from the balance cannot be told
    ///      from a gift of the same token landing after the round's first send.
    mapping(uint64 token => uint256) internal tokenGiftBlock;
    /// @dev The last block the vault's positions were liquidated in: a fill read from the positions cannot be told
    ///      from a liquidation landing after the round's first send.
    uint256 internal lastLiquidationBlock;
    uint256 public hiddenSeen;
    uint256 public reactivations;
    uint256 public prunes;
    uint256 public liquidations;
    uint256 public stops;
    /// @notice Settles that ended by the overdue stop on remnants under the exchange minimum.
    uint256 public remnantStops;
    uint256 public trueExposureOver;
    uint256 public trueExposureOverMaxBps;
    uint256 public cancelsReleased;
    uint256 public pendingLeftAfterDistribution;
    uint256 public subLotDustSeen;
    /// @dev Hidden tokens past MAX_ACTIVE worth less than 1% of the NAV, which wait for room (review 3, I-6).
    uint256 public tokensWaitingForRoom;
    /// @dev Pay rounds the liveness drive needed, at most (it pays until nothing is owed, bounded).
    uint256 public payRoundsMax;
    uint256 public donations;
    /// @dev Calls in which USDC sent to HyperCore in an earlier block went from reading unseen to landed (R3-R5).
    uint256 public inFlightReadLandedInCall;
    uint256 public lastDonationBlock;
    uint256 public lastUsdcDonationBlock;
    /// @dev Simulator rounding the perp fills of the current block span may add to the NAV (see SimHyperCore).
    uint256 internal fillSlack;
    /// @dev Platform trading fees charged over the campaign (USDC, 6 decimals), paid in the leader's shares.
    uint256 public tradeFeesCharged;
    /// @dev Oversized reduce-only orders sent (`feeDrainAttempt`) and the largest fee one call charged (6 decimals).
    uint256 public feeDrainAttempts;
    uint256 public maxFeeSeen;
    /// @dev The leader's shares moved for trading fees over the campaign, orders the fee refused (an opening order the
    ///      leader's shares could not cover) and closing market orders that paid nothing (a fee rounded to 0, or the
    ///      leader's shares could not cover it).
    uint256 public leaderSharesPaid;
    uint256 public openingRefusedForStake;
    uint256 public closingFreeForStake;
    bool public reactivatedPastMax;
    bool public settled;
    bool public distributionDone;

    constructor(
        OpenVault vault_,
        VaultFactory factory_,
        address platformOwner_,
        address trader_,
        address[] memory depositors_,
        address[] memory outsiders_,
        uint32[] memory perps_,
        uint32[] memory spotAssets_,
        uint32[] memory spotOracles_
    ) {
        vault = vault_;
        factory = factory_;
        usdc = vault_.usdc();
        core = SimHyperCore(payable(SIM_CORE));
        writer = ChaosCoreWriter(SIM_WRITER);
        oracle = PxStub(HLConstants.ORACLE_PX_PRECOMPILE_ADDRESS);
        leader = vault_.leader();
        trader = trader_;
        platformOwner = platformOwner_;
        feeRouter = vault_.feeRouter();
        depositors = depositors_;
        outsiders = outsiders_;
        perps = perps_;
        for (uint256 i = 0; i < spotAssets_.length; i++) {
            spotAssets.push(spotAssets_[i]);
            spotToken[spotAssets_[i]] = uint64(spotAssets_[i] - SPOT_ASSET_OFFSET);
            spotOraclePerp[spotAssets_[i]] = spotOracles_[i];
        }
        // The seed is the first holding; the vault's id counter starts at 0.
        _ingestExistingWithdrawals();
    }

    function setTolerated(bytes32 what, bool on) external {
        tolerated[what] = on;
    }

    function setGasEvery(uint256 n) external {
        gasEvery = n == 0 ? 1 : n;
    }

    uint256 public usdcGiftCount;

    function idCount() external view returns (uint256) {
        return ids.length;
    }

    function depositorCount() external view returns (uint256) {
        return depositors.length;
    }

    /*//////////////////////////////////////////////////////////////
                                 Actions
    //////////////////////////////////////////////////////////////*/

    /// @notice A depositor (or the leader) deposits a random amount; sometimes with the quoted maxPrice.
    /// @notice A holder takes a referral code: through the router (no vault call) or with a deposit, a third of the
    ///         time a code nobody owns (the deposit must revert; the router keeps the first referrer either way).
    function referral(uint256 who, uint256 codeSeed, uint256 amount) external {
        if (referralCodes.length == 0) return;
        address actor = _holder(who);
        bytes32 code =
            codeSeed % 3 == 0 ? bytes32("nobody-owns-this") : referralCodes[(codeSeed / 3) % referralCodes.length];
        IReferralRouter router = IReferralRouter(vault.referralRouter());
        address before = router.referrerOf(actor);
        if (codeSeed % 2 == 0) {
            vm.prank(actor);
            try router.setReferrer(code) {} catch {}
        } else {
            _begin();
            amount = bound(amount, 1e6, 20_000e6);
            _fundUser(actor, amount);
            _call(
                K_DEPOSIT,
                actor,
                abi.encodeWithSignature("deposit(uint256,uint256,bytes32)", amount, type(uint256).max, code)
            );
            _end();
        }
        address after_ = router.referrerOf(actor);
        // The router answers a binding only while it lasts: an active one never changes, an expired one may.
        if (before != address(0) && after_ != before) _fail("a referrer changed once set");
        if (before == address(0) && after_ != address(0) && router.codeOwner(code) != after_) {
            _fail("a referrer set from a code nobody owns");
        }
    }

    /// @notice Codes the `referral` action may pass (registered by the test's setUp).
    function setReferralCodes(bytes32[] calldata codes) external {
        referralCodes = codes;
    }

    bytes32[] internal referralCodes;

    function deposit(uint256 who, uint256 amount, uint256 flags) external {
        _begin();
        address actor = _holder(who);
        amount = bound(amount, 1e6, 20_000e6);
        _fundUser(actor, amount);
        uint256 maxPrice = type(uint256).max;
        if (flags % 3 == 0) {
            try vault.quotePrices() returns (uint256 d, uint256) {
                if (d != 0) maxPrice = d;
            } catch {}
        }
        _call(K_DEPOSIT, actor, abi.encodeWithSignature("deposit(uint256,uint256)", amount, maxPrice));
        if (flags % 2 == 0) _advance(1);
        _end();
    }

    /// @notice A holder withdraws part or all of their shares (minAssets 0), choosing the band of their closes: the
    ///         narrowest allowed (10 bps, which a mark off its oracle or a refused order leaves unfilled: the
    ///         withdrawal is then cancelled and the shares come back), the widest, or 2%.
    function withdraw(uint256 who, uint256 fractionBps, uint256 flags) external {
        _begin();
        address actor = _holder(who);
        uint256 balance = vault.balanceOf(actor);
        if (balance > 0) {
            uint256 shares = flags % 4 == 0 ? balance : Math.max(1, balance * bound(fractionBps, 1, BPS) / BPS);
            uint256 band = (flags >> 4) % 5;
            uint16 slip =
                band == 0 ? vault.MIN_WITHDRAW_SLIPPAGE_BPS() : band == 1 ? vault.MAX_WITHDRAW_SLIPPAGE_BPS() : 200;
            slipBps = slip;
            _call(K_WITHDRAW, actor, abi.encodeCall(vault.withdraw, (shares, 0, slip, new uint32[](0))));
        }
        if (flags % 2 == 0) _advance(1);
        _end();
    }

    /// @notice Anyone processes a random withdrawal id: someone else's, a paid one, or one that does not exist. A
    ///         withdrawal at the head of the queue whose closes have landed must be resolved by it, and one whose round
    ///         is not out yet must get its next chunk (no request stays pending past one processing).
    function process(uint256 idSeed, uint256 callerSeed) external {
        _begin();
        uint256 id = _pickId(idSeed);
        uint256 lowest = _lowestUnresolved();
        (bool ok,) = _call(K_PROCESS, _anyone(callerSeed), abi.encodeCall(vault.processWithdrawal, (id)));
        if (ok) _checkProcessed(id, lowest);
        if (callerSeed % 2 == 0) _advance(1);
        _end();
    }

    /// @dev After a successful `processWithdrawal(id)`: the lowest unresolved withdrawal before the call (`lowest`,
    ///      the only one whose closes may be out: closes go out in request order, one withdrawal's at a time), if
    ///      `id` reaches the head, is resolved when its closes landed `coreCreditBlocks` ago or more (one resolution
    ///      per call reads the positions), and its round, if not out yet, got a chunk (the call decides whose round
    ///      to send as it finds the queue; one it resolves leaves the next round for the next call); after a stop
    ///      every withdrawal the call walked is cancelled.
    function _checkProcessed(uint256 id, uint256 lowest) internal {
        uint256 head = vault.payHead();
        if (lowest >= vault.nextWithdrawalId() || id < head) return;
        Withdrawal memory w = vault.withdrawal(lowest);
        if (w.resolved) return;
        uint256 window = factory.tunables().coreCreditBlocks;
        if (vault.emergency()) {
            _fail("a withdrawal left unresolved by processing after the stop");
        } else if (w.closeDen != 0 && w.sentBlock == 0) {
            if (!c.reduced) _fail("a round not out got no chunk from processing");
        } else if (
            lowest == head && id >= lowest && w.sentBlock != 0 && block.number > w.sentBlock + window
                && c.resolvedInCall == 0
        ) {
            // (A resolution is read when the payment loop reaches the withdrawal: at the head, and for a call that
            // names it or a later id; one resolved and unpaid ahead, waiting for USDC, is paid first.)
            _fail("a due withdrawal was not resolved by processing");
        }
    }

    /// @notice The leader or the trading key (sometimes an outsider, which must fail) places a random order: any listed
    ///         market (sometimes an unlisted one), either side, inside or outside the band, IOC / GTC / ALO, opening or
    ///         reduce-only, with a fresh client id (sometimes a reused one or none).
    function placeOrder(uint256 seed, uint256 pxSeed, uint256 szSeed) external {
        _begin();
        _order(seed, pxSeed, szSeed);
        if (seed % 3 != 0) _advance(1);
        _end();
    }

    /// @notice The fee drain attempt (audit H-1, found twice): the leader or the trading key sends a reduce-only perp
    ///         order of a size far past any position (HyperCore clamps it to the position or drops it) at a price
    ///         inside the band on the passive side, as an IOC or at rest (never charged), or the churn: an opening IOC
    ///         at the order cap that never fills. Before the fix one such order sent nearly the whole vault away as
    ///         its fee; `_send` checks every order's fee against the leader's share of a sized order's bound, that
    ///         the leader alone paid it (their shares burnt, the price for everyone else not down) and that a
    ///         closing order is never refused for it.
    function feeDrainAttempt(uint256 seed, uint256 szSeed) external {
        _begin();
        Ord memory o;
        o.asset = perps[seed % perps.length];
        o.isBuy = (seed >> 8) % 2 == 0;
        o.reduceOnly = (seed >> 10) % 4 != 0;
        o.tif = (seed >> 9) % 3 == 0 ? HLConstants.LIMIT_ORDER_TIF_GTC : HLConstants.LIMIT_ORDER_TIF_IOC;
        o.px = _limitNear(o.asset, !o.isBuy, bound(seed >> 12, 10, 90));
        if (o.reduceOnly) {
            // From about a thousand times the NAV to the largest size the field holds (sz × px fits uint256).
            o.sz = uint64(bound(szSeed, 2e16, type(uint64).max));
        } else {
            // The churn: an opening order at the cap (a little under it: the band moved the price), on the passive side.
            int256 nav = _nav();
            uint256 cap = nav > 0 ? uint256(nav) * vault.maxOrderNotionalBps() / BPS : 0;
            o.sz = uint64(cap * 99 / 100 * 1e10 / o.px);
        }
        if (o.tif != HLConstants.LIMIT_ORDER_TIF_IOC) o.cloid = nextCloid++;
        _send((seed >> 4) % 2 == 0 ? leader : trader, o);
        feeDrainAttempts++;
        _end();
    }

    /// @notice The leader opens small positions on several random perps at once (keeps more than CLOSES_PER_CALL open).
    function openMany(uint256 seed, uint256 count) external {
        _begin();
        count = bound(count, 2, 9);
        for (uint256 i = 0; i < count; i++) {
            uint256 s = uint256(keccak256(abi.encode(seed, i)));
            uint32 perp = perps[s % perps.length];
            bool isBuy = (s >> 8) % 2 == 0;
            uint64 px = _limitNear(perp, isBuy, 90);
            uint64 sz = uint64(bound(s >> 16, 1, 8)) * 1e8;
            _send(leader, Ord(perp, isBuy, px, sz, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0));
        }
        _advance(1);
        _end();
    }

    /// @notice The leader cancels one of its client ids, early (before the release floors) or late.
    function cancelOrder(uint256 seed, uint256 waitSeed) external {
        _begin();
        if (cloids.length > 0) {
            uint128 cloid = cloids[seed % cloids.length];
            if (waitSeed % 3 == 0) {
                _queueWarp(31);
                _advance(31);
            }
            CloidGhost storage g = cg[cloid];
            (uint64 placedBlock, uint64 placedAt) = vault.cloidPlaced(cloid);
            bool release = g.counted && block.number >= placedBlock + vault.PRUNE_FLOOR_BLOCKS()
                && block.timestamp >= placedAt + vault.CANCEL_RELEASE_SECONDS();
            uint32 named = perps[(seed >> 8) % perps.length];
            (bool ok,) =
                _call(K_CANCEL, waitSeed % 2 == 0 ? leader : trader, abi.encodeCall(vault.cancelOrder, (named, cloid)));
            if (ok && release) {
                _uncount(cloid);
                cancelsReleased++;
            }
            if (!ok && waitSeed % 2 == 0) _fail("cancelOrder by the leader refused");
        }
        _advance(1);
        _end();
    }

    /// @notice Spot trading: the leader moves USDC to spot and buys, or sells, a listed token (IOC or resting).
    function spotTrade(uint256 seed, uint256 amount) external {
        _begin();
        uint32 asset = spotAssets[seed % spotAssets.length];
        address who = seed % 5 == 0 ? trader : leader;
        if ((seed >> 4) % 3 == 0) {
            uint64 usd = uint64(bound(amount, 20e6, 2000e6));
            _call(K_OTHER, who, abi.encodeCall(vault.moveUsdc, (usd, false)));
            _advance(1);
        }
        bool isBuy = (seed >> 8) % 3 != 0;
        uint32 perp = spotOraclePerp[asset];
        uint64 px = _limitNear(perp, isBuy, (seed >> 12) % 4 == 0 ? 50 : 95);
        uint64 sz = uint64(bound(amount, 1, 40)) * 1e8;
        if (!isBuy) {
            uint64 bal = core.readSpotBalance(address(vault), spotToken[asset]).total;
            sz = uint64(Math.min(sz, bal / 1e6 * 1e6));
            if (sz == 0) sz = 1e8;
        }
        uint8 tif = (seed >> 16) % 3 == 0 ? HLConstants.LIMIT_ORDER_TIF_GTC : HLConstants.LIMIT_ORDER_TIF_IOC;
        uint128 cloid = tif == HLConstants.LIMIT_ORDER_TIF_IOC ? 0 : nextCloid++;
        _send(who, Ord(asset, isBuy, px, sz, false, tif, cloid));
        _advance(1);
        _end();
    }

    /// @notice Anyone prunes or reactivates a random listed (or unlisted) asset.
    function pruneOrReactivate(uint256 seed, uint256 callerSeed) external {
        _begin();
        uint32 asset = _pickAsset(seed);
        address who = _anyone(callerSeed);
        if (seed % 3 == 0) {
            // Mostly something that holds a balance or position outside the walks, if there is one.
            if (seed % 2 == 0) asset = _someHidden(asset);
            (bool ok,) = _call(K_REACTIVATE, who, abi.encodeCall(vault.reactivate, (asset)));
            if (ok) reactivations++;
        } else {
            // Mostly an active asset, often after the prune window (30 blocks).
            if (seed % 2 == 0) asset = _someActive(asset, seed);
            if (seed % 5 < 2) _advance(31);
            (bool ok,) = _call(K_PRUNE, who, abi.encodeCall(vault.prune, (asset)));
            if (ok) {
                prunes++;
                _checkPruned(asset);
            }
        }
        _end();
    }

    /// @notice Oracle and mark move at the next block: one market or all, small or large, either way; the mark
    ///         sometimes off the oracle. Prices stay within 8% of the start, so the vault (at most 2x) is never
    ///         liquidated.
    function moveOracle(uint256 seed, uint256 magnitude) external {
        _begin();
        bool all = seed % 3 == 0;
        bool large = magnitude % 4 == 0;
        uint256 move = large ? bound(magnitude >> 2, 100, 600) : bound(magnitude >> 2, 1, 60);
        bool up = (seed >> 2) % 2 == 0;
        for (uint256 i = 0; i < perps.length; i++) {
            uint32 perp = perps[i];
            if (!all && perp != perps[(seed >> 4) % perps.length]) continue;
            uint256 o = oracle.px(perp);
            o = up ? o * (BPS + move) / BPS : o * (BPS - move) / BPS;
            o = Math.min(Math.max(o, uint256(BASE_PX) * 92 / 100), uint256(BASE_PX) * 108 / 100);
            uint256 skew = (seed >> 8) % 3 == 0 ? bound(uint256(keccak256(abi.encode(seed, i))), 0, 150) : 0;
            uint256 m = (seed >> 10) % 2 == 0 ? o * (BPS + skew) / BPS : o * (BPS - skew) / BPS;
            nextOracle[perp] = uint64(o);
            nextMark[perp] = uint64(m);
        }
        pendingPrices = true;
        _advance(1);
        _end();
    }

    /// @notice Blocks pass (1 to 40).
    function advance(uint256 blocks) external {
        _begin();
        _advance(bound(blocks, 1, 40));
        _end();
    }

    /// @notice Time jumps at the next block: seconds, minutes, hours, to just before or after an hour, or a day.
    function warp(uint256 seed) external {
        _begin();
        uint256 pick = seed % 6;
        uint256 dt;
        if (pick == 0) dt = bound(seed >> 3, 1, 60);
        else if (pick == 1) dt = bound(seed >> 3, 60, 1 hours);
        else if (pick == 2) dt = bound(seed >> 3, 1 hours, 6 hours);
        else if (pick == 3) dt = (2 hours - block.timestamp % 1 hours - bound(seed >> 3, 1, 40)) % 1 hours + 1;
        else if (pick == 4) dt = 1 hours - block.timestamp % 1 hours + bound(seed >> 3, 0, 5);
        else dt = (seed >> 3) % 4 == 0 ? 1 days + 1 : bound(seed >> 3, 10 minutes, 3 hours);
        _queueWarp(dt);
        _advance(1);
        _end();
    }

    /// @notice An outsider sends USDC (spot or perp) or a token (listed or not) to the vault's HyperCore account.
    function donate(uint256 seed, uint256 amount) external {
        _begin();
        pendingDonationKind = uint8(seed % 4);
        pendingDonation = int256(bound(amount, 1e6, 500e6));
        pendingDonationToken = pendingDonationKind >= 2
            ? (seed % 9 == 0 ? 399 : spotToken[spotAssets[(seed >> 4) % spotAssets.length]])
            : 0;
        _advance(1);
        _end();
    }

    /// @notice The factory owner changes the platform tunables, each within its bounds.
    function setTunables(uint256 seed) external {
        _begin();
        PlatformTunables memory t = factory.tunables();
        uint256 pick = seed % 5;
        uint256 v = seed >> 3;
        if (pick == 0) t.minWithdrawal = uint32(bound(v, 1e6, 100e6));
        else if (pick == 1) t.takerFeeBps = uint16(bound(v, 0, 20));
        else if (pick == 2) t.maxTraderTtl = uint32(bound(v, 1 days, 180 days));
        else if (pick == 3) t.coreCreditBlocks = uint16(bound(v, 5, 60));
        else t.platformTradeFeeBps = uint16(bound(v, 0, 10));
        vm.prank(platformOwner);
        try factory.setTunables(t) {}
        catch {
            _fail("in-bounds tunables refused");
        }
        _end();
    }

    /// @notice The factory owner changes the builder (rate within its cap); anyone or the leader re-approves.
    function builder(uint256 seed) external {
        _begin();
        if (seed % 2 == 0) {
            vm.prank(platformOwner);
            try factory.setBuilder(address(uint160(0xB0B0 + seed % 3)), uint64(bound(seed >> 4, 0, 100))) {} catch {}
        }
        (address b0, uint64 r0) = (vault.builder(), vault.builderMaxFeeRate());
        address who = (seed >> 2) % 3 == 0 ? leader : _anyone(seed >> 6);
        (bool ok,) = _call(K_OTHER, who, abi.encodeCall(vault.approveBuilder, ()));
        if (ok && who != leader && vault.builderMaxFeeRate() > r0 && b0 != address(0)) {
            _fail("an outsider raised the builder fee rate");
        }
        _end();
    }

    /// @notice The leader stops the vault (rarely), or someone else tries the drawdown or overdue stop.
    function stopAttempt(uint256 seed, uint256 idSeed) external {
        _begin();
        if (!vault.emergency()) {
            bool leaderStops = uint256(keccak256(abi.encode(seed, block.number))) % 40 == 0;
            address who = leaderStops ? leader : _anyone(seed);
            if (who == leader && !leaderStops) who = outsiders[0];
            (bool ok,) = _call(
                K_STOP,
                who,
                abi.encodeCall(
                    vault.triggerEmergency, (_pickId(idSeed), _someListedPerps(seed), new uint32[](0), new uint64[](0))
                )
            );
            if (ok && vault.emergency()) stops++;
        }
        _advance(1);
        _end();
    }

    /// @notice Anyone takes an emergency closing step (naming some listed perps), at a random time.
    function emergencyClose(uint256 seed) external {
        _begin();
        if (seed % 2 == 0) {
            _queueWarp(bound(seed >> 1, 1, 90));
            _advance(1);
        }
        _call(K_ECLOSE, _anyone(seed >> 8), abi.encodeCall(vault.emergencyClose, (_someListedPerps(seed))));
        _advance(1);
        _end();
    }

    /// @notice Anyone runs the distribution after a stop (a random batch).
    function distribute(uint256 seed) external {
        _begin();
        (bool ok, bytes memory ret) =
            _call(K_DISTRIBUTE, _anyone(seed), abi.encodeCall(vault.distribute, (bound(seed >> 8, 1, 10))));
        if (vault.emergency()) _checkDustBlock(ok, ret);
        _advance(1);
        _end();
    }

    /// @notice HyperCore misbehaves for a while: orders run late (within or beyond `coreCreditBlocks`), one action kind
    ///         is refused (USD class transfers, spot sends, orders), cancels by client id are ignored; or it heals.
    function chaos(uint256 seed) external {
        _begin();
        uint256[5] memory delays = [uint256(0), 0, 3, 8, MAX_CHAOS_DELAY];
        uint24[5] memory kinds = [
            uint24(0),
            0,
            HLConstants.USD_CLASS_TRANSFER_ACTION,
            HLConstants.SPOT_SEND_ACTION,
            HLConstants.LIMIT_ORDER_ACTION
        ];
        writer.setChaos(delays[seed % 5], kinds[(seed >> 4) % 5], (seed >> 8) % 3 == 0);
        _end();
    }

    /*//////////////////////////////////////////////////////////////
                         Orders (leader / key / outsiders)
    //////////////////////////////////////////////////////////////*/

    function _order(uint256 seed, uint256 pxSeed, uint256 szSeed) internal {
        uint256 who = seed % 10;
        address sender = who < 6 ? leader : who < 9 ? trader : _outsider(seed >> 4);
        Ord memory o;
        uint256 pick = (seed >> 8) % 20;
        o.asset = pick == 19
            ? 151 + 900
            : pick >= 16 ? spotAssets[pick % spotAssets.length] : perps[(seed >> 16) % perps.length];
        o.isBuy = (seed >> 24) % 2 == 0;
        o.reduceOnly = o.asset < SPOT_ASSET_OFFSET && (seed >> 25) % 4 == 0;
        uint256 tifPick = (seed >> 27) % 4;
        o.tif = tifPick == 0
            ? HLConstants.LIMIT_ORDER_TIF_GTC
            : tifPick == 1 ? HLConstants.LIMIT_ORDER_TIF_ALO : HLConstants.LIMIT_ORDER_TIF_IOC;
        uint32 refPerp = o.asset < SPOT_ASSET_OFFSET ? o.asset : spotOraclePerp[o.asset];
        if (refPerp == 0 || refPerp > 1000) o.px = 25e8;
        else if (pxSeed % 7 == 0) o.px = _limitNear(refPerp, !o.isBuy, 50); // passive side: does not cross
        else o.px = _limitNear(refPerp, o.isBuy, bound(pxSeed, 0, 160));
        o.sz = uint64(bound(szSeed, 1, 400)) * 1e6;
        uint256 cl = (seed >> 30) % 8;
        if (o.tif != HLConstants.LIMIT_ORDER_TIF_IOC || cl == 0) o.cloid = nextCloid++;
        if (cl == 1 && cloids.length > 0) o.cloid = cloids[(seed >> 33) % cloids.length];
        if (cl == 2) o.cloid = 0;
        _send(sender, o);
    }

    /// @dev Sends a placeOrder and checks it: outsiders never trade; an accepted opening perp order fits the exposure cap
    ///      as the contract counts it (and is compared with what is really on its way); an accepted resting opening
    ///      order is counted under its client id.
    struct Ord {
        uint32 asset;
        bool isBuy;
        uint64 px;
        uint64 sz;
        bool reduceOnly;
        uint8 tif;
        uint128 cloid;
    }

    uint256 internal expView;
    uint256 internal expTrue;
    uint256 internal expCap;

    function _send(address sender, Ord memory o) internal {
        bool perp = o.asset < SPOT_ASSET_OFFSET;
        bool opening = perp ? !o.reduceOnly : o.isBuy;
        uint256 notional = uint256(o.sz) * o.px / 1e10;
        (expView, expTrue, expCap) = _exposure(notional);
        bool reused = o.cloid != 0 && _cloidUsed(o.cloid);
        (, AssetState memory st) = vault.activeMarkets(o.asset);
        bool wasActive = st.active;
        (bool ok, bytes memory ret) = _call(K_ORDER, sender, _orderData(o));
        if (!ok) {
            // The fee refuses only an order that may open, never one that closes (a reduce-only perp order, a spot
            // sell): closing is never blocked for want of the leader's shares.
            if (ret.length >= 4 && bytes4(ret) == IOpenVault.LeaderStakeTooLow.selector) {
                if (!opening) _fail("a closing order was refused for the leader's stake");
                else openingRefusedForStake++;
            }
            return;
        }
        if (sender != leader && sender != trader) _fail("an outsider placed an order");
        if (reused) _fail("a client id was accepted twice");
        _checkTradeFee(o, opening, wasActive);
        if (o.cloid != 0) cloids.push(o.cloid);
        if (perp && opening && expCap != type(uint256).max) _exposureChecked(expView, expTrue, expCap);
        if (opening && o.tif != HLConstants.LIMIT_ORDER_TIF_IOC) {
            cg[o.cloid] = CloidGhost(o.asset, perp ? notional : 0, true);
            counted.push(o.cloid);
        }
    }

    /// @dev The platform's trading fee on one accepted order is paid by the leader alone, in their shares: at most the
    ///      leader's share (their shares / supply, before the call) of the rate on the order cap, what a sized order
    ///      at the cap pays, whatever the order's size or flags (audit H-1); nothing on a resting order; the leader's
    ///      shares down by exactly what the events say moved to the FeeRouter and the leader referrer, worth the fee
    ///      at the withdrawal price (so at least the fee at the mark price); and nothing else moved: the supply and
    ///      the NAV are the same to the unit, so the price for everyone else is too (review 5: nothing is sent on
    ///      HyperCore, nothing is burnt). An opening order on a market that was not active (`wasActive`) may activate
    ///      it, and a balance it held off the lists then joins the NAV: the NAV check stands aside for that one.
    function _checkTradeFee(Ord memory o, bool opening, bool wasActive) internal {
        if (o.tif != HLConstants.LIMIT_ORDER_TIF_IOC && (c.fees != 0 || c.feeShares != 0)) {
            _fail("a resting order paid a trading fee");
        }
        if (vault.totalSupply() != c.supplyBefore) _fail("an order changed the share supply");
        if (c.feeShares != 0 && (wasActive || !opening)) {
            if (_nav() != c.navBefore) _fail("a trading fee moved the NAV");
            if (_price() != c.priceBefore) _fail("a trading fee moved the share price");
        }
        if (c.navBefore > 0 && c.supplyBefore > 0) {
            uint256 feeBound = Math.mulDiv(
                uint256(c.navBefore) * vault.maxOrderNotionalBps() / BPS * factory.tunables().platformTradeFeeBps / BPS,
                c.leaderBefore,
                c.supplyBefore
            );
            if (c.fees > feeBound + 2) {
                _fail(
                    string.concat(
                        "trading fee over the leader's share of the order-cap bound: ",
                        vm.toString(c.fees),
                        " > ",
                        vm.toString(feeBound)
                    )
                );
            }
            if (c.fees > maxFeeSeen) maxFeeSeen = c.fees;
        }
        if (vault.balanceOf(leader) + c.feeShares != c.leaderBefore) {
            _fail("the leader's shares moved by other than the fee's shares");
        }
        if (c.fees != 0 && c.feeShares == 0) _fail("a trading fee was charged with no shares moved");
        // The shares moved are worth the fee at the withdrawal price, rounded up, so at least the fee at the mark
        // price before the call: never less.
        if (c.feeShares != 0 && Math.mulDiv(c.feeShares, c.priceBefore, PRICE_SCALE) + 1 < c.fees) {
            _fail("the fee's shares are worth less than the fee");
        }
        if (
            !opening && o.tif == HLConstants.LIMIT_ORDER_TIF_IOC && c.fees == 0
                && factory.tunables().platformTradeFeeBps != 0 && c.leaderBefore != 0
        ) closingFreeForStake++;
        leaderSharesPaid += c.feeShares;
    }

    function _orderData(Ord memory o) internal view returns (bytes memory) {
        return abi.encodeCall(vault.placeOrder, (o.asset, o.isBuy, o.px, o.sz, o.reduceOnly, o.tif, o.cloid));
    }

    function _exposureChecked(uint256 viewExposure, uint256 trueExposure, uint256 cap) internal {
        if (viewExposure > cap) _fail("opening order accepted past the exposure cap (contract's own count)");
        if (trueExposure > cap) {
            trueExposureOver++;
            uint256 overBps = (trueExposure - cap) * BPS / Math.max(cap, 1);
            if (overBps > trueExposureOverMaxBps) trueExposureOverMaxBps = overBps;
        }
    }

    function _cloidUsed(uint128 cloid) internal view returns (bool) {
        (uint64 placed,) = vault.cloidPlaced(cloid);
        return placed != 0;
    }

    /// @dev The exposure an opening perp order of `notional` would make: as the contract counts it (positions as of the
    ///      block, opening IOCs of the last `coreCreditBlocks` the positions have not grown by, resting opening orders
    ///      not released), and what is really there (positions, every opening perp order still on its way, resting
    ///      ones not released), and the cap. type(uint256).max cap: no cap or no NAV.
    function _exposure(uint256 notional) internal returns (uint256 viewExposure, uint256 trueExposure, uint256 cap) {
        int256 nav = _nav();
        if (nav <= 0 || vault.maxExposureBps() >= factory.NO_EXPOSURE_CAP_BPS()) return (0, 0, type(uint256).max);
        cap = uint256(nav) * vault.maxExposureBps() / BPS;
        uint256 positions = uint256(core.hlSummary(0, address(vault)).ntlPos);
        uint256 window = factory.tunables().coreCreditBlocks;
        uint256 recent = block.number > vault.recentOpenBlock() + window ? 0 : vault.recentOpen();
        uint256 base = recent == 0 ? positions : vault.recentOpenBase();
        uint256 landed = positions > base ? positions - base : 0;
        viewExposure = positions + (recent > landed ? recent - landed : 0) + vault.restingOpen() + notional;
        trueExposure = positions + writer.openInFlight(address(vault)) + vault.restingOpen() + notional;
    }

    /*//////////////////////////////////////////////////////////////
                         The call wrapper and its checks
    //////////////////////////////////////////////////////////////*/

    /// @dev Calls the vault as `from` and checks the call: value conservation (the NAV moves only by what the call
    ///      books), the price for the holders who stay, each withdrawal against its quote, payment order, refunds, the
    ///      closing-cost measurement against what the closes really cost, outsiders' calls against every claim, and
    ///      (for the queue, the stop and the distribution) the chain-gas estimate.
    function _call(uint8 kind, address from, bytes memory data) internal returns (bool ok, bytes memory ret) {
        calls[kind]++;
        if (kind == K_ORDER || kind == K_CANCEL) restingTouched = true;
        _pre(kind, from);
        if (_gasKind(kind, data) && ++gasTick % gasEvery == 0) _estimate(kind, from, data);
        writer.setTag(kind, 0);
        vm.recordLogs();
        vm.prank(from);
        (ok, ret) = address(vault).call(data);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        writer.setTag(0, 0);
        if (!ok) return (ok, ret);
        callsOk[kind]++;
        _parse(logs);
        _post();
    }

    function _pre(uint8 kind, address from) internal {
        delete c;
        c.kind = kind;
        c.outsider = from != leader && from != trader && vault.balanceOf(from) == 0 && !_isDepositor(from);
        c.wasEmergency = vault.emergency();
        c.navBefore = _nav();
        c.priceBefore = _price();
        c.supplyBefore = vault.totalSupply();
        c.leaderBefore = vault.balanceOf(leader);
        c.owedBefore = vault.totalOwed();
        c.ordersBefore = writer.orderCount();
        try vault.quotePrices() returns (uint256 d, uint256 w) {
            (c.quoteDeposit, c.quoteWithdraw) = (d, w);
        } catch {}
        if (c.outsider) c.balancesBefore = _balancesHash();
        c.trackedBefore = _trackedMask();
        delete balBefore;
        delete balExpected;
        for (uint256 i = 0; i <= depositors.length; i++) {
            balBefore.push(vault.balanceOf(_holderAt(i)));
            balExpected.push(0);
        }
        c.pendingBefore = vault.pendingToCore();
        c.pendingStale = c.pendingBefore != 0 && vault.pendingToCoreBlock() < block.number;
    }

    function _parse(Vm.Log[] memory logs) internal {
        uint256 reducedId = type(uint256).max;
        uint32 reducedRound;
        // The orders this call sent are labelled with their round first: a resolution read in the same call (of the
        // round ahead, before this one's round went out) must not take them for the leader's.
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == address(vault) && logs[i].topics[0] == IOpenVault.PositionsReduced.selector) {
                reducedId = uint256(logs[i].topics[1]);
                reducedRound = 1;
            }
        }
        _labelOrders(reducedId, reducedRound);
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != address(vault)) continue;
            bytes32 sig = logs[i].topics[0];
            c.events++;
            if (sig == IOpenVault.Deposited.selector) {
                _onDeposited(logs[i]);
            } else if (sig == IOpenVault.Withdrawn.selector) {
                _onWithdrawn(logs[i]);
            } else if (sig == IOpenVault.WithdrawalResolved.selector) {
                _onResolved(logs[i]);
            } else if (sig == IOpenVault.WithdrawalPaid.selector) {
                _onPaid(logs[i]);
            } else if (sig == IOpenVault.DistributionRound.selector) {
                _onRound(logs[i]);
            } else if (sig == IOpenVault.PositionsReduced.selector) {
                reducedId = uint256(logs[i].topics[1]);
                (, bool done) = abi.decode(logs[i].data, (uint256, bool));
                c.reduced = true;
                if (!done) chunkedRounds++;
                reducedRound = 1;
            } else if (sig == IOpenVault.PerformanceFeeTaken.selector) {
                (uint256 leaderShares,,) = abi.decode(logs[i].data, (uint256, uint256, uint256));
                _expectShares(leader, int256(leaderShares));
            } else if (sig == IOpenVault.PlatformTradeFeePaid.selector) {
                // `asset` is indexed; the data holds (notional, fee, to, shares): the whole fee in USDC and the
                // platform's shares of it.
                (, uint256 fee, address to, uint256 shares) =
                    abi.decode(logs[i].data, (uint256, uint256, address, uint256));
                if (to != feeRouter) _fail("a trading fee's shares went elsewhere than the FeeRouter");
                c.fees += fee;
                c.feeShares += shares;
                tradeFeesCharged += fee;
            } else if (sig == IOpenVault.ReferralSharesPaid.selector) {
                // `referrer` and `user` indexed; (shares, price) in the data. With the leader as `user` it is the
                // leader referrer's part of a trading fee (the leader pays no performance fee).
                (uint256 shares,) = abi.decode(logs[i].data, (uint256, uint256));
                if (address(uint160(uint256(logs[i].topics[2]))) == leader) c.feeShares += shares;
                _expectShares(address(uint160(uint256(logs[i].topics[1]))), int256(shares));
            }
        }
        _expectShares(leader, -int256(c.feeShares));
    }

    /// @dev Labels the orders this call sent with the withdrawal round they belong to (`reducedId`, from the call's
    ///      `PositionsReduced`), and keeps the reference the contract sized each slice at.
    function _labelOrders(uint256 reducedId, uint32 reducedRound) internal {
        uint256 n = writer.orderCount();
        for (uint256 j = c.ordersBefore; j < n; j++) {
            if (reducedId == type(uint256).max) continue;
            writer.relabel(j, c.kind, (reducedId << 32) | reducedRound);
            OrderRec memory o = writer.order(j);
            closeRef[j] = o.refPx;
            if (o.asset < SPOT_ASSET_OFFSET) {
                // The same block as the send: the prices the contract read. A buy closes a short (the lower side), a
                // sell a long (the higher).
                (uint64 mark, uint64 orc) = (PrecompileLib.markPx(o.asset), PrecompileLib.oraclePx(o.asset));
                closeRef[j] = o.isBuy ? (mark < orc ? mark : orc) : (mark > orc ? mark : orc);
            }
        }
    }

    function _onDeposited(Vm.Log memory log) internal {
        (uint256 assets, uint256 shares, uint256 price) = abi.decode(log.data, (uint256, uint256, uint256));
        c.depNet += int256(assets);
        c.minted += shares;
        _expectShares(address(uint160(uint256(log.topics[1]))), int256(shares));
        if (c.quoteDeposit != 0 && _diff(price, c.quoteDeposit) > 1) _fail("deposit priced off its quote");
        // What the depositor left for the others at the mark price: never negative (no dilution).
        if (int256(assets) - int256(Math.mulDiv(shares, c.priceBefore, PRICE_SCALE)) < -2) {
            _fail("a deposit got shares below the mark price (dilution)");
        }
    }

    function _onWithdrawn(Vm.Log memory log) internal {
        uint256 id = uint256(log.topics[1]);
        (uint256 shares, uint256 assets, uint256 closeNotional, uint256 charge, uint256 price) =
            abi.decode(log.data, (uint256, uint256, uint256, uint256, uint256));
        c.burned += shares;
        // I2: priced at its quote (the exit side), charged exactly the fixed closing charge, (its band + the taker fee
        // + the close fee) on its share of the positions, at most what the shares are worth; never more than its
        // shares at the mark price.
        if (_diff(price, c.quoteWithdraw) > 1) _fail("withdrawal priced off its quote");
        if (assets + charge != Math.mulDiv(shares, price, PRICE_SCALE)) {
            _fail("withdrawal: assets + charge != shares x price");
        }
        _checkCharge(shares, price, closeNotional, charge);
        if (Math.mulDiv(shares, c.priceBefore, PRICE_SCALE) + 2 < assets + charge) {
            _fail("a withdrawal got more than its shares at the mark price");
        }
        ids.push(id);
        _ghost(id, address(uint160(uint256(log.topics[2]))), assets, charge, shares);
    }

    /// @dev The charge is exactly (the band + the taker fee + the close fee) on `closeNotional`, at most the gross.
    function _checkCharge(uint256 shares, uint256 price, uint256 closeNotional, uint256 charge) internal {
        uint256 k = uint256(slipBps) + factory.tunables().takerFeeBps + vault.closeFeeBps();
        uint256 want = Math.min(closeNotional * k / BPS, Math.mulDiv(shares, price, PRICE_SCALE));
        if (_diff(charge, want) > 1) _fail("closing charge != band + fees on the share");
    }

    /// @dev Records the withdrawal's ghost from the event and the record.
    function _ghost(uint256 id, address owner, uint256 assets, uint256 charge, uint256 shares) internal {
        Withdrawal memory w = vault.withdrawal(id);
        WGhost storage g = wg[id];
        g.owner = owner;
        g.assets0 = assets;
        g.charge = charge;
        g.burned = shares;
        g.feeShares = w.feeShares;
        g.slipBps = slipBps;
        if (w.maxSlippageBps != slipBps) _fail("withdrawal recorded another band than it asked");
        _expectShares(owner, -int256(shares + w.feeShares));
    }

    /// @dev A withdrawal's resolution (`WithdrawalResolved`): what it keeps is the filled fraction of what it was
    ///      owed, the rest of its shares (burned and fee) come back to the owner uncharged, exactly once, and the
    ///      reason matches; the fraction agrees with the simulator's own fills of the round's orders when no other
    ///      order of the vault touched those markets since (I7: a cancelled request leaves the owner's claim
    ///      unchanged).
    function _onResolved(Vm.Log memory log) internal {
        uint256 id = uint256(log.topics[1]);
        address owner = address(uint160(uint256(log.topics[2])));
        (uint256 filledBps, uint256 assets, uint256 sharesReturned, uint8 reason) =
            abi.decode(log.data, (uint256, uint256, uint256, uint8));
        WGhost storage g = wg[id];
        c.resolvedInCall++;
        if (g.resolved) _fail("a withdrawal resolved twice");
        g.resolved = true;
        if (owner != g.owner) _fail("resolution names another owner");
        if (filledBps > BPS) _fail("filled more than all");
        // (The fraction is reported in basis points, rounded down: a basis point of slack.)
        if (_diff(assets, Math.mulDiv(g.assets0, filledBps, BPS)) > g.assets0 / BPS + 2) {
            _fail("resolution kept other than the filled part");
        }
        uint256 back = Math.mulDiv(g.burned + g.feeShares, BPS - filledBps, BPS);
        if (_diff(sharesReturned, back) > (g.burned + g.feeShares) / BPS + 2) {
            _fail("resolution returned other than the unfilled part's shares");
        }
        if ((reason == 0) != (filledBps == BPS)) _fail("resolution reason does not match the fill");
        if ((reason == 2) != (vault.emergency() && filledBps != BPS)) {
            _fail("resolution reason does not match the stop");
        }
        Withdrawal memory w = vault.withdrawal(id);
        if (!w.resolved || w.assets != assets) _fail("resolution not recorded");
        if (assets == 0 && !w.paid) _fail("a cancelled withdrawal is not marked paid");
        // The stayers' price may fall by what the request had added at its making and now gives back: the burned
        // shares returned were priced at the mark, the amount dropped at the exit side less the charge.
        uint256 burnedBack = g.burned - w.shares;
        uint256 dropped = g.assets0 - assets;
        uint256 worth = Math.mulDiv(burnedBack, c.priceBefore, PRICE_SCALE);
        if (worth > dropped) c.cancelSlack += worth - dropped;
        cancelledGhost += dropped;
        g.assets0 = assets;
        _expectShares(owner, int256(sharesReturned));
        if (filledBps == BPS) resolvedFull++;
        else if (filledBps == 0) cancelled++;
        else resolvedPartial++;
        if (!vault.emergency()) _checkFill(id, filledBps);
    }

    /// @dev The filled fraction the contract read against the simulator's fills of the round's orders (labelled
    ///      with the withdrawal id by `_parse`, each weighted as the contract sized it, `closeRef`), by the contract's
    ///      rule (review 12): a market the leader ordered on through the vault while the round was out (an order
    ///      sent after the round's first send) resolves from the band alone, the reference now within the
    ///      withdrawal's band of the one the close was sent at; any other market by the position's fall, which the
    ///      simulator's fill is. Unattributable (counted, not failed): an order sent before the round's first send
    ///      that lands after it, a foreign fill, a gift of a token the round sells, a liquidation (W5).
    function _checkFill(uint256 id, uint256 filledBps) internal {
        uint256 want = (id << 32) | 1;
        uint256 n = writer.orderCount();
        uint16 band = vault.withdrawal(id).maxSlippageBps;
        uint256 firstBlock = type(uint256).max;
        for (uint256 i = 0; i < n; i++) {
            OrderRec memory o = writer.order(i);
            if (o.label == want && o.sender == address(vault) && o.sentBlock < firstBlock) firstBlock = o.sentBlock;
        }
        if (firstBlock == type(uint256).max) return;
        if (lastLiquidationBlock >= firstBlock) {
            resolutionsUnattributed++;
            return;
        }
        uint256 sent;
        uint256 filled;
        for (uint256 i = 0; i < n; i++) {
            OrderRec memory o = writer.order(i);
            if (o.label != want || o.sender != address(vault)) continue;
            if (o.asset >= SPOT_ASSET_OFFSET && tokenGiftBlock[spotToken[o.asset]] >= firstBlock) {
                resolutionsUnattributed++;
                return;
            }
            uint256 notional = uint256(o.sz) * closeRef[i];
            sent += notional;
            (bool touched, bool late) = _leaderOnMarket(o.asset, want, o.sentBlock, i);
            if (late) {
                resolutionsUnattributed++;
                return;
            }
            if (touched) {
                bool inBand = o.asset < SPOT_ASSET_OFFSET
                    ? _closeInBand(o.asset, o.isBuy, closeRef[i], band)
                    : uint256(oracle.px(spotOraclePerp[o.asset])) * BPS >= uint256(closeRef[i]) * (BPS - band);
                if (inBand) filled += notional;
                continue;
            }
            // A perp fill is recorded in size units (10^szDecimals a coin), the order's size in 1e8 a coin.
            uint256 unit = o.asset < SPOT_ASSET_OFFSET ? 10 ** (8 - PrecompileLib.perpAssetInfo(o.asset).szDecimals) : 1;
            filled += Math.mulDiv(notional, o.executed ? uint256(o.filled) * unit : 0, o.sz);
        }
        if (sent == 0) return;
        if (_foreignFill(want, firstBlock, n)) {
            resolutionsUnattributed++;
            return;
        }
        uint256 expected = Math.mulDiv(BPS, filled, sent);
        if (_diff(filledBps, expected) > 2) {
            _record(
                "resolution off the sim fills",
                string.concat("id ", vm.toString(id), ": ", vm.toString(filledBps), " vs ", vm.toString(expected))
            );
        } else {
            resolutionsConfirmed++;
        }
    }

    /// @dev Other vault orders on `asset` against the round's own order on it (sent in block `sentAt`, record
    ///      `idx`): `touched` when one came after it (a later block, or later in its block: the contract records it
    ///      on the slice), `late` when one that came before it ran at or after its block, or still waits (the position
    ///      moved by an order the contract did not record).
    function _leaderOnMarket(uint32 asset, uint256 want, uint256 sentAt, uint256 idx)
        internal
        view
        returns (bool touched, bool late)
    {
        uint256 n = writer.orderCount();
        for (uint256 i = 0; i < n; i++) {
            OrderRec memory o = writer.order(i);
            if (o.sender != address(vault) || o.label == want || o.asset != asset) continue;
            if (o.label != 0) {
                // Another round's order (the one before, under closes-in-order): the contract does not record it,
                // and `chaos` can land it past the credit window, inside this round (W5): unattributable then.
                if (!o.executed || o.executedBlock >= sentAt) late = true;
            } else if (o.sentBlock > sentAt || (o.sentBlock == sentAt && i > idx)) {
                touched = true;
            } else if (!o.executed || o.executedBlock >= sentAt) {
                late = true;
            }
        }
    }

    /// @dev A fill on one of the round's markets since its first send that is neither a round order's own nor a
    ///      recorded leader order's (sent after the first send).
    function _foreignFill(uint256 want, uint256 firstBlock, uint256 n) internal view returns (bool) {
        for (uint256 f = writer.fillCount(); f > 0; f--) {
            uint64 at = writer.fillBlock(f - 1);
            if (at < firstBlock) break;
            FillRec memory fill = writer.fill(f - 1);
            if (fill.sender != address(vault)) continue;
            bool roundsMarket;
            bool known;
            uint256 roundSent;
            for (uint256 i = 0; i < n; i++) {
                OrderRec memory o = writer.order(i);
                if (o.sender == address(vault) && o.label == want && o.asset == fill.asset) {
                    roundsMarket = true;
                    roundSent = o.sentBlock;
                }
            }
            if (!roundsMarket) continue;
            for (uint256 i = 0; i < n; i++) {
                OrderRec memory o = writer.order(i);
                if (o.sender != address(vault) || o.asset != fill.asset) continue;
                // The round's own fill, a leader order's sent after the round's (recorded), or another round's
                // (out only once this one resolved).
                if (o.executed && o.executedBlock == at && (o.label != 0 || o.sentBlock >= roundSent)) known = true;
            }
            if (!known) return true;
        }
        return false;
    }

    /// @dev Books `delta` shares the call's events move for `who` (one of the leader and the depositors).
    function _expectShares(address who, int256 delta) internal {
        for (uint256 i = 0; i < balExpected.length; i++) {
            if (_holderAt(i) == who) {
                balExpected[i] += delta;
                return;
            }
        }
    }

    function _holderAt(uint256 i) internal view returns (address) {
        return i == depositors.length ? leader : depositors[i];
    }

    function _onPaid(Vm.Log memory log) internal {
        uint256 id = uint256(log.topics[1]);
        address owner = address(uint160(uint256(log.topics[2])));
        uint256 assets = abi.decode(log.data, (uint256));
        c.paid += assets;
        paidGhost += assets;
        WGhost storage g = wg[id];
        if (g.owner != address(0) && owner != g.owner) _fail("paid to someone else than the withdrawer");
        g.received += assets;
        if (g.received > g.assets0) _fail("a withdrawal received more than it was owed");
        for (uint256 j = ledgerCursor; j < id; j++) {
            if (!vault.withdrawal(j).paid) {
                _fail("withdrawal paid before an earlier one");
                break;
            }
        }
    }

    function _onRound(Vm.Log memory log) internal {
        (, uint256 setAside) = abi.decode(log.data, (uint256, uint256));
        c.setAside += setAside;
    }

    /// @dev After a call: the NAV moved only by what it booked; nobody who stayed lost; outsiders changed no claim.
    function _post() internal {
        int256 navAfter = _nav();
        if (c.navBefore == type(int256).min || navAfter == type(int256).min) return;
        int256 owedDelta = int256(vault.totalOwed()) - int256(c.owedBefore);
        // A token joining the tracked list (a buy, `reactivate`) brings its balance into the NAV; a pruned one takes its
        // dust out (NC-4).
        int256 expected = c.depNet - owedDelta - int256(c.paid) - int256(c.setAside) + _trackedChange();
        int256 diff = navAfter - c.navBefore - expected;
        int256 tol = int256(4 + c.events);
        // R3-R5: USDC sent to HyperCore in an earlier block that reads unseen before the call (the account fell under
        // its landing mark since the credit: a loss, an oracle move on a tracked token) is counted in the NAV on top
        // of the account that holds it. A call that lifts the account back over the mark without a settlement (a spot
        // buy tracking a token the account held: `_openOn` runs after `_checkOrder` settled) reads it landed, and the
        // NAV drops by exactly that amount inside the call; the across-block check gives the same slack. Allowed once,
        // for exactly the amount, and counted; the price check then starts from the NAV without it.
        if (c.pendingStale && diff + int256(c.pendingBefore) <= tol && diff + int256(c.pendingBefore) >= -tol) {
            inFlightReadLandedInCall++;
            diff += int256(c.pendingBefore);
            c.navBefore -= int256(c.pendingBefore);
            c.priceBefore = c.navBefore > 0 && c.supplyBefore > 0
                ? Math.mulDiv(uint256(c.navBefore), PRICE_SCALE, c.supplyBefore)
                : 0;
        }
        if (diff > tol || diff < -tol) {
            _record(
                "conservation in a call",
                string.concat(
                    "kind ",
                    vm.toString(c.kind),
                    ": NAV moved by ",
                    vm.toString(navAfter - c.navBefore),
                    ", booked ",
                    vm.toString(expected)
                )
            );
        }
        // The share price for those who stayed: never down (except a pruned token's dust), outside the distribution.
        if (!c.wasEmergency && c.kind != K_DISTRIBUTE && c.priceBefore != 0) {
            uint256 priceAfter = _price();
            // A pruned token's dust may lower the price for stayers. The platform's trading fee an order paid may
            // not: it moves the leader's shares and nothing else (`_checkTradeFee`: the same to the unit).
            uint256 slack = c.kind == K_PRUNE ? Math.mulDiv(vault.DUST_USD(), PRICE_SCALE, c.supplyBefore) : 0;
            // (The NAV's rounding the conservation check allows, `tol`, plus a basis point of a give-back's rounding.)
            slack += Math.mulDiv(c.cancelSlack + c.cancelSlack / BPS + uint256(tol), PRICE_SCALE, vault.totalSupply());
            if (priceAfter + priceAfter / 1e12 + 2 + slack < c.priceBefore) {
                _record(
                    "price fell for stayers",
                    string.concat(
                        "kind ", vm.toString(c.kind), ": ", vm.toString(c.priceBefore), " -> ", vm.toString(priceAfter)
                    )
                );
            }
        }
        // An outsider's call moves shares only by resolving a withdrawal (shares back to its owner, the fee's to the
        // leader and the platform), which the ledger below checks to the unit.
        if (c.outsider && c.resolvedInCall == 0) {
            if (_balancesHash() != c.balancesBefore) _fail("an outsider's call moved someone's shares");
        }
        // I1 for shares: every share of the leader's and the depositors' moved by one of the call's events (a
        // deposit, a burn and the fee shares held, fee shares paid, shares given back by a resolution).
        for (uint256 i = 0; i < balBefore.length; i++) {
            int256 delta = int256(vault.balanceOf(_holderAt(i))) - int256(balBefore[i]);
            if (delta != balExpected[i]) _fail("shares moved by other than the call's events");
        }
    }

    /*//////////////////////////////////////////////////////////////
                              Gas estimate (M9)
    //////////////////////////////////////////////////////////////*/

    function _gasKind(uint8 kind, bytes memory) internal pure returns (bool) {
        return kind == K_DEPOSIT || kind == K_WITHDRAW || kind == K_PROCESS || kind == K_STOP || kind == K_ECLOSE
            || kind == K_DISTRIBUTE;
    }

    /// @dev The M9 method: record every precompile read and CoreWriter action of the call, run it again with the reads
    ///      answered by mocks of their own results and the CoreWriter mocked out (the EVM work), and price the reads at
    ///      2000 + 65 gas per byte (30k for a failed one), 30k per CoreWriter action, 80k per CoreDepositWallet credit
    ///      and 40k more per USDC transfer, plus the transaction's base cost. State is restored after both runs.
    function _estimate(uint8 kind, address from, bytes memory data) internal {
        uint256 start = vm.snapshotState();
        vm.startStateDiffRecording();
        vm.prank(from);
        (bool ok,) = address(vault).call(data);
        VmSafe.AccountAccess[] memory accesses = vm.stopAndReturnStateDiff();
        vm.revertToState(start);
        if (!ok) {
            vm.deleteStateSnapshot(start);
            return;
        }
        (uint256 readGas, uint256 otherGas) = _mockAndPrice(accesses);
        vm.mockCall(SIM_WRITER, abi.encodeWithSignature("sendRawAction(bytes)"), "");
        vm.prank(from);
        uint256 gas = gasleft();
        (ok,) = address(vault).call(data);
        uint256 evmGas = gas - gasleft();
        vm.revertToState(start);
        vm.deleteStateSnapshot(start);
        vm.clearMockedCalls();
        if (!ok) return;
        uint256 chain = 21_000 + 16 * data.length + evmGas + readGas + otherGas;
        gasEstimates++;
        if (chain > maxChainGas[kind]) maxChainGas[kind] = chain;
        if (chain > CHAIN_GAS_BUDGET) overBudget++;
        if (chain > CHAIN_GAS_LIMIT) {
            _record("chain gas over 3M", string.concat("kind ", vm.toString(kind), ": ", vm.toString(chain)));
        }
    }

    function _mockAndPrice(VmSafe.AccountAccess[] memory accesses)
        internal
        returns (uint256 readGas, uint256 otherGas)
    {
        for (uint256 i = 0; i < accesses.length; i++) {
            VmSafe.AccountAccess memory a = accesses[i];
            if (a.kind != VmSafe.AccountAccessKind.Call && a.kind != VmSafe.AccountAccessKind.StaticCall) continue;
            uint160 to = uint160(a.account);
            if (to >= 0x800 && to < 0x820) {
                (bool readOk, bytes memory out) = a.account.staticcall(a.data);
                if (readOk) {
                    vm.mockCall(a.account, a.data, out);
                    readGas += 2000 + 65 * (a.data.length + out.length);
                } else {
                    vm.mockCallRevert(a.account, a.data, out);
                    readGas += FAILED_READ_GAS;
                }
            } else if (a.account == SIM_WRITER && a.kind == VmSafe.AccountAccessKind.Call) {
                otherGas += CW_GAS;
            } else if (a.account == HLConstants.CORE_DEPOSIT_WALLET && a.kind == VmSafe.AccountAccessKind.Call) {
                otherGas += CDW_GAS;
            } else if (a.account == address(usdc) && a.kind == VmSafe.AccountAccessKind.Call) {
                otherGas += USDC_PROXY_GAS;
            }
        }
    }

    /*//////////////////////////////////////////////////////////////
                      After every action: state invariants
    //////////////////////////////////////////////////////////////*/

    function _begin() internal {
        step++;
    }

    function _end() internal {
        _checkLedger();
        _checkCoverage();
        if (restingTouched) _checkResting();
        restingTouched = false;
    }

    /// @dev I1 for the queue: totalOwed, cumOwed and cumPaid agree with the withdrawal records (O is the sum of the
    ///      unpaid records; cumPaid counts payments and cancelled amounts); every id before payHead is paid; what each
    ///      was paid plus what it is still owed is what it was owed when made, less what its resolution cancelled;
    ///      the count of unresolved withdrawals matches.
    function _checkLedger() internal {
        uint256 next = vault.nextWithdrawalId();
        uint256 unpaid;
        uint256 pending;
        uint256 head = vault.payHead();
        bool done = true;
        for (uint256 id = ledgerCursor; id < next; id++) {
            Withdrawal memory w = vault.withdrawal(id);
            if (done && w.paid) ledgerCursor = id + 1;
            else done = false;
            if (!w.paid) unpaid += w.assets;
            if (!w.resolved) pending++;
            WGhost storage g = wg[id];
            if (g.owner != address(0) && g.received + (w.paid ? 0 : w.assets) != g.assets0) {
                _fail("paid + still owed != owed when made (or kept at the resolution)");
            }
            if (id < head && !w.paid) _fail("a withdrawal before payHead is unpaid");
            if (!w.resolved && w.paid) _fail("an unresolved withdrawal is paid");
        }
        if (vault.totalOwed() != unpaid) _fail("totalOwed != unpaid");
        if (vault.cumOwed() - vault.cumPaid() != unpaid) _fail("cumOwed - cumPaid != unpaid");
        if (vault.cumPaid() != paidGhost + cancelledGhost) _fail("cumPaid != payments + cancelled");
        if (vault.pendingWithdrawals() != pending) _fail("pendingWithdrawals != unresolved records");
        if (vault.balanceOf(address(vault)) != _heldFeeShares()) {
            _fail("the vault holds other shares than fees pending");
        }
    }

    /// @dev The performance-fee shares the vault holds for unresolved withdrawals.
    function _heldFeeShares() internal view returns (uint256 sum) {
        uint256 next = vault.nextWithdrawalId();
        for (uint256 id = ledgerCursor; id < next; id++) {
            Withdrawal memory w = vault.withdrawal(id);
            if (!w.resolved) sum += w.feeShares;
        }
    }

    /// @dev Every perp position and every listed token worth at least 10 USD is in the walks, or anyone can bring it
    ///      back (`reactivate`); the active set holds at most MAX_ACTIVE unless a reactivation took it past.
    function _checkCoverage() internal {
        (uint32[] memory active,) = vault.activeMarkets(0);
        TrackedSpot[] memory tracked = _tracked();
        uint256 count = active.length + tracked.length;
        if (count > maxActiveSeen) maxActiveSeen = count;
        if (count > vault.MAX_ACTIVE() && !reactivatedPastMax) _fail("more than MAX_ACTIVE active");
        uint256 open;
        uint256 hidden;
        for (uint256 i = 0; i < perps.length; i++) {
            int64 szi = core.readPosition(address(vault), perps[i]).szi;
            if (szi == 0) continue;
            open++;
            if (!_contains(active, perps[i])) {
                hidden++;
                _hidden(perps[i], count);
            }
        }
        if (open > maxOpenPerpsSeen) maxOpenPerpsSeen = open;
        for (uint256 i = 0; i < spotAssets.length; i++) {
            uint32 asset = spotAssets[i];
            if (_isTracked(tracked, spotToken[asset])) continue;
            if (_tokenValue(asset) >= vault.DUST_USD()) {
                hidden++;
                _hidden(asset, count);
            }
        }
        // What is hidden may come back past MAX_ACTIVE, by `reactivate` or a stop step naming it, now or once a
        // measurement or a deposit in flight lets it, several at once (review 3: the flag was set only from a try).
        if (count + hidden > vault.MAX_ACTIVE()) reactivatedPastMax = true;
    }

    /// @dev `asset` holds something the walks do not read: anyone must be able to reactivate it. It may wait
    ///      (`NotReady`) while a closing-cost measurement runs (outside a stop) or a deposit is in flight (review 3,
    ///      R3-2); past MAX_ACTIVE a token worth less than 1% of the NAV waits for room (`TooManyOpen`, review 3, I-6).
    ///      `_checkCoverage` sets the MAX_ACTIVE flag from the count of hidden assets.
    function _hidden(uint32 asset, uint256 activeCount) internal {
        hiddenSeen++;
        uint256 snap = vm.snapshotState();
        vm.prank(outsiders[0]);
        (bool ok, bytes memory ret) = address(vault).call(abi.encodeCall(vault.reactivate, (asset)));
        vm.revertToState(snap);
        vm.deleteStateSnapshot(snap);
        if (ok) return;
        bytes4 err = ret.length >= 4 ? bytes4(ret) : bytes4(0);
        if (err == IOpenVault.NotReady.selector && vault.pendingToCore() != 0) return;
        if (err == IOpenVault.TooManyOpen.selector && asset >= SPOT_ASSET_OFFSET && activeCount >= vault.MAX_ACTIVE()) {
            int256 nav = vault.netAssets();
            if (nav > 0 && _tokenValue(asset) * BPS < uint256(nav) * REACTIVATE_PAST_MAX_BPS) {
                tokensWaitingForRoom++;
                return;
            }
        }
        _record("hidden asset not reactivatable", string.concat("asset ", vm.toString(asset)));
    }

    /// @dev Resting opening orders: each market's count and the exposure notional match the client ids placed and not
    ///      released.
    function _checkResting() internal {
        uint256 notional;
        uint256 nAssets = perps.length + spotAssets.length;
        uint256[] memory counts = new uint256[](nAssets);
        for (uint256 i = 0; i < counted.length; i++) {
            CloidGhost storage g = cg[counted[i]];
            notional += g.notional;
            counts[_assetIndex(g.asset)]++;
        }
        if (vault.restingOpen() != notional) _fail("restingOpen != resting opening orders not released");
        for (uint256 i = 0; i < nAssets; i++) {
            uint32 asset = i < perps.length ? perps[i] : spotAssets[i - perps.length];
            (, AssetState memory s) = vault.activeMarkets(asset);
            if (s.resting != counts[i]) {
                _fail("a market's resting count != its orders not released");
                break;
            }
        }
    }

    function _assetIndex(uint32 asset) internal view returns (uint256) {
        if (asset < SPOT_ASSET_OFFSET) return asset - perps[0];
        for (uint256 j = 0; j < spotAssets.length; j++) {
            if (spotAssets[j] == asset) return perps.length + j;
        }
        revert("unknown asset");
    }

    function _uncount(uint128 cloid) internal {
        cg[cloid].counted = false;
        for (uint256 i = 0; i < counted.length; i++) {
            if (counted[i] != cloid) continue;
            counted[i] = counted[counted.length - 1];
            counted.pop();
            return;
        }
    }

    function _checkPruned(uint32 asset) internal {
        if (asset < SPOT_ASSET_OFFSET) {
            if (core.readPosition(address(vault), asset).szi != 0) _fail("pruned a perp holding a position");
        } else if (_tokenValue(asset) >= vault.DUST_USD()) {
            _fail("pruned a token worth 10 USD or more");
        }
    }

    /*//////////////////////////////////////////////////////////////
                    Blocks: prices, donations, fills, NAV
    //////////////////////////////////////////////////////////////*/

    function _queueWarp(uint256 dt) internal {
        pendingWarp += dt;
    }

    /// @dev Ends the block and runs `count` more as HyperCore would: credits land, the block rolls, prices and
    ///      donations that were scheduled apply at the new block's start, then queued actions and resting orders run.
    ///      The NAV may move across blocks only by price moves on what the vault holds, donations and fills (their fee,
    ///      and for spot the gap between price and oracle); a USDC deposit still in flight gives slack (R5).
    function _advance(uint256 count) internal {
        fillSlack = 0;
        int256 nav0 = _nav();
        uint256 slack = vault.pendingToCore();
        uint256 f0 = writer.fillCount();
        int256 expected;
        bool liquidated;
        // The liveness drive jumps the blocks in one step: HyperCore runs every action due by then at once.
        uint256 jump = settling && count > 1 ? count - 1 : 0;
        if (jump != 0) count = 1;
        for (uint256 b = 0; b < count; b++) {
            MockCoreDepositWallet(HLConstants.CORE_DEPOSIT_WALLET).flush();
            vm.getRecordedLogs();
            vm.roll(block.number + 1 + jump);
            vm.warp(block.timestamp + 1 + jump + pendingWarp);
            pendingWarp = 0;
            expected += _applyHooks();
            if (core.isLiquidatable(address(vault))) {
                liquidated = true;
                liquidations++;
                lastLiquidationBlock = block.number;
            }
            core.liquidatePositions();
            writer.executeQueuedActions(false);
            core.safeProcessPendingOrders();
        }
        expected += _fillImpact(f0);
        int256 nav1 = _nav();
        if (liquidated || nav0 == type(int256).min || nav1 == type(int256).min) return;
        int256 diff = nav1 - nav0 - expected;
        int256 tol = int256(10 + (writer.fillCount() - f0) * 4 + fillSlack) + int256(slack);
        fillSlack = 0;
        if (diff > tol || diff < -tol) {
            _record(
                "conservation across a block",
                string.concat("NAV moved by ", vm.toString(nav1 - nav0), ", expected ", vm.toString(expected))
            );
        }
    }

    /// @dev Applies scheduled price moves and donations; returns what they add to the NAV.
    function _applyHooks() internal returns (int256 expected) {
        if (pendingPrices) {
            pendingPrices = false;
            for (uint256 i = 0; i < perps.length; i++) {
                uint32 perp = perps[i];
                if (nextOracle[perp] == 0) continue;
                int64 szi = core.readPosition(address(vault), perp).szi;
                expected += int256(szi) * (int256(uint256(nextMark[perp])) - int256(uint256(core.readMarkPx(perp))));
                expected += _tokenRepricing(perp, nextOracle[perp]);
                oracle.set(perp, nextOracle[perp]);
                core.setMarkPx(perp, nextMark[perp]);
                _setSpotPxFor(perp, nextOracle[perp]);
                (nextOracle[perp], nextMark[perp]) = (0, 0);
            }
        }
        if (pendingDonation != 0) {
            expected += _donate();
            pendingDonation = 0;
        }
    }

    function _tokenRepricing(uint32 perp, uint64 newPx) internal returns (int256 delta) {
        TrackedSpot[] memory tracked = _tracked();
        for (uint256 j = 0; j < spotAssets.length; j++) {
            uint32 asset = spotAssets[j];
            if (spotOraclePerp[asset] != perp || !_isTracked(tracked, spotToken[asset])) continue;
            uint256 bal = core.readSpotBalance(address(vault), spotToken[asset]).total;
            delta += int256(bal * newPx / 1e6) - int256(bal * oracle.px(perp) / 1e6);
        }
    }

    function _setSpotPxFor(uint32 perp, uint64 px) internal {
        for (uint256 j = 0; j < spotAssets.length; j++) {
            if (spotOraclePerp[spotAssets[j]] != perp) continue;
            // Spot raw price has 6 decimals for these tokens (8 - szDecimals); oracle raw has 4.
            core.setSpotPx(spotAssets[j] - SPOT_ASSET_OFFSET, px * 100);
        }
    }

    /// @dev Credits the scheduled donation on HyperCore (as a send from an outsider landing at the block's start).
    function _donate() internal returns (int256 added) {
        donations++;
        lastDonationBlock = block.number;
        uint256 amount = uint256(pendingDonation);
        uint8 kind = pendingDonationKind;
        if (kind <= 1) {
            lastUsdcDonationBlock = block.number;
            usdcGiftCount++;
        }
        if (kind == 0) {
            uint64 cur = core.readSpotBalance(address(vault), 0).total;
            core.forceSpotBalance(address(vault), 0, cur + uint64(amount * 100));
            added = int256(amount);
        } else if (kind == 1) {
            uint64 cur = core.readPerpBalance(address(vault), 0);
            core.forcePerpBalance(address(vault), 0, cur + uint64(amount));
            added = int256(amount);
        } else {
            uint64 token = pendingDonationToken;
            // `amount` USDC worth of the token (8 wei decimals), or a sliver under the 10 USD minimum.
            uint256 wei_ = kind == 3 ? amount * 1e8 / 25e6 : 2e8 / 10;
            uint64 cur = core.readSpotBalance(address(vault), token).total;
            core.forceSpotBalance(address(vault), token, cur + uint64(wei_));
            tokenGiftBlock[token] = block.number;
            for (uint256 j = 0; j < spotAssets.length; j++) {
                if (spotToken[spotAssets[j]] != token || !_isTracked(_tracked(), token)) continue;
                added = int256(wei_ * oracle.px(spotOraclePerp[spotAssets[j]]) / 1e6);
            }
        }
    }

    /// @dev What the vault's fills since `from` added to the NAV: minus each perp fee; for spot, the USDC moved plus
    ///      the tokens moved at their oracle while they are counted.
    function _fillImpact(uint256 from) internal returns (int256 impact) {
        uint256 n = writer.fillCount();
        if (n == from) return 0;
        TrackedSpot[] memory tracked = _tracked();
        for (uint256 i = from; i < n; i++) {
            FillRec memory f = writer.fill(i);
            if (f.sender != address(vault)) continue;
            if (f.asset < SPOT_ASSET_OFFSET) {
                impact -= int256(uint256(f.perpFee));
                fillSlack += uint256(f.tokenDelta);
                continue;
            }
            impact += f.usdcDelta / 100;
            if (_isTracked(tracked, spotToken[f.asset])) {
                impact += f.tokenDelta * int256(uint256(oracle.px(spotOraclePerp[f.asset]))) / 1e6;
            }
        }
    }

    /*//////////////////////////////////////////////////////////////
                         Liveness: everyone gets paid
    //////////////////////////////////////////////////////////////*/

    /// @notice HyperCore heals and markets calm (marks back on their oracles). Anyone drives every withdrawal to
    ///         payment (processWithdrawal / reactivate, time passing); then the leader stops the vault and
    ///         anyone closes everything and distributes until every holder is paid. Every call is checked as during the
    ///         campaign.
    bool internal settling;

    function settleAll() external {
        // Every 16th queue / stop / distribution call is gas-estimated here (the campaign itself estimates every
        // one): an estimate runs the call twice more, and with 30 active assets a 30-call deep-profile sequence's
        // drive passed the test gas limit (~1.07B) at every 4th. Blocks are jumped, not stepped (`_advance`).
        gasEvery = 16;
        settling = true;
        settleHeal();
        // Until nothing is owed, bounded (review 3: 30 rounds were too few for a long queue of chunked rounds; a
        // deep-run counterexample needed 31, R3_CampaignRepro). PAY_ROUNDS are hundreds of blocks and closing rounds.
        uint256 payRounds;
        for (; payRounds < PAY_ROUNDS && vault.totalOwed() != 0 && !vault.emergency(); payRounds++) {
            settlePayRound(payRounds);
        }
        if (payRounds > payRoundsMax) payRoundsMax = payRounds;
        settleStop();
        core.dropAllPending(address(vault));
        for (uint256 round = 0; round < DIST_ROUNDS && !distributionDone; round++) {
            settleDistRound(round);
        }
        settleChecks();
        settling = false;
    }

    /// @notice HyperCore heals (no late, refused or ignored actions) and marks go back onto their oracles.
    function settleHeal() public {
        writer.setChaos(0, 0, false);
        for (uint256 i = 0; i < perps.length; i++) {
            nextOracle[perps[i]] = oracle.px(perps[i]);
            nextMark[perps[i]] = oracle.px(perps[i]);
        }
        pendingPrices = true;
        // Past the longest lateness `chaos` gives an order (40 s, beyond `coreCreditBlocks`, which the contracts assume
        // bounds it, W5), so no order sent before the heal lands inside a round the drive sends and is read as its.
        _advance(Math.max(factory.tunables().coreCreditBlocks + 2, MAX_CHAOS_DELAY + 2));
        // An honest leader resends the cancels HyperCore ignored while it misbehaved (W6: a failed action is silent):
        // a resting spot buy left by an ignored cancel locks spot USDC (`hold`) that no funds request can take, and
        // before a stop only the leader can cancel it (review 3: a deep run's drive was "stuck" 834 USDC short with
        // 1,009 USDC on hold; anyone's way out is the overdue stop after WITHDRAWAL_GRACE, then `emergencyCancel`).
        core.dropAllPending(address(vault));
        _end();
    }

    /// @notice Every withdrawal is paid by now (or the vault was stopped), with one case the model allows: what is
    ///         left on HyperCore is under the exchange minimum on every market (no order can close it; a leaver's
    ///         slice of it stays with the holders who remain, charged as if closed), and the last leavers' quotes
    ///         exceed the USDC by what those remnants lock. Then the overdue stop is the way out: after
    ///         WITHDRAWAL_GRACE anyone stops the vault on the unpaid withdrawal, and the distribution follows.
    ///         Anything else unpaid is stuck. Then the leader stops the vault.
    function settleStop() public {
        if (vault.totalOwed() != 0 && !vault.emergency()) {
            uint256 cash = usdc.balanceOf(address(vault)) - vault.totalUnclaimed() - vault.distributionOwed();
            uint256 shortfall = vault.totalOwed() > cash ? vault.totalOwed() - cash : 0;
            if (_closable() || shortfall > _coreAccountValue()) {
                _record("liveness: a withdrawal is stuck", string.concat("owed ", vm.toString(vault.totalOwed())));
            } else {
                remnantStops++;
                uint256 id = vault.payHead();
                vm.warp(Math.max(block.timestamp, vault.withdrawal(id).requestedAt + vault.WITHDRAWAL_GRACE()));
                _advance(1);
                _call(
                    K_STOP,
                    outsiders[0],
                    abi.encodeCall(vault.triggerEmergency, (id, perps, new uint32[](0), new uint64[](0)))
                );
                if (!vault.emergency()) _record("liveness: no overdue stop", vm.toString(id));
                stops++;
            }
        }
        if (!vault.emergency()) {
            _call(K_STOP, leader, abi.encodeCall(vault.triggerEmergency, (0, perps, new uint32[](0), new uint64[](0))));
            stops++;
        }
    }

    /// @dev Whether an order can still close something: a perp position worth the exchange minimum (10 USD) or more,
    ///      a tracked token whose whole lots are, or equity in a HyperCore vault.
    function _closable() internal returns (bool) {
        for (uint256 i = 0; i < perps.length; i++) {
            PrecompileLib.Position memory p = core.readPosition(address(vault), perps[i]);
            if (p.szi == 0) continue;
            uint256 size = uint256(uint64(p.szi < 0 ? -p.szi : p.szi));
            uint256 notional = size * oracle.px(perps[i]) / 10 ** (PrecompileLib.perpAssetInfo(perps[i]).szDecimals + 2);
            if (notional >= vault.DUST_USD()) return true;
        }
        for (uint256 i = 0; i < spotAssets.length; i++) {
            uint256 bal = core.readSpotBalance(address(vault), spotToken[spotAssets[i]]).total;
            if ((bal / 1e6 * 1e6) * oracle.px(spotOraclePerp[spotAssets[i]]) / 1e6 >= vault.DUST_USD()) return true;
        }
        (,,, address[] memory coreVaults) = vault.lists();
        return coreVaults.length != 0;
    }

    /// @dev The HyperCore perp account's value (USDC, 6 decimals), plus its free spot USDC.
    function _coreAccountValue() internal returns (uint256) {
        int64 v = PrecompileLib.accountMarginSummary(0, address(vault)).accountValue;
        PrecompileLib.SpotBalance memory sb = core.readSpotBalance(address(vault), 0);
        return (v > 0 ? uint256(uint64(v)) : 0) + uint256(sb.total) / 100;
    }

    /// @notice One round of paying withdrawals as anyone can: reactivate what is hidden, processWithdrawal on
    ///         withdrawals whose round is still going out or whose closes are due to be read, and on up to 10 unpaid
    ///         withdrawals; the credit window every fourth round (a resolution waits for it), a few blocks otherwise.
    ///         A withdrawal cancelled for its band is made again by its owner at the widest band.
    function settlePayRound(uint256 round) public {
        {
            _advance(1);
            _reactivateHidden();
            _pushOpenRounds();
            uint256 next = vault.nextWithdrawalId();
            uint256 tries;
            for (uint256 id = vault.payHead(); id < next && tries < 10; id++) {
                if (vault.withdrawal(id).paid) continue;
                tries++;
                uint256 lowest = _lowestUnresolved();
                (bool ok,) = _call(K_PROCESS, outsiders[0], abi.encodeCall(vault.processWithdrawal, (id)));
                if (ok) _checkProcessed(id, lowest);
            }
            _advance(round % 4 == 3 ? factory.tunables().coreCreditBlocks + 2 : 3);
            _end();
        }
    }

    /// @dev A `distribute` that reverted `PositionsOpen` while nothing an order can close is left (every perp flat,
    ///      every tracked token's whole lots worth less than the 10 USD order minimum at its oracle, no HyperCore vault
    ///      equity): the distribution must never wait on a balance no sale can take
    ///      (StrictRandomRegressions.test_fixed_subLotTokenDustDoesNotBlockTheDistribution). Counts balances worth 10
    ///      USD or more whose sellable part is less, which the old dust test waited on.
    function _checkDustBlock(bool ok, bytes memory ret) internal {
        TrackedSpot[] memory tracked = _tracked();
        bool subLot;
        for (uint256 i = 0; i < spotAssets.length; i++) {
            uint32 asset = spotAssets[i];
            if (!_isTracked(tracked, spotToken[asset])) continue;
            uint256 bal = core.readSpotBalance(address(vault), spotToken[asset]).total;
            uint256 px = oracle.px(spotOraclePerp[asset]);
            // Lots of 0.01 token (1e6 wei); value = wei x raw oracle / 1e6 (USDC, 6 decimals).
            if ((bal / 1e6 * 1e6) * px / 1e6 >= vault.DUST_USD()) return;
            if (bal * px / 1e6 >= vault.DUST_USD()) subLot = true;
        }
        if (subLot) subLotDustSeen++;
        if (ok || ret.length < 4 || bytes4(ret) != IOpenVault.PositionsOpen.selector) return;
        for (uint256 i = 0; i < perps.length; i++) {
            if (core.readPosition(address(vault), perps[i]).szi != 0) return;
        }
        (,,, address[] memory coreVaults) = vault.lists();
        if (coreVaults.length != 0) return;
        _record("token stuck under the minimum", "distribute waits on a balance no order can sell");
    }

    /// @dev processWithdrawal on up to 10 unresolved withdrawals (a round still going out gets its next chunk; one
    ///      whose closes landed is resolved when the queue reaches it).
    function _pushOpenRounds() internal {
        uint256 next = vault.nextWithdrawalId();
        uint256 pushed;
        for (uint256 id = ledgerCursor; id < next && pushed < 10; id++) {
            if (vault.withdrawal(id).resolved) continue;
            pushed++;
            uint256 lowest = _lowestUnresolved();
            (bool ok,) = _call(K_PROCESS, outsiders[0], abi.encodeCall(vault.processWithdrawal, (id)));
            if (ok) _checkProcessed(id, lowest);
        }
    }

    function _reactivateHidden() internal {
        for (uint256 i = 0; i < perps.length; i++) {
            if (core.readPosition(address(vault), perps[i]).szi == 0) continue;
            (, AssetState memory s) = vault.activeMarkets(perps[i]);
            if (!s.active) _call(K_REACTIVATE, outsiders[0], abi.encodeCall(vault.reactivate, (perps[i])));
        }
        TrackedSpot[] memory tracked = _tracked();
        for (uint256 i = 0; i < spotAssets.length; i++) {
            if (_isTracked(tracked, spotToken[spotAssets[i]]) || _tokenValue(spotAssets[i]) < vault.DUST_USD()) {
                continue;
            }
            _call(K_REACTIVATE, outsiders[0], abi.encodeCall(vault.reactivate, (spotAssets[i])));
        }
    }

    /// @notice One round of the distribution as anyone can run it: emergencyClose until nothing is due, blocks for the
    ///         fills, distribute. (A stop cancels resting orders by HyperCore order id, `emergencyCancel`; the simulator
    ///         cannot match order ids, so `settleAll` drops them directly before the first round.)
    function settleDistRound(uint256 round) public {
        {
            _queueWarp(vault.EMERGENCY_STEP_DELAY());
            _advance(1);
            _reactivateHidden();
            for (uint256 k = 0; k < 6; k++) {
                (bool ok,) = _call(K_ECLOSE, outsiders[1], abi.encodeCall(vault.emergencyClose, (perps)));
                if (!ok) break;
            }
            _advance(round % 4 == 3 ? factory.tunables().coreCreditBlocks + 1 : 3);
            for (uint256 k = 0; k < 3 && !distributionDone; k++) {
                (bool done, bytes memory ret) =
                    _call(K_DISTRIBUTE, outsiders[1], abi.encodeCall(vault.distribute, (10)));
                _checkDustBlock(done, ret);
                if (done) {
                    uint256 paid = abi.decode(ret, (uint256));
                    // Done once a call pays nobody with every round through, nothing left to share (below dust idle
                    // on HyperEVM and free on HyperCore; a call that asked HyperCore for USDC pays it a block later)
                    // and nothing owed: `distribute` alone cancels every withdrawal the stop found unresolved and
                    // pays the queue; no processWithdrawal is called after the stop. And no USDC asked from HyperCore
                    // still on its way (neither free there nor idle here yet): the last request two blocks old.
                    distributionDone = paid == 0 && vault.paidPerShare() != 0
                        && vault.distributeCursor() >= vault.holderCount() && vault.idleAssets() < vault.DUST_USD()
                        && _coreFree() < vault.DUST_USD() && vault.lastFundsRequestBlock() + 2 <= block.number;
                    if (distributionDone && (vault.totalOwed() != 0 || vault.pendingWithdrawals() != 0)) {
                        // The queue still paying (USDC asked from HyperCore a block ago) or cancellations not yet
                        // reached: later calls finish them.
                        pendingLeftAfterDistribution++;
                        distributionDone = false;
                    }
                }
                _advance(2);
            }
            _end();
        }
    }

    /// @notice After the distribution: every holder paid every round, nothing owed, nothing left on HyperEVM.
    function settleChecks() public {
        settled = true;
        if (!distributionDone) {
            _record("liveness: distribution stuck", "");
            return;
        }
        if (vault.totalOwed() != 0) _record("liveness: owed after stop", "");
        uint256 pps = vault.paidPerShare();
        for (uint256 i = 0; i < depositors.length + 2; i++) {
            address h = i < depositors.length ? depositors[i] : i == depositors.length ? leader : feeRouter;
            if (vault.balanceOf(h) != 0 && vault.holderPaidPerShare(h) != pps) {
                _record("liveness: holder unpaid", vm.toString(h));
            }
        }
        if (vault.idleAssets() >= vault.DUST_USD()) _record("liveness: USDC undistributed", "");
    }

    /*//////////////////////////////////////////////////////////////
                                 Helpers
    //////////////////////////////////////////////////////////////*/

    function _record(bytes32 what, string memory detail) internal {
        violationCount[what]++;
        if (tolerated[what]) return;
        violations++;
        if (bytes(firstViolation).length == 0) {
            firstViolation = string.concat(_str(what), " | ", detail, " | step ", vm.toString(step));
        }
    }

    function _fail(string memory what) internal {
        _record(_b32(what), what);
    }

    function _b32(string memory s) internal pure returns (bytes32 r) {
        bytes memory b = bytes(s);
        assembly {
            r := mload(add(b, 32))
        }
        if (b.length < 32) r &= bytes32(type(uint256).max << (8 * (32 - b.length)));
    }

    function _str(bytes32 b) internal pure returns (string memory) {
        uint256 n;
        while (n < 32 && b[n] != 0) n++;
        bytes memory s = new bytes(n);
        for (uint256 i = 0; i < n; i++) {
            s[i] = b[i];
        }
        return string(s);
    }

    function _nav() internal view returns (int256) {
        try vault.netAssets() returns (int256 nav) {
            return nav;
        } catch {
            return type(int256).min;
        }
    }

    function _price() internal view returns (uint256) {
        try vault.sharePrice() returns (uint256 p) {
            return p;
        } catch {
            return 0;
        }
    }

    function _diff(uint256 a, uint256 b) internal pure returns (uint256) {
        return a > b ? a - b : b - a;
    }

    function _holder(uint256 who) internal view returns (address) {
        uint256 n = depositors.length + 1;
        uint256 pick = who % n;
        return pick == depositors.length ? leader : depositors[pick];
    }

    function _outsider(uint256 who) internal view returns (address) {
        return outsiders[who % outsiders.length];
    }

    function _anyone(uint256 who) internal view returns (address) {
        uint256 pick = who % 4;
        if (pick == 0) return _outsider(who >> 2);
        if (pick == 1) return _holder(who >> 2);
        if (pick == 2) return trader;
        return outsiders[outsiders.length - 1];
    }

    function _isDepositor(address a) internal view returns (bool) {
        for (uint256 i = 0; i < depositors.length; i++) {
            if (depositors[i] == a) return true;
        }
        return false;
    }

    /// @dev Whether `perp`'s reference now (the worse of mark and oracle for a `buy` or a sell) is within `bandBps` of
    ///      `ref`, the reference its close was sent at (CoreOrders._inBand).
    function _closeInBand(uint32 perp, bool buy, uint64 ref, uint16 bandBps) internal view returns (bool) {
        (uint64 mark, uint64 orc) = (PrecompileLib.markPx(perp), PrecompileLib.oraclePx(perp));
        uint256 now_ = buy ? (mark < orc ? mark : orc) : (mark > orc ? mark : orc);
        return buy ? now_ * BPS <= uint256(ref) * (BPS + bandBps) : now_ * BPS >= uint256(ref) * (BPS - bandBps);
    }

    /// @dev The lowest withdrawal not resolved yet (`nextWithdrawalId` when every one is), as the contract's
    ///      `_nextRound`: the only one whose closing round may be out.
    function _lowestUnresolved() internal view returns (uint256 id) {
        uint256 next = vault.nextWithdrawalId();
        for (id = vault.payHead(); id < next && vault.withdrawal(id).resolved; id++) {}
    }

    function _pickId(uint256 seed) internal view returns (uint256) {
        uint256 next = vault.nextWithdrawalId();
        if (next == 0 || seed % 11 == 0) return next + seed % 3;
        // Mostly the unpaid ones near the head.
        uint256 head = vault.payHead();
        if (seed % 3 != 0 && head < next) return head + (seed >> 4) % (next - head);
        return seed % next;
    }

    function _pickAsset(uint256 seed) internal view returns (uint32) {
        uint256 pick = (seed >> 2) % (perps.length + spotAssets.length + 1);
        if (pick < perps.length) return perps[pick];
        if (pick < perps.length + spotAssets.length) return spotAssets[pick - perps.length];
        return 999;
    }

    /// @dev USDC HyperCore could send to HyperEVM now (as the vault counts it): spot minus holds, withdrawable margin.
    function _coreFree() internal returns (uint256) {
        PrecompileLib.SpotBalance memory spot = core.readSpotBalance(address(vault), 0);
        return (spot.total > spot.hold ? spot.total - spot.hold : 0) / 100 + core.hlWithdrawable(address(vault));
    }

    function _someHidden(uint32 fallback_) internal returns (uint32) {
        (uint32[] memory active,) = vault.activeMarkets(0);
        for (uint256 i = 0; i < perps.length; i++) {
            if (core.readPosition(address(vault), perps[i]).szi != 0 && !_contains(active, perps[i])) return perps[i];
        }
        TrackedSpot[] memory tracked = _tracked();
        for (uint256 i = 0; i < spotAssets.length; i++) {
            if (!_isTracked(tracked, spotToken[spotAssets[i]]) && _tokenValue(spotAssets[i]) >= vault.DUST_USD()) {
                return spotAssets[i];
            }
        }
        return fallback_;
    }

    function _someActive(uint32 fallback_, uint256 seed) internal view returns (uint32) {
        (uint32[] memory active,) = vault.activeMarkets(0);
        TrackedSpot[] memory tracked = _tracked();
        uint256 n = active.length + tracked.length;
        if (n == 0) return fallback_;
        uint256 pick = (seed >> 16) % n;
        return pick < active.length ? active[pick] : uint32(SPOT_ASSET_OFFSET + tracked[pick - active.length].spotIndex);
    }

    function _someListedPerps(uint256 seed) internal view returns (uint32[] memory list) {
        uint256 n = seed % 4;
        list = new uint32[](n);
        for (uint256 i = 0; i < n; i++) {
            list[i] = perps[uint256(keccak256(abi.encode(seed, i))) % perps.length];
        }
    }

    /// @dev A limit price `offBps` from the perp's oracle (at most 0.99% inside the 1% band when offBps < 100),
    ///      crossing for a buy above it / a sell below it, rounded to the tick.
    function _limitNear(uint32 perp, bool isBuy, uint256 offBps) internal view returns (uint64) {
        uint256 o = uint256(oracle.px(perp)) * 1e4;
        uint256 px = isBuy ? o * (BPS + offBps) / BPS : o * (BPS - offBps) / BPS;
        return uint64(px / 1e4 * 1e4);
    }

    function _fundUser(address user, uint256 amount) internal {
        if (usdc.balanceOf(user) < amount) deal(address(usdc), user, usdc.balanceOf(user) + amount + 100_000e6);
        if (usdc.allowance(user, address(vault)) < amount) {
            vm.prank(user);
            usdc.approve(address(vault), type(uint256).max);
        }
    }

    function _tracked() internal view returns (TrackedSpot[] memory list) {
        (,, list,) = vault.lists();
    }

    function _isTracked(TrackedSpot[] memory list, uint64 token) internal pure returns (bool) {
        for (uint256 i = 0; i < list.length; i++) {
            if (list[i].token == token) return true;
        }
        return false;
    }

    function _contains(uint32[] memory list, uint32 x) internal pure returns (bool) {
        for (uint256 i = 0; i < list.length; i++) {
            if (list[i] == x) return true;
        }
        return false;
    }

    /// @dev The vault's balance of `asset`'s token at its oracle (USDC, 6 decimals).
    function _tokenValue(uint32 asset) internal returns (uint256) {
        uint256 bal = core.readSpotBalance(address(vault), spotToken[asset]).total;
        return bal * oracle.px(spotOraclePerp[asset]) / 1e6;
    }

    /// @dev Which listed tokens are tracked, one bit each.
    function _trackedMask() internal view returns (uint256 mask) {
        TrackedSpot[] memory tracked = _tracked();
        for (uint256 i = 0; i < spotAssets.length; i++) {
            if (_isTracked(tracked, spotToken[spotAssets[i]])) mask |= 1 << i;
        }
    }

    /// @dev The value of tokens that joined the tracked list during the call, minus that of tokens that left it.
    function _trackedChange() internal returns (int256 change) {
        uint256 nowMask = _trackedMask();
        for (uint256 i = 0; i < spotAssets.length; i++) {
            bool was = c.trackedBefore & (1 << i) != 0;
            bool is_ = nowMask & (1 << i) != 0;
            if (was == is_) continue;
            int256 v = int256(_tokenValue(spotAssets[i]));
            change += is_ ? v : -v;
        }
    }

    function _balancesHash() internal view returns (bytes32 h) {
        h = keccak256(abi.encode(vault.balanceOf(leader), vault.balanceOf(feeRouter)));
        for (uint256 i = 0; i < depositors.length; i++) {
            h = keccak256(abi.encode(h, vault.balanceOf(depositors[i])));
        }
    }

    function _ingestExistingWithdrawals() internal {}
}
