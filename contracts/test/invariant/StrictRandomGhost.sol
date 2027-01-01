// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Test} from "forge-std/Test.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {VaultFactory} from "../../src/VaultFactory.sol";
import {BPS, SPOT_ASSET_OFFSET} from "../../src/types/Constants.sol";
import {TrackedSpot} from "../../src/types/VaultTypes.sol";
import {ChaosCoreWriter, PxStub, SIM_CORE, SIM_WRITER, SimHyperCore} from "./StrictRandomSim.sol";

/// @notice Layer 1 of the strict random campaign's handler: what it tracks beside the vault (ghost state: every
///         withdrawal, resting order, block hook and statistic), the constants, and the helpers every layer uses.
///         StrictRandomChecks (the call wrapper and the rules checked after every call) and StrictRandomActions (the
///         fuzzed actions and the liveness drive) build on it; StrictRandomHandler is the deployed contract.
abstract contract StrictRandomGhost is Test {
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
    /// @dev OpenVaultStop.MAX_WALKED (internal): `reactivate` never takes a token past this many assets walked.
    uint256 internal constant MAX_WALKED = 32;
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
        /// @dev Shares locked at the request, the unit price quoted then, the shares paid and the USDC received.
        uint256 shares;
        uint256 unit0;
        uint256 paidShares;
        uint256 received;
    }

    uint256[] public ids;
    mapping(uint256 id => WGhost) public wg;
    uint256 public paidGhost;
    /// @dev What the payments held back, together: the shares paid at the exit price before the call less what they
    ///      got (the closing charge and the performance fee; what the closing rounds' realised cost is measured
    ///      against, `closingCost`).
    uint256 public chargesCollected;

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
        /// @dev The call sent a closing round or a chunk of one.
        bool reduced;
        /// @dev Before the call: a closing round was due (one partly out, or none within the credit window).
        bool roundDue;
        /// @dev Before the call: the queue needed more than the free USDC on HyperEVM and HyperCore could pay (the
        ///      locked shares at the exit price less their charges), the contract's rule for sending a round.
        bool shortBefore;
    }

    /// @dev Share balances of the leader and the depositors before the call, and what the call's events move for each
    ///      (deposits, burns, fee shares held and paid, shares given back): every share must move by an event.
    uint256[] internal balBefore;
    int256[] internal balExpected;

    Ctx internal c;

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
    /// @dev Closing rounds sent (a round over several calls counts once, at its last) and those that took more than
    ///      one call.
    uint256 public rounds;
    uint256 public chunkedRounds;
    /// @dev The last block a token was given to the vault in, and the last block the vault's positions were
    ///      liquidated in (the NAV conservation check across blocks books them).
    mapping(uint64 token => uint256) internal tokenGiftBlock;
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
    /// @dev The liveness drive is running.
    bool internal settling;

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

    /// @dev The vault's USDC on HyperEVM that is not held for owners or set aside by the distribution (`_cash`).
    function _cash() internal view returns (uint256) {
        uint256 balance = usdc.balanceOf(address(vault));
        uint256 reserved = vault.totalUnclaimed() + vault.distributionOwed();
        return balance > reserved ? balance - reserved : 0;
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
