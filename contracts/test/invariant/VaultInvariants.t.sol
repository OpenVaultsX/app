// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";

import {MockCoreDepositWallet} from "../mocks/MockCoreDepositWallet.sol";
import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";
import {HyperCore} from "@hyper-evm-lib/test/simulation/HyperCore.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {VaultFactory} from "../../src/VaultFactory.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {IReferralRouter} from "../../src/interfaces/IReferralRouter.sol";
import {PlatformParams, TrackedSpot, TradingMode, VaultParams, Withdrawal} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Random actions against one vault. Ghost variables record what the vault must keep true.
contract VaultHandler is Test {
    uint32 internal constant HYPE_PERP = 150;
    uint64 internal constant HYPE_RAW_PX = 250_000;
    address internal constant CORE_WRITER = 0x3333333333333333333333333333333333333333;
    uint256 internal constant BPS = 10_000;

    OpenVault public immutable vault;
    HyperCore internal immutable hyperCore;
    IERC20 internal immutable usdc;
    address internal immutable leader;
    address internal immutable feeRouter;
    /// @dev The band the handler's withdrawals choose for their closes (2%).
    uint16 internal constant WITHDRAW_SLIPPAGE_BPS = 200;
    VaultFactory internal immutable factory;
    address internal immutable platformOwner;
    address internal immutable stranger;
    address[] internal actors;
    IReferralRouter internal immutable referralRouter;
    /// @dev Owners of referral codes: `refs[0]` is the vault's leader referrer; none of them ever deposits.
    address[] internal refs;
    bytes32[] internal codes;

    /// @dev NAV the vault must have: start + settled deposits + injected PnL − everything owed to withdrawers.
    int256 public expectedNav;
    uint256[] public ids;
    /// @dev Set if a deposit or withdrawal lowered the share price for the holders who stayed.
    bool public diluted;
    /// @dev Set if a withdrawal was owed more than its shares were worth at the lower of its two prices.
    bool public overpaid;
    /// @dev Set if closing positions for a withdrawal cost the vault more than the close fee that withdrawal paid,
    ///      i.e. the holders who stayed paid for someone else's exit.
    bool public stayersPaidForExit;
    /// @dev Exchange fees on the leader's own trades; they lower NAV by design.
    int256 public tradingCosts;
    /// @dev Withdrawals that had to close part of the positions.
    uint256 public closingWithdrawals;
    uint256 public closeRounds;
    uint256 public paidTotal;

    // ---- ghosts for the extended invariants ----

    /// @dev Set if settling an entry or exit raised the price for the others by more than what the newcomer left in
    ///      the vault (entry fee, the gap to the higher price) or the withdrawer paid (close fee).
    bool public priceMovedByEntryOrExit;
    /// @dev Set if a deposit by someone else, or a withdrawal / transfer by the leader, left the leader below the
    ///      minimum share outside an emergency.
    bool public leaderShareBroken;
    /// @dev Per withdrawal id: shares and price at request, USDC fixed at settlement (what its resolution kept once
    ///      resolved), the closing charge, the performance fee's shares held by the vault until the resolution, and
    ///      USDC received by the owner.
    mapping(uint256 id => uint256) public requestShares;
    mapping(uint256 id => uint256) public requestPrice;
    mapping(uint256 id => uint256) public settledAssets;
    mapping(uint256 id => uint256) public closeFee;
    mapping(uint256 id => uint256) public pendingFee;
    mapping(uint256 id => address) public ownerOf;
    /// @dev Set if a resolution kept other than the filled part, gave back other than the rest, or moved the fee's
    ///      shares other than by the filled part's split.
    bool public resolutionMismatch;
    uint256 public resolutions;
    uint256 public cancellations;
    uint256 public partials;
    /// @dev The book the next withdrawal's closes land on: THIN_UNFILLED drops them (the mark sits under the band for
    ///      that block), THIN_PARTIAL also lets the key's own reduce-only sell fill in that block, for part of the
    ///      leaver's slice; counted per round sent that way.
    uint8 internal thinBook;
    uint8 internal constant THIN_UNFILLED = 1;
    uint8 internal constant THIN_PARTIAL = 2;
    uint256 public unfilledRounds;
    uint256 public partialRounds;
    /// @dev The share price before the call being checked (what a resolution's returned shares are worth now).
    uint256 internal priceBeforeCall;
    /// @dev Close fees charged, and what closing cost, over all withdrawals (a retry round closes what the whole
    ///      queue misses, so costs are compared in total). Closes for withdrawals that settled without closing (the
    ///      free margin they counted on was traded away afterwards) charge nothing and are counted apart.
    uint256 public totalCloseFees;
    uint256 public totalCloseCost;
    uint256 public unchargedCloseCost;
    mapping(uint256 id => uint256) public receivedAssets;
    /// @dev Set if a payout differed from the settled amount, money moved without the withdrawal being marked paid,
    ///      or what a withdrawal is owed changed after settlement.
    bool public payoutMismatch;
    /// @dev Set if a withdrawal stayed unpaid after processing although HyperEVM held enough to pay it and every
    ///      withdrawal before it.
    bool public payableButUnpaid;
    /// @dev Set if a withdrawal was paid while an earlier one was still waiting for its USDC.
    bool public paidOutOfOrder;
    /// @dev Set if USDC owed to withdrawers that sat on HyperEVM was sent back to HyperCore.
    bool public owedUsdcRedeployed;
    /// @dev FeeRouter balances seen so far, and the platform entry fees it must have received.
    uint256 public routerSharesSeen;
    uint256 public routerUsdcSeen;
    uint256 public platformFeesPaid;
    bool public feeRouterLost;
    /// @dev Set if the FeeRouter gained shares outside a withdrawal's performance fee, or a withdrawal moved other
    ///      than performanceFeeBps of the holder's gain above their entry price to the leader and the platform.
    bool public feeOutsideProfit;
    uint256 public feesTaken;
    /// @dev Referrals: USDC credited to referrers in the router (entry fees, and performance fees after a stop) and
    ///      claimed from it; vault shares paid to referrers at withdrawals; set if a credit did not match the fee
    ///      split the vault's settings give, or came from anyone but the router.
    uint256 public referralUsdcCredited;
    uint256 public referralUsdcClaimed;
    uint256 public referralSharesPaid;
    bool public referralMismatch;
    /// @dev Set if an actor's referrer changed once set.
    bool public referrerChanged;
    mapping(address actor => address) public ghostReferrer;
    uint256 public referralsSet;
    /// @dev Set if shares moved from one address to another.
    bool public sharesMoved;
    /// @dev Emergency bookkeeping.
    bool public depositAfterEmergency;
    bool public agentChangedAfterEmergency;
    bool public unjustifiedEmergency;
    bool public justifiedEmergencyRefused;
    bool public emergencyOrderRuleBroken;
    uint256 public emergencies;
    uint256 public emergencyCloses;
    /// @dev Access control and key rotation.
    bool public outsiderChangedSomething;
    uint256 public outsiderAttempts;
    mapping(address key => bool) public keyUsed;
    bool public keyRuleBroken;
    uint256 public rotations;

    bytes32 internal constant DEPOSITED = keccak256("Deposited(address,uint256,uint256,uint256)");
    bytes32 internal constant WITHDRAWN =
        keccak256("Withdrawn(uint256,address,uint256,uint256,uint256,uint256,uint256)");
    bytes32 internal constant PAID = keccak256("WithdrawalPaid(uint256,address,uint256)");

    constructor(
        OpenVault vault_,
        HyperCore hyperCore_,
        IERC20 usdc_,
        address leader_,
        address[] memory actors_,
        VaultFactory factory_,
        address platformOwner_,
        address[] memory refs_,
        bytes32[] memory codes_
    ) {
        vault = vault_;
        refs = refs_;
        codes = codes_;
        referralRouter = IReferralRouter(vault_.referralRouter());
        hyperCore = hyperCore_;
        usdc = usdc_;
        leader = leader_;
        actors = actors_;
        factory = factory_;
        platformOwner = platformOwner_;
        feeRouter = vault_.feeRouter();
        stranger = makeAddr("stranger");
        expectedNav = vault_.netAssets();
        routerSharesSeen = vault_.balanceOf(feeRouter);
        routerUsdcSeen = usdc_.balanceOf(feeRouter);
        platformFeesPaid = routerUsdcSeen;
        keyUsed[vault_.agent()] = true;
    }

    /// @dev After every action: the FeeRouter never loses anything and gains shares only from performance fees.
    modifier watched() {
        _;
        if (vault.pendingToCore() != 0) {
            (inFlightBound, inFlightBlock) = (vault.pendingToCore(), vault.pendingToCoreBlock());
        }
        uint256 shares = vault.balanceOf(feeRouter);
        if (shares < routerSharesSeen) feeRouterLost = true;
        if (shares > routerSharesSeen) feeOutsideProfit = true;
        routerSharesSeen = shares;
        uint256 cash = usdc.balanceOf(feeRouter);
        if (cash < routerUsdcSeen) feeRouterLost = true;
        routerUsdcSeen = cash;
    }

    function actorCount() external view returns (uint256) {
        return actors.length;
    }

    function actorAt(uint256 i) external view returns (address) {
        return actors[i];
    }

    function idCount() external view returns (uint256) {
        return ids.length;
    }

    function deposit(uint256 actorSeed, uint256 amount) external watched {
        _deposit(actors[actorSeed % actors.length], bound(amount, 1e6, 20_000e6), bytes32(0));
    }

    /// @dev An actor takes a referral code: through the router, or with a deposit (a third of the time with a code
    ///      nobody owns, which must revert and change nothing). The first referrer stays.
    function referral(uint256 actorSeed, uint256 codeSeed, uint256 amount) external watched {
        address actor = actors[actorSeed % actors.length];
        bytes32 code = codeSeed % 3 == 0 ? bytes32("nobody-owns-this") : codes[(codeSeed / 3) % codes.length];
        // An active binding (the router answers it while it lasts) never changes; an expired one may be replaced.
        address before = referralRouter.referrerOf(actor);
        if (codeSeed % 2 == 0) {
            vm.prank(actor);
            try referralRouter.setReferrer(code) {
                // A code nobody owns goes through only when a referrer is set already (nothing to do).
                if (code == bytes32("nobody-owns-this") && before == address(0)) referralMismatch = true;
            } catch {}
        } else {
            _deposit(actor, bound(amount, 1e6, 20_000e6), code);
        }
        address after_ = referralRouter.referrerOf(actor);
        if (before != address(0) && after_ != before) referrerChanged = true;
        if (before == address(0) && after_ != address(0)) {
            if (code == bytes32("nobody-owns-this") || referralRouter.codeOwner(code) != after_) {
                referralMismatch = true;
            }
            ghostReferrer[actor] = after_;
            referralsSet++;
        }
    }

    /// @dev A referrer claims what the router owes them.
    function claimReferral(uint256 seed) external watched {
        address ref = refs[seed % refs.length];
        uint256 owed = referralRouter.usdcBalance(ref);
        uint256 hypeOwed = referralRouter.hypeBalance(ref);
        (uint256 before, uint256 hypeBefore) = (usdc.balanceOf(ref), ref.balance);
        vm.prank(ref);
        try referralRouter.claim(payable(ref)) {
            if (usdc.balanceOf(ref) - before != owed || ref.balance - hypeBefore != hypeOwed) referralMismatch = true;
            if (owed == 0 && hypeOwed == 0) referralMismatch = true;
            referralUsdcClaimed += owed;
        } catch {
            if (owed != 0 || hypeOwed != 0) referralMismatch = true;
        }
    }

    /// @dev Whom a fee `payer` pays now is shared with, as the vault resolves it: their active binding; the leader
    ///      without one, the leader referrer while the leader's binding lasts; a depositor without one, nobody.
    function _referrerFor(address payer) internal view returns (address referrer) {
        referrer = referralRouter.referrerOf(payer);
        if (referrer == address(0) && payer == vault.leader() && block.timestamp < vault.leaderReferrerUntil()) {
            referrer = vault.leaderReferrer();
        }
        if (referrer == payer) referrer = address(0);
    }

    /// @dev Whether `payer` is inside the referee's discount window now (no platform entry fee).
    function _discounted(address payer) internal view returns (bool) {
        (,, uint64 discountUntil) = referralRouter.referralOf(payer);
        return block.timestamp < discountUntil;
    }

    /// @dev USDC credited to referrers by this call (router `Credited` events with the USDC token); a credit by anyone
    ///      else, or for another vault, is a mismatch.
    function _readCredits(Vm.Log[] memory logs) internal returns (uint256 credited) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] != IReferralRouter.Credited.selector) continue;
            if (logs[i].emitter != address(referralRouter)) {
                referralMismatch = true;
                continue;
            }
            if (address(uint160(uint256(logs[i].topics[2]))) != address(vault)) referralMismatch = true;
            (, address token, uint256 amount) = abi.decode(logs[i].data, (uint8, address, uint256));
            if (token == address(usdc)) credited += amount;
        }
        referralUsdcCredited += credited;
    }

    /// @dev The leader adds to their own stake, which makes room for others under the minimum leader share.
    function leaderDeposit(uint256 amount) external watched {
        _deposit(leader, bound(amount, 1e6, 5000e6), bytes32(0));
    }

    /// @dev A deposit mints its shares at the live price and moves the USDC to HyperCore (after paying waiting
    ///      withdrawals); the price for the others does not fall, and rises only by the entry fee.
    /// @dev The vault's USDC in flight to HyperCore last seen after a call, and the block it was sent in: until
    ///      CORE_CREDIT_BLOCKS later a move of over half of it before any call saw it land can make its landing look
    ///      undone or early, so the NAV may be off by up to that much (the bound the vault accepts, open-risks R5);
    ///      after that, not at all.
    uint256 public inFlightBound;
    uint256 public inFlightBlock;

    function _deposit(address actor, uint256 amount, bytes32 code) internal {
        bool wasEmergency = vault.emergency();
        (uint256 before, uint256 stayers) = (_crystallizedPrice(), vault.totalSupply());
        priceBeforeCall = before;
        FeeCtx memory f = FeeCtx(vault.balanceOf(feeRouter), vault.balanceOf(leader), actor);
        uint256 sentBefore = _sentToCoreThisBlock();
        // The referrer the fee goes to: the one the code sets now (if any and none active), else as the vault
        // resolves it; a binding set now also opens the referee's discount window at once.
        address referrer = _referrerFor(actor);
        bool discounted = _discounted(actor);
        if (code != bytes32(0) && referralRouter.referrerOf(actor) == address(0)) {
            address owner = referralRouter.codeOwner(code);
            if (owner != address(0) && owner != actor) {
                referrer = owner;
                discounted = referralRouter.refereeDiscount() != 0;
            }
        }
        vm.recordLogs();
        vm.prank(actor);
        bool ok;
        if (code == bytes32(0)) {
            try vault.deposit(amount, type(uint256).max) {
                ok = true;
            } catch {}
        } else {
            try vault.deposit(amount, type(uint256).max, code) {
                ok = true;
            } catch {}
        }
        if (ok) {
            if (wasEmergency) depositAfterEmergency = true;
            // No platform fee inside the referee's discount window, so nothing for the referrer either.
            uint256 fee = discounted ? 0 : amount * vault.platformEntryFeePpm() / 1_000_000;
            uint256 part = referrer == address(0) ? 0 : fee * vault.referralEntryShareBps() / BPS;
            platformFeesPaid += fee - part;
            Vm.Log[] memory logs = vm.getRecordedLogs();
            if (_readCredits(logs) != part) referralMismatch = true;
            // What it sent to HyperCore never comes out of USDC owed to withdrawers.
            if (_sentToCoreThisBlock() > sentBefore && usdc.balanceOf(address(vault)) < vault.totalOwed()) {
                owedUsdcRedeployed = true;
            }
            _afterQueueCall(before, stayers, logs, f);
            // Until HyperCore shows the deposit the NAV counts it in flight, for at most CORE_CREDIT_BLOCKS; a loss
            // over half of it within them would hide its landing (a bound the vault accepts, see _inFlight); then the
            // depositor's shares wait one more block before they can be withdrawn. Calls inside that window are
            // covered by test/audit/C1_InFlightDoubleCount.t.sol: here, a random wait made the NAV ghost drift with
            // the simulator's credit timing (open-risks R5).
            _nextBlocks(_creditBlocks() + 1);
        }
    }

    /// @dev The FeeRouter's and the leader's shares before a call that may resolve withdrawals (any call that pays the
    ///      queue: a deposit's payments on the side resolve too), for the check of the fee's split, and who made the
    ///      call (`actor`; the leader's own deposit or burn moves the leader's balance as well).
    struct FeeCtx {
        uint256 router;
        uint256 leader;
        address actor;
    }

    /// @dev Reads what a call did (deposits, withdrawals, resolutions, payouts) and checks the price for the holders
    ///      who stayed: it may not fall (but by what a resolution gave back: the request's gift to them undone), and
    ///      may rise only by what newcomers and leavers left behind, or what a cancelled claim was worth above the
    ///      shares it got back.
    function _afterQueueCall(uint256 before, uint256 holdersBefore, Vm.Log[] memory logs, FeeCtx memory f) internal {
        (uint256 gain, uint256 minted) = _readDeposits(logs, before);
        gain += _readSettlements(logs, before);
        (uint256 drop, uint256 rise) = _readResolutions(logs, f);
        gain += rise;
        _readPayouts(logs);
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == address(vault) && logs[i].topics[0] == IOpenVault.PositionsReduced.selector) {
                closeRounds++;
            }
        }
        uint256 supply = vault.totalSupply();
        _checkEntryExit(before, _min(holdersBefore, supply - minted), gain, drop);
    }

    function _readDeposits(Vm.Log[] memory logs, uint256 before) internal returns (uint256 gain, uint256 minted) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != address(vault) || logs[i].topics[0] != DEPOSITED) continue;
            address owner = address(uint160(uint256(logs[i].topics[1])));
            (uint256 assets, uint256 shares, uint256 price) = abi.decode(logs[i].data, (uint256, uint256, uint256));
            if (price < before) diluted = true;
            expectedNav += int256(assets);
            gain += assets - shares * before / 1e30 + 1;
            minted += shares;
            if (owner != leader) _checkLeaderShare();
        }
    }

    function withdraw(uint256 actorSeed, uint256 fractionBps) external watched {
        _withdraw(actors[actorSeed % actors.length], fractionBps);
    }

    /// @dev A withdrawal whose closes land on a thin book: the mark sits 5% under for that block, so its sell IOCs at
    ///      the band's edge (2%) find no bid and are dropped; the next processing cancels it and its shares come back.
    function withdrawUnfilled(uint256 actorSeed, uint256 fractionBps) external watched {
        thinBook = THIN_UNFILLED;
        _withdraw(actors[actorSeed % actors.length], fractionBps);
        thinBook = 0;
    }

    /// @dev The same with the mark 2.5% under, outside the leaver's band but inside the key's own limit (24): the
    ///      key's reduce-only sell of two fifths of the leaver's slice, sent in the same block, fills; the leaver's
    ///      closes are dropped. The position fell by less than the slice, so the withdrawal resolves partly filled
    ///      (the contract reads fills from the positions and cannot tell the two orders apart, knowledge W5).
    function withdrawPartlyFilled(uint256 actorSeed, uint256 fractionBps) external watched {
        thinBook = THIN_PARTIAL;
        _withdraw(actors[actorSeed % actors.length], fractionBps);
        thinBook = 0;
    }

    /// @dev The leader takes part of their stake out; outside an emergency only down to the minimum share.
    function leaderWithdraw(uint256 fractionBps) external watched {
        _withdraw(leader, fractionBps);
    }

    /// @dev A withdrawal burns the shares at the live price (and asks HyperCore for the USDC); the price for the others
    ///      does not fall.
    function _withdraw(address actor, uint256 fractionBps) internal {
        uint256 balance = vault.balanceOf(actor);
        if (balance == 0) return;
        uint256 shares = fractionBps % 3 == 0 ? balance : balance * bound(fractionBps, 1, 10_000) / 10_000;
        if (shares == 0) return;
        (uint256 before, uint256 stayers) = (_crystallizedPrice(), vault.totalSupply());
        priceBeforeCall = before;
        FeeCtx memory f = FeeCtx(vault.balanceOf(feeRouter), vault.balanceOf(leader), actor);
        (uint256 entry, uint256 vaultBefore) = (vault.entryPrice(actor), vault.balanceOf(address(vault)));
        // (Read before the prank: the precompile read would use it up.)
        uint32[] memory markets = _openMarkets();
        vm.recordLogs();
        vm.prank(actor);
        try vault.withdraw(shares, 0, WITHDRAW_SLIPPAGE_BPS, markets) returns (uint256 id) {
            ids.push(id);
            requestShares[id] = shares;
            requestPrice[id] = before;
            ownerOf[id] = actor;
            Vm.Log[] memory logs = vm.getRecordedLogs();
            if (actor == leader) _checkLeaderShare();
            else _checkPerformanceFee(id, shares, before, entry, vaultBefore, logs);
            _afterQueueCall(before, stayers, logs, f);
            // The USDC asked for it lands on HyperEVM, and its closes fill (their fee moves the NAV like a trade), or
            // find a thin book and are dropped.
            int256 nav0 = vault.netAssets();
            _landCloses(shares);
            expectedNav += vault.netAssets() - nav0;
        } catch {}
    }

    /// @dev Lets a withdrawal of `shares` land its closes (two blocks). With `thinBook` the mark is pushed under the
    ///      leaver's band for the landing block and put back, so the closes find no bid and are dropped; the partial
    ///      case first sends the key's reduce-only sell for two fifths of the leaver's slice, which fills at the pushed
    ///      mark (its cost is a trading cost, booked by the caller's NAV delta like any fill).
    function _landCloses(uint256 shares) internal {
        int64 szi = PrecompileLib.position(address(vault), HYPE_PERP).szi;
        if (thinBook == 0 || szi <= 0 || vault.emergency()) {
            _nextBlocks(2);
            return;
        }
        uint64 mark = PrecompileLib.markPx(HYPE_PERP);
        uint256 underBps = 500;
        if (thinBook == THIN_PARTIAL) {
            uint256 part = uint256(uint64(szi)) * shares / (vault.totalSupply() + shares) * 2 / 5;
            if (part > 0) _sendOrderNow(false, uint64(part * 1e6), true);
            underBps = 250;
            partialRounds++;
        } else {
            unfilledRounds++;
        }
        CoreSimulatorLib.setMarkPx(HYPE_PERP, uint64(uint256(mark) * (BPS - underBps) / BPS));
        _nextBlocks(1);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, mark);
        _nextBlocks(1);
    }

    /// @dev Anyone processes a withdrawal: payouts (in order) and the request for USDC. Checks the order of payment
    ///      and the price for the others.
    function process(uint256 idSeed) public watched {
        if (ids.length == 0) return;
        uint256 id = ids[idSeed % ids.length];
        if (_isPaid(id)) return;
        (uint256 before, uint256 stayers) = (_crystallizedPrice(), vault.totalSupply());
        priceBeforeCall = before;
        uint256 evmBefore = _cash();
        uint256 cumPaidBefore = vault.cumPaid();
        uint256 unpaidBefore = _unpaidThrough(id);
        (uint256 routerBefore, uint256 leaderBefore) = (vault.balanceOf(feeRouter), vault.balanceOf(leader));
        vm.recordLogs();
        try vault.processWithdrawal(id) {
            _afterQueueCall(before, stayers, vm.getRecordedLogs(), FeeCtx(routerBefore, leaderBefore, address(0)));
            // Paid as soon as HyperEVM held enough for it and every one before it, once it and every one before it
            // are resolved (payment is in request order; an unresolved one ahead waits for its closes to land) and
            // it is within the call's payment limit (3 when the call also sent a closing round).
            if (
                _resolvedThrough(id) && !_isPaid(id) && evmBefore >= _cumAssets(id) - cumPaidBefore && unpaidBefore <= 3
            ) payableButUnpaid = true;
            int256 nav0 = vault.netAssets();
            _nextBlocks(2);
            expectedNav += vault.netAssets() - nav0;
        } catch {}
    }

    /// @dev Resolutions in `logs` (`WithdrawalResolved`): each keeps the filled part of what it was owed, gives back
    ///      the rest of its shares (burned and the fee's), and moves the filled part of the fee's shares to the leader
    ///      and the platform (the referrer's part to them). The amount dropped leaves O (the NAV rises by it). Returns
    ///      what the stayers' price may fall by in value (the burned shares returned were priced at the mark, the
    ///      amount dropped at the exit side less the charge) and what it may rise by (a claim priced before a fall
    ///      of the mark, given back as shares at the mark now: the fall is the leaver's again).
    function _readResolutions(Vm.Log[] memory logs, FeeCtx memory f) internal returns (uint256 drop, uint256 rise) {
        uint256 feeKept;
        uint256 feeHeld;
        uint256 refKept;
        int256 leaderBack;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != address(vault) || logs[i].topics[0] != IOpenVault.WithdrawalResolved.selector) {
                continue;
            }
            uint256 id = uint256(logs[i].topics[1]);
            (uint256 kept, uint256 ref, int256 slack, int256 toLeader) = _readResolution(logs[i]);
            feeKept += kept;
            feeHeld += pendingFee[id];
            refKept += ref;
            if (slack > 0) drop += uint256(slack);
            else rise += uint256(-slack);
            leaderBack += toLeader;
        }
        referralSharesPaid += refKept;
        // The fee's shares move to the leader and the platform only here, by the filled part's split. The vault keeps
        // the exact fraction of the fee shares it held, the handler the basis points the event reports: a bp of the
        // shares held is the slack. The router's balance is recorded once checked, so `watched` catches any other gain.
        uint256 platformAll = feeKept * vault.platformFeeShareBps() / BPS;
        int256 tol = int256(feeHeld / BPS + 2);
        int256 routerDelta = int256(vault.balanceOf(feeRouter)) - int256(f.router);
        if (routerDelta > int256(platformAll - refKept) + tol || routerDelta + tol < int256(platformAll - refKept)) {
            feeOutsideProfit = true;
        }
        if (f.actor != leader) {
            int256 leaderDelta = int256(vault.balanceOf(leader)) - int256(f.leader);
            int256 expected = int256(feeKept - platformAll) + leaderBack;
            if (leaderDelta > expected + tol || leaderDelta + tol < expected) feeOutsideProfit = true;
        }
        routerSharesSeen = vault.balanceOf(feeRouter);
    }

    /// @dev One resolution: its checks; returns the fee shares it kept, the referrer's part of them, and the value
    ///      the stayers' price may fall by (negative: rise).
    function _readResolution(Vm.Log memory log)
        internal
        returns (uint256 feeKept, uint256 refKept, int256 slack, int256 toLeader)
    {
        uint256 id = uint256(log.topics[1]);
        (uint256 filledBps, uint256 assets, uint256 sharesReturned, uint8 reason) =
            abi.decode(log.data, (uint256, uint256, uint256, uint8));
        resolutions++;
        if (filledBps < BPS) cancellations++;
        if (filledBps != 0 && filledBps < BPS) partials++;
        Withdrawal memory w = vault.withdrawal(id);
        if (!w.resolved || w.assets != assets) resolutionMismatch = true;
        // (The fraction is reported in basis points, rounded down: a basis point of slack on each check.)
        if (_diff(assets, settledAssets[id] * filledBps / BPS) > settledAssets[id] / BPS + 2) {
            resolutionMismatch = true;
        }
        uint256 back =
            (requestShares[id] - pendingFee[id] - w.shares) + (pendingFee[id] - pendingFee[id] * filledBps / BPS);
        if (_diff(sharesReturned, back) > requestShares[id] / BPS + 3) resolutionMismatch = true;
        if ((reason == 0) != (filledBps == BPS)) resolutionMismatch = true;
        uint256 dropped = settledAssets[id] - assets;
        expectedNav += int256(dropped);
        settledAssets[id] = assets;
        // The burned shares given back are worth the price now; the amount dropped was at the exit side less the
        // charge: the difference is what the request had added for the stayers and now gives back.
        uint256 worth = (requestShares[id] - pendingFee[id] - w.shares) * priceBeforeCall / 1e30;
        slack = int256(worth) - int256(dropped);
        feeKept = pendingFee[id] * filledBps / BPS;
        uint256 platform = feeKept * vault.platformFeeShareBps() / BPS;
        refKept = _referrerFor(ownerOf[id]) == address(0) ? 0 : platform * vault.referralPerfShareBps() / BPS;
        if (ownerOf[id] == leader) toLeader = int256(sharesReturned);
        if (feeKept > 0) feesTaken++;
    }

    /// @dev Records withdrawals: each owed no more than its shares at the live price (after any fee due). Returns
    ///      what the withdrawers left in the vault (close fees): the only allowed gain for the others.
    function _readSettlements(Vm.Log[] memory logs, uint256 livePrice) internal returns (uint256 fees) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != address(vault) || logs[i].topics[0] != WITHDRAWN) continue;
            uint256 id = uint256(logs[i].topics[1]);
            (uint256 shares, uint256 assets, uint256 closeNotional, uint256 fee, uint256 price) =
                abi.decode(logs[i].data, (uint256, uint256, uint256, uint256, uint256));
            if (assets > shares * price / 1e30 + 1 || price > livePrice + 1) overpaid = true;
            settledAssets[id] = assets;
            closeFee[id] = fee;
            totalCloseFees += fee;
            // The close fee stays with the others, plus a unit of rounding.
            fees += fee + 1;
            expectedNav -= int256(assets);
            if (closeNotional > 0) closingWithdrawals++;
        }
    }

    function _readPayouts(Vm.Log[] memory logs) internal {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != address(vault) || logs[i].topics[0] != PAID) continue;
            uint256 id = uint256(logs[i].topics[1]);
            uint256 assets = abi.decode(logs[i].data, (uint256));
            // After a stop the first unpaid withdrawal may be paid in parts (audit M-10); never more than settled.
            receivedAssets[id] += assets;
            if (receivedAssets[id] > settledAssets[id] || (_isPaid(id) && receivedAssets[id] != settledAssets[id])) {
                payoutMismatch = true;
            }
            paidTotal += assets;
            // Every earlier withdrawal was paid or cancelled before this one.
            for (uint256 j = 0; j < id; j++) {
                if (!_isPaid(j)) paidOutOfOrder = true;
            }
        }
    }

    /// @dev Unpaid withdrawals up to and including `id` (what a call for `id` has to pay through).
    function _unpaidThrough(uint256 id) internal view returns (uint256 n) {
        for (uint256 i = vault.payHead(); i <= id; i++) {
            if (!vault.withdrawal(i).paid) n++;
        }
    }

    /// @dev Whether withdrawal `id` and every one before it are resolved.
    function _resolvedThrough(uint256 id) internal view returns (bool) {
        for (uint256 i = 0; i <= id; i++) {
            if (!vault.withdrawal(i).resolved) return false;
        }
        return true;
    }

    function _isPaid(uint256 id) internal view returns (bool paid) {
        paid = vault.withdrawal(id).paid;
    }

    function _sentToCoreThisBlock() internal view returns (uint256) {
        return vault.pendingToCoreBlock() == block.number ? vault.pendingToCore() : 0;
    }

    function _isSettled(uint256 id) internal view returns (bool settled) {
        settled = vault.withdrawal(id).owner != address(0);
    }

    function _cumAssets(uint256 id) internal view returns (uint256 cum) {
        cum = vault.withdrawal(id).cumAssets;
    }

    /// @dev Deposits go to Core by themselves; the leader moves USDC back to HyperEVM (odd seeds) or all idle USDC
    ///      back to Core (even seeds). In an emergency anyone may bring USDC back, and nobody may send it to Core.
    function moveFunds(uint256 fractionBps) external watched {
        if (vault.emergency()) {
            uint64 amount = uint64(PrecompileLib.withdrawable(address(vault)) * bound(fractionBps, 1, 10_000) / 10_000);
            vm.prank(stranger);
            if (amount > 0) vault.withdrawFromCore(amount);
            // The simulator does not refuse a second transfer of the same free margin in one block (HyperCore
            // would): let this one land first.
            _nextBlocks(1);
            return;
        }
        vm.startPrank(leader);
        if (fractionBps % 2 == 0) {
            uint256 evmBefore = usdc.balanceOf(address(vault));
            if (vault.idleAssets() > 0) vault.deployToCore();
            if (usdc.balanceOf(address(vault)) < _min(evmBefore, vault.totalOwed())) owedUsdcRedeployed = true;
        } else {
            uint64 amount = uint64(PrecompileLib.withdrawable(address(vault)) * bound(fractionBps, 1, 10_000) / 10_000);
            if (amount > 0) vault.withdrawFromCore(amount);
        }
        vm.stopPrank();
        // USDC sent to HyperCore counts in flight until HyperCore shows it (as for deposits).
        _nextBlocks(_creditBlocks());
    }

    /// @dev The API key opens or adds to a HYPE long, keeping leverage well away from liquidation.
    function openLong(uint256 size) external watched {
        // After the stop the key is the dead address: nobody trades.
        if (vault.emergency()) return;
        int64 accountValue = PrecompileLib.accountMarginSummary(0, address(vault)).accountValue;
        if (accountValue <= 50e6) return;
        uint256 notionalNow = PrecompileLib.accountMarginSummary(0, address(vault)).ntlPos;
        // Up to 4.5x at 5x leverage: most margin in use, so large withdrawals must close part of the position.
        uint256 room = uint256(int256(accountValue)) * 9 / 2;
        if (notionalNow + 20e6 >= room) return;
        // size in 1e8 × HYPE; 25 USD each.
        uint256 hype =
            size % 2 == 0 ? (room - notionalNow) * 1e8 / 25e6 : bound(size, 1e8, (room - notionalNow) * 1e8 / 25e6);
        _waitOutDeposits();
        int256 navBefore = vault.netAssets();
        _sendOrder(true, uint64(hype / 1e6 * 1e6), false);
        _recordTradingCost(navBefore);
    }

    /// @dev The API key closes part of the HYPE long.
    function closeLong(uint256 fractionBps) external watched {
        if (vault.emergency()) return;
        int64 szi = PrecompileLib.position(address(vault), HYPE_PERP).szi;
        if (szi <= 0) return;
        uint256 part = uint256(uint64(szi)) * bound(fractionBps, 1, 10_000) / 10_000;
        if (part == 0) return;
        _waitOutDeposits();
        int256 navBefore = vault.netAssets();
        _sendOrder(false, uint64(part * 1e6), true);
        _recordTradingCost(navBefore);
    }

    /// @dev Trades only once the latest deposit is past CORE_CREDIT_BLOCKS: a trade's fees or PnL over half of a deposit
    ///      still on its way can make its landing look undone or early (open-risks R5), which the trading cost below
    ///      would then book as if the trade had made or lost it.
    function _waitOutDeposits() internal {
        uint256 end = inFlightBlock + _creditBlocks();
        if (block.number <= end) _nextBlocks(end + 1 - block.number);
    }

    function _recordTradingCost(int256 navBefore) internal {
        int256 delta = vault.netAssets() - navBefore;
        expectedNav += delta;
        tradingCosts += delta;
    }

    /// @dev Trading PnL on the open position lands in the perp balance: a price move of up to ±10%, so the PnL is
    ///      at most a tenth of the open notional (and within what the simulator's uint margin math can show).
    function pnl(uint256 seed) external watched {
        // Queued credits land first: forcing the balance below would otherwise overwrite one the simulator still has
        // to apply.
        _nextBlocks(1);
        PrecompileLib.AccountMarginSummary memory summary = PrecompileLib.accountMarginSummary(0, address(vault));
        uint64 balance = hyperCore.readPerpBalance(address(vault), 0);
        if (summary.ntlPos == 0) return;
        bool up = seed % 2 == 0;
        uint256 maxMove = summary.ntlPos / 10;
        if (!up) maxMove = _min(maxMove, balance > summary.marginUsed ? (balance - summary.marginUsed) / 2 : 0);
        // The vault stays solvent: free margin may already be owed to withdrawals fixed earlier, so a loss is also
        // kept under half of what belongs to the holders. Past that nothing could pay them, in any design.
        int256 nav = vault.netAssets();
        if (!up) maxMove = _min(maxMove, nav > 0 ? uint256(nav) / 2 : 0);
        uint256 delta = bound(seed, 0, maxMove);
        CoreSimulatorLib.forcePerpBalance(address(vault), up ? balance + uint64(delta) : balance - uint64(delta));
        expectedNav += up ? int256(delta) : -int256(delta);
    }

    function _min(uint256 a, uint256 b) internal pure returns (uint256) {
        return a < b ? a : b;
    }

    function checkpoint() external watched {
        _crystallizedPrice();
    }

    function advance(uint256 blocks) external watched {
        _nextBlocks(bound(blocks, 1, 3));
    }

    /// @dev Time passes: drawdown windows roll and unpaid withdrawals can become overdue.
    function warp(uint256 hoursSeed) external watched {
        vm.warp(block.timestamp + bound(hoursSeed, 1, 30) * 1 hours);
    }

    /// @dev The leader rotates the API key, sometimes to an address used before.
    function rotateKey(uint256 seed) external watched {
        address next = seed % 7 == 0 ? vault.agent() : address(uint160(0xA6E0 + seed % 6));
        bool allowed = !vault.emergency() && !keyUsed[next];
        vm.prank(leader);
        try vault.setAgent(next) {
            if (!allowed) keyRuleBroken = true;
            if (vault.emergency()) agentChangedAfterEmergency = true;
            if (vault.agent() != next) keyRuleBroken = true;
            keyUsed[next] = true;
            rotations++;
        } catch {
            if (allowed) keyRuleBroken = true;
        }
    }

    /// @dev Anyone, the leader included, tries to move shares to another address. It must always revert.
    function transferShares(uint256 fromSeed, uint256 toSeed, uint256 fractionBps) external watched {
        address from = fromSeed % 4 == 0 ? leader : actors[fromSeed % actors.length];
        address to = actors[toSeed % actors.length];
        uint256 shares = vault.balanceOf(from) * bound(fractionBps, 1, 10_000) / 10_000;
        if (shares == 0 || from == to) return;
        vm.prank(from);
        try vault.transfer(to, shares) {
            sharesMoved = true;
        } catch {}
    }

    /// @dev The leader closes the vault. Rare (the fuzzer favours small seeds, so the seed is hashed), so most runs
    ///      keep trading for a while first.
    function leaderStop(uint256 seed) external watched {
        if (vault.emergency() || uint256(keccak256(abi.encode(seed, block.number))) % 32 != 0) return;
        vm.prank(leader);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        emergencies++;
        _checkStopped();
    }

    /// @dev Someone other than the leader tries the emergency stop. A withdrawal that is overdue (waited a day, and
    ///      neither HyperEVM nor free USDC on HyperCore can pay it) must stop it at once. A drawdown is seen first
    ///      and stops it only if it is still there PRICE_CONFIRM_DELAY later. Nothing else may.
    function outsiderStop(uint256 actorSeed, uint256 idSeed) external watched {
        if (vault.emergency()) return;
        uint256 id = ids.length > 0 ? ids[idSeed % ids.length] : idSeed;
        bool overdue = _overdue(id);
        bool below = _belowDrawdown();
        uint64 seenAt = vault.drawdownSeenAt();
        // Sightings must follow each other within a quarter of the delay, or the confirmation starts again.
        uint256 delay = vault.PRICE_CONFIRM_DELAY();
        bool confirmed = below && seenAt != 0 && block.timestamp <= vault.drawdownLastSeenAt() + delay / 4
            && block.timestamp >= seenAt + delay;
        vm.prank(actorSeed % 2 == 0 ? stranger : actors[actorSeed % actors.length]);
        try vault.triggerEmergency(id, new uint32[](0), new uint32[](0), new uint64[](0)) {
            if (vault.emergency()) {
                if (!overdue && !confirmed) unjustifiedEmergency = true;
                emergencies++;
                _checkStopped();
            } else if (overdue || confirmed) {
                justifiedEmergencyRefused = true;
            }
        } catch {
            if (overdue || confirmed) justifiedEmergencyRefused = true;
        }
    }

    function _overdue(uint256 id) internal view returns (bool) {
        if (id >= vault.nextWithdrawalId()) return false;
        Withdrawal memory w = vault.withdrawal(id);
        if (w.owner == address(0) || w.paid || block.timestamp < w.requestedAt + vault.WITHDRAWAL_GRACE()) {
            return false;
        }
        // A request not resolved yet, or one that never tried to close what is open, cannot stop the vault.
        if (!w.resolved || !w.tried) return false;
        uint256 cum = w.cumAssets;
        PrecompileLib.SpotBalance memory spot = PrecompileLib.spotBalance(address(vault), 0);
        uint256 free =
            (spot.total > spot.hold ? spot.total - spot.hold : 0) / 100 + PrecompileLib.withdrawable(address(vault));
        return cum - vault.cumPaid() > _cash() + free;
    }

    /// @dev The vault's USDC on HyperEVM without payouts held for their owners.
    function _cash() internal view returns (uint256) {
        uint256 balance = usdc.balanceOf(address(vault));
        uint256 held = vault.totalUnclaimed();
        return balance > held ? balance - held : 0;
    }

    function _belowDrawdown() internal view returns (bool) {
        uint256 live = vault.sharePrice();
        uint256 dd = vault.maxDrawdownBps();
        if (dd >= BPS) return false;
        return live * BPS < vault.checkpointPrice() * (BPS - dd)
            || live * BPS < vault.peakPrice() * (BPS - _min(2 * dd, 9000));
    }

    function _checkStopped() internal {
        if (!vault.emergency() || vault.revocations() == 0) agentChangedAfterEmergency = true;
    }

    /// @dev Anyone takes an emergency closing step. Outside a stop it must revert. In one, the contract sizes the
    ///      order (what is left of the long, reduce-only) and prices it within the band; a second step within a
    ///      minute is refused.
    function emergencyClose(uint256 waitSeed) external watched {
        vm.warp(block.timestamp + bound(waitSeed, 0, 3 hours));
        uint32[] memory markets = _openMarkets();
        int64 before = PrecompileLib.position(address(vault), HYPE_PERP).szi;
        uint256 last = vault.lastEmergencyCloseAt();
        uint256 lastMarket = markets.length > 0 ? vault.emergencyClosedAt(HYPE_PERP) : 0;
        bool marketDue =
            markets.length > 0 && (lastMarket == 0 || block.timestamp >= lastMarket + vault.EMERGENCY_STEP_DELAY());
        bool due =
            vault.emergency() && (marketDue || last == 0 || block.timestamp >= last + vault.EMERGENCY_STEP_DELAY());
        _waitOutDeposits();
        int256 navBefore = vault.netAssets();
        vm.prank(stranger);
        try vault.emergencyClose(markets) {
            if (!due) emergencyOrderRuleBroken = true;
            emergencyCloses++;
            _nextBlocks(2);
            int64 left = PrecompileLib.position(address(vault), HYPE_PERP).szi;
            if (left < 0 || left > before) emergencyOrderRuleBroken = true;
            _recordTradingCost(navBefore);
        } catch {
            if (due) emergencyOrderRuleBroken = true;
        }
    }

    /// @dev Someone who is not the leader (a depositor, the API key, the FeeRouter, the platform owner, a stranger)
    ///      calls a setting or trading function on the vault, or the platform owner changes the factory. No vault
    ///      setting may change.
    function outsiderPokes(uint256 who, uint256 which, uint256 arg) external watched {
        bytes32 before = _settingsHash();
        address caller = _outsider(who);
        outsiderAttempts++;
        bool ok = _poke(caller, which % 14, arg);
        if (ok) outsiderChangedSomething = true;
        if (_settingsHash() != before) outsiderChangedSomething = true;
    }

    function _outsider(uint256 who) internal view returns (address) {
        uint256 pick = who % (actors.length + 4);
        if (pick < actors.length) return actors[pick];
        if (pick == actors.length) return feeRouter;
        if (pick == actors.length + 1) return vault.agent();
        if (pick == actors.length + 2) return platformOwner;
        return stranger;
    }

    /// @return ok True if a call that must be refused went through.
    function _poke(address caller, uint256 which, uint256 arg) internal returns (bool ok) {
        if (which >= 12) {
            // The platform owner changes platform settings: allowed, but only for vaults created afterwards.
            _platformOwnerChanges(which, arg);
            return false;
        }
        if (which == 11 && vault.emergency()) return false;
        uint64 usd = uint64(bound(arg, 1, 1e6));
        // HyperCore refuses to move more than the withdrawable margin (the simulator does not check it, nor count
        // transfers still queued), so wait for earlier transfers and stay within it.
        if (which == 8 && vault.emergency()) {
            usd = uint64(_min(usd, PrecompileLib.withdrawable(address(vault))));
        }
        if (usd == 0) return false;
        vm.prank(caller);
        if (which == 0) {
            try vault.setAgent(address(uint160(arg | 1))) {
                ok = true;
            } catch {}
        } else if (which == 1) {
            try vault.moveUsdc(usd, arg % 2 == 0) {
                ok = true;
            } catch {}
        } else if (which == 2) {
            try vault.addPerpDex(uint32(arg)) {
                ok = true;
            } catch {}
        } else if (which == 3) {
            try vault.trackSpot(uint64(arg), uint64(arg >> 64)) {
                ok = true;
            } catch {}
        } else if (which == 4) {
            try vault.trackCoreVault(address(uint160(arg))) {
                ok = true;
            } catch {}
        } else if (which == 5) {
            try vault.placeOrder(HYPE_PERP, arg % 2 == 0, 25e8, 1e8, false, 3, 0) {
                ok = true;
            } catch {}
        } else if (which == 6) {
            try vault.cancelOrder(HYPE_PERP, uint128(arg)) {
                ok = true;
            } catch {}
        } else if (which == 7) {
            try vault.deployToCore() {
                ok = true;
            } catch {}
        } else if (which == 8) {
            // Allowed for anyone only during an emergency (and it moves no value, only brings USDC to HyperEVM).
            try vault.withdrawFromCore(usd) {
                ok = !vault.emergency();
                _nextBlocks(1);
            } catch {}
        } else if (which == 9) {
            PlatformParams memory platform;
            VaultParams memory params;
            try vault.initialize(params, platform, caller, 0) {
                ok = true;
            } catch {}
        } else if (which == 10) {
            try vault.activate() {
                ok = true;
            } catch {}
        } else {
            // Outside an emergency nobody may close positions through the vault.
            try vault.emergencyClose(_openMarkets()) {
                ok = true;
            } catch {}
        }
    }

    function _platformOwnerChanges(uint256 which, uint256 arg) internal {
        vm.startPrank(platformOwner);
        if (which == 12) {
            try factory.setPlatformEntryFee(uint32(bound(arg, 0, 10_000))) {} catch {}
            try factory.setPlatformFeeShare(uint16(bound(arg, 0, 5000))) {} catch {}
        } else {
            try factory.setFeeRouter(payable(address(uint160(arg | 1)))) {} catch {}
            try factory.setBuilder(address(uint160(arg >> 8)), uint64(arg % 100)) {} catch {}
        }
        vm.stopPrank();
    }

    function _lists() internal view returns (bytes memory) {
        (uint32[] memory m, uint32[] memory d, TrackedSpot[] memory s, address[] memory v) = vault.lists();
        return abi.encode(m, d, s, v);
    }

    function _settingsHash() internal view returns (bytes32) {
        bytes memory a = abi.encode(
            vault.leader(),
            vault.mode(),
            vault.performanceFeeBps(),
            vault.entryFeeBps(),
            vault.closeFeeBps(),
            vault.minLeaderShareBps(),
            vault.maxDrawdownBps(),
            vault.priceBandBps()
        );
        bytes memory b = abi.encode(
            vault.maxOrderNotionalBps(),
            vault.feeRouter(),
            vault.platformFeeShareBps(),
            vault.builder(),
            vault.builderMaxFeeRate(),
            vault.platformEntryFeePpm(),
            vault.activated(),
            vault.emergency(),
            vault.agent(),
            vault.factory()
        );
        bytes memory c = abi.encode(_lists(), vault.name(), vault.symbol());
        return keccak256(abi.encode(a, b, c));
    }

    /// @dev Drives every withdrawal to payment as anyone could: process, close what is needed, wait, repeat.
    function settleAll() external {
        settling = true;
        _settleAll();
        settling = false;
    }

    function _settleAll() internal {
        // Closes go out in request order, one withdrawal's round per processing once the one ahead resolved: a round
        // per queued withdrawal, plus the credit window each.
        for (uint256 round = 0; round < 8 + ids.length && vault.totalOwed() != 0; round++) {
            _payRound();
        }
        // Model A has no retry rounds: a resolved withdrawal the vault cannot pay (the leader traded the free USDC
        // its closes freed before a call pulled it to HyperEVM) waits for the overdue stop, the backstop the model
        // names (I4): with the grace over, one more round, then anyone stops the vault for the oldest unpaid one.
        if (vault.totalOwed() != 0 && !vault.emergency()) {
            vm.warp(block.timestamp + vault.WITHDRAWAL_GRACE() + 1);
            _payRound();
            for (uint256 i = 0; i < ids.length && vault.totalOwed() != 0 && !vault.emergency(); i++) {
                if (_isPaid(ids[i])) continue;
                if (!_overdue(ids[i])) {
                    stuckNotOverdue = true;
                    break;
                }
                vm.prank(stranger);
                try vault.triggerEmergency(ids[i], new uint32[](0), new uint32[](0), new uint64[](0)) {
                    backstopStops++;
                    emergencies++;
                } catch {
                    justifiedEmergencyRefused = true;
                }
            }
        }
        if (!vault.emergency()) return;
        // After a stop: close what is left, bring the USDC over and pay every holder, round after round, until a call
        // finds every holder paid and nothing left for a new round.
        for (uint256 round = 0; round < 60 && !distributionDone; round++) {
            vm.warp(block.timestamp + vault.EMERGENCY_STEP_DELAY());
            // The closes' fills (fees, prices) move the NAV like any trade.
            int256 navBefore = vault.netAssets();
            try vault.emergencyClose(_openMarkets()) {} catch {}
            _nextBlocks(_creditBlocks() + 1);
            expectedNav += vault.netAssets() - navBefore;
            vm.recordLogs();
            try vault.distribute(10) returns (uint256 paid) {
                // A round sets USDC aside for the holders: it leaves the NAV.
                Vm.Log[] memory logs = vm.getRecordedLogs();
                for (uint256 j = 0; j < logs.length; j++) {
                    if (logs[j].emitter == address(vault) && logs[j].topics[0] == IOpenVault.DistributionRound.selector)
                    {
                        (, uint256 setAside) = abi.decode(logs[j].data, (uint256, uint256));
                        expectedNav -= int256(setAside);
                    }
                    // The platform's part of a performance fee paid in USDC here (after the referrer's part).
                    if (
                        logs[j].emitter == address(vault)
                            && logs[j].topics[0] == IOpenVault.DistributionFeePaid.selector
                    ) {
                        (, uint256 platformUsdc) = abi.decode(logs[j].data, (uint256, uint256));
                        platformFeesPaid += platformUsdc;
                    }
                }
                _readCredits(logs);
                distributionDone =
                    paid == 0 && vault.paidPerShare() != 0 && vault.distributeCursor() >= vault.holderCount();
            } catch {}
        }
    }

    /// @dev One round of the liveness drive: anyone processes every unpaid withdrawal, then the credit window passes.
    function _payRound() internal {
        // The closes' fills move the NAV; payouts do not; a cancellation gives O back (read from the events).
        int256 navBefore = vault.netAssets();
        for (uint256 i = 0; i < ids.length; i++) {
            if (_isPaid(ids[i])) continue;
            (uint256 routerBefore, uint256 leaderBefore) = (vault.balanceOf(feeRouter), vault.balanceOf(leader));
            vm.recordLogs();
            try vault.processWithdrawal(ids[i]) {
                Vm.Log[] memory logs = vm.getRecordedLogs();
                int256 nav0 = expectedNav;
                _readResolutions(logs, FeeCtx(routerBefore, leaderBefore, address(0)));
                _readPayouts(logs);
                // The resolution's drop is in the events, not in the NAV delta below.
                navBefore += expectedNav - nav0;
            } catch {}
        }
        // A resolution waits `coreCreditBlocks` after the closes went out: give it that long.
        _nextBlocks(_creditBlocks() + 1);
        expectedNav += vault.netAssets() - navBefore;
    }

    /// @dev Set if a withdrawal stayed owed at the end of the drive while not overdue-stoppable (neither payable nor a
    ///      cause for the stop): a liveness gap the model does not name.
    bool public stuckNotOverdue;
    uint256 public backstopStops;

    bool public distributionDone;

    /// @dev The share price after a sync. A sync mints nothing: the supply stays.
    function _crystallizedPrice() internal returns (uint256 price) {
        uint256 supplyBefore = vault.totalSupply();
        vault.checkpoint();
        price = vault.sharePrice();
        if (vault.totalSupply() != supplyBefore) feeOutsideProfit = true;
    }

    /// @dev A depositor's withdrawal of `shares` at `price` set aside exactly performanceFeeBps of their gain above
    ///      `entry` (in shares, rounded down) with the vault, for the leader and the platform once it resolves
    ///      (`_readResolutions` checks the split then), and nothing when there was no gain. The call's payments in
    ///      order may resolve earlier withdrawals (`logs`), whose fee shares leave the vault in the same call.
    function _checkPerformanceFee(
        uint256 id,
        uint256 shares,
        uint256 price,
        uint256 entry,
        uint256 vaultBefore,
        Vm.Log[] memory logs
    ) internal {
        uint256 due = price > entry ? shares * ((price - entry) * vault.performanceFeeBps()) / (price * BPS) : 0;
        pendingFee[id] = due;
        if (vault.withdrawal(id).resolved) {
            // Nothing to close: resolved in the call, the fee's shares moved at once (checked by `_readResolutions`
            // from the call's events, as any resolution).
            return;
        }
        uint256 released;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != address(vault) || logs[i].topics[0] != IOpenVault.WithdrawalResolved.selector) {
                continue;
            }
            uint256 other = uint256(logs[i].topics[1]);
            if (other != id) released += pendingFee[other];
        }
        uint256 held = vault.balanceOf(address(vault)) + released - vaultBefore;
        if (_diff(held, due) > 1 || vault.withdrawal(id).feeShares != held) feeOutsideProfit = true;
    }

    function _diff(uint256 a, uint256 b) internal pure returns (uint256) {
        return a > b ? a - b : b - a;
    }

    /// @dev The leader holds at least the minimum share of all shares.
    function _checkLeaderShare() internal {
        if (vault.emergency()) return;
        if (vault.balanceOf(leader) * BPS < vault.totalSupply() * vault.minLeaderShareBps() * (1e6 - 1) / 1e6) {
            leaderShareBroken = true;
        }
    }

    function leaderCounted() public view returns (uint256) {
        return vault.balanceOf(leader);
    }

    function _sharesCounted() public view returns (uint256) {
        return vault.totalSupply();
    }

    /// @dev After a settlement the price for the holders who stayed does not fall beyond rounding, and rises by no
    ///      more than `maxGain` (USDC the newcomers or leavers left in the vault).
    function _checkEntryExit(uint256 before, uint256 supplyBefore, uint256 maxGain, uint256 drop) internal {
        uint256 afterPrice = vault.sharePrice();
        // (A resolution's give-back rounds its shares and its amount to basis points: a basis point of slack on it.)
        uint256 slack = vault.totalSupply() == 0 ? 0 : (drop + drop / BPS + 1) * 1e30 / vault.totalSupply();
        if (afterPrice + afterPrice / 1e12 + 1 + slack < before) diluted = true;
        if (afterPrice > before && (afterPrice - before) * supplyBefore / 1e30 > maxGain + 2) {
            priceMovedByEntryOrExit = true;
        }
    }

    /// @dev A request alone (deposit or withdrawal) moves nothing.
    function _checkUnchanged(uint256 before) internal {
        uint256 afterPrice = vault.sharePrice();
        if (afterPrice + afterPrice / 1e12 + 1 < before || afterPrice > before + before / 1e12 + 1) {
            priceMovedByEntryOrExit = true;
        }
    }

    function _openMarkets() internal view returns (uint32[] memory markets) {
        if (PrecompileLib.position(address(vault), HYPE_PERP).szi == 0) return new uint32[](0);
        markets = new uint32[](1);
        markets[0] = HYPE_PERP;
    }

    function _sendOrder(bool isBuy, uint64 sz, bool reduceOnly) internal {
        if (sz == 0) return;
        _sendOrderNow(isBuy, sz, reduceOnly);
        _nextBlocks(2);
    }

    /// @dev The key's HYPE order (IOC at 26 for a buy, 24 for a sell), sent in this block and landing in the next.
    function _sendOrderNow(bool isBuy, uint64 sz, bool reduceOnly) internal {
        bytes memory args =
            abi.encode(HYPE_PERP, isBuy, isBuy ? uint64(26e8) : uint64(24e8), sz, reduceOnly, uint8(3), uint128(0));
        vm.prank(address(vault));
        (bool ok,) = CORE_WRITER.call(
            abi.encodeWithSignature(
                "sendRawAction(bytes)", abi.encodePacked(uint8(1), HLConstants.LIMIT_ORDER_ACTION, args)
            )
        );
        require(ok);
    }

    /// @dev `count` blocks pass. The liveness drive (`settling`) jumps them in one step: the credits land, the clock
    ///      moves by `count` and HyperCore runs every action due by then at once (the end state is the same; the
    ///      campaign's own actions step block by block, so what lands when stays as HyperCore would have it).
    function _nextBlocks(uint256 count) internal {
        if (settling && count > 1) {
            MockCoreDepositWallet(HLConstants.CORE_DEPOSIT_WALLET).flush();
            vm.roll(block.number + count - 1);
            vm.warp(block.timestamp + count - 1);
            count = 1;
        }
        for (uint256 i = 0; i < count; i++) {
            MockCoreDepositWallet(HLConstants.CORE_DEPOSIT_WALLET).flush();
            CoreSimulatorLib.nextBlock();
        }
    }

    bool internal settling;

    /// @dev The platform's HyperCore credit window, as the vault reads it.
    function _creditBlocks() internal view returns (uint256) {
        return factory.tunables().coreCreditBlocks;
    }
}

/// @notice The campaign's vault, handler and actors (shared with `VaultInvariantRegressions.t.sol`).
abstract contract VaultInvariantBase is VaultTestBase {
    /// @dev Platform fee on deposits (to the FeeRouter) and the leader's minimum share used by this campaign.
    uint32 internal constant PLATFORM_ENTRY_FEE_PPM = 2000;
    uint16 internal constant MIN_LEADER_SHARE_BPS = 500;

    VaultHandler internal handler;
    OpenVault internal vault;
    address[] internal actors;
    address[] internal refs;
    bytes32[] internal codes;

    function setUp() public override {
        super.setUp();
        vm.prank(owner);
        factory.setPlatformEntryFee(PLATFORM_ENTRY_FEE_PPM);
        VaultParams memory params = _params(TradingMode.Agent);
        params.minLeaderShareBps = MIN_LEADER_SHARE_BPS;
        // Two referral codes; the vault is created with the first, so it has a leader referrer.
        refs.push(makeAddr("refA"));
        refs.push(makeAddr("refB"));
        codes.push(bytes32("ref-a"));
        codes.push(bytes32("ref-b"));
        vm.prank(refs[0]);
        referralRouter.register("ref-a");
        vm.prank(refs[1]);
        referralRouter.register("ref-b");
        // Short terms, so the campaign's warps run bindings and discount windows out: 3 days and 1 day.
        vm.prank(owner);
        referralRouter.setReferralTerms(3 days, 1 days);
        vault = _createVault(params, codes[0]);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 5);

        actors.push(alice);
        actors.push(bob);
        actors.push(makeAddr("carol"));
        _fund(actors[2], 100_000e6);
        _approveVault(vault, actors[2]);
        handler = new VaultHandler(vault, hyperCore, usdc, leader, actors, factory, owner, refs, codes);

        bytes4[] memory selectors = new bytes4[](23);
        selectors[0] = VaultHandler.deposit.selector;
        selectors[1] = VaultHandler.withdraw.selector;
        selectors[2] = VaultHandler.process.selector;
        selectors[3] = VaultHandler.moveFunds.selector;
        selectors[4] = VaultHandler.openLong.selector;
        selectors[5] = VaultHandler.closeLong.selector;
        selectors[6] = VaultHandler.pnl.selector;
        selectors[7] = VaultHandler.checkpoint.selector;
        selectors[8] = VaultHandler.advance.selector;
        selectors[9] = VaultHandler.leaderDeposit.selector;
        selectors[10] = VaultHandler.leaderWithdraw.selector;
        selectors[11] = VaultHandler.transferShares.selector;
        selectors[12] = VaultHandler.warp.selector;
        selectors[13] = VaultHandler.rotateKey.selector;
        selectors[14] = VaultHandler.leaderStop.selector;
        selectors[15] = VaultHandler.outsiderStop.selector;
        selectors[16] = VaultHandler.emergencyClose.selector;
        selectors[17] = VaultHandler.outsiderPokes.selector;
        selectors[18] = VaultHandler.process.selector;
        selectors[19] = VaultHandler.referral.selector;
        selectors[20] = VaultHandler.claimReferral.selector;
        selectors[21] = VaultHandler.withdrawUnfilled.selector;
        selectors[22] = VaultHandler.withdrawPartlyFilled.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
        targetContract(address(handler));
    }
}

contract VaultInvariantTest is VaultInvariantBase {
    /// @notice The handler path the invariants depend on: a large withdrawal while most margin is in use closes its
    ///         share of the position, the stayers do not pay for it, and it gets paid.
    function test_handlerReachesAClosingWithdrawal() public {
        handler.deposit(0, 10_000e6);
        // Past the blocks a depositor's shares wait before they can be withdrawn.
        _nextBlocks(_creditBlocks() + 1);
        handler.openLong(2);
        handler.withdraw(0, 3);
        assertEq(handler.closingWithdrawals(), 1, "free margin was short, so the position is to be cut");
        assertGt(handler.closeRounds(), 0);
        _nextBlocks(_creditBlocks() + 1);
        handler.process(0);
        assertGt(handler.resolutions(), 0, "resolved once its close landed");
        assertFalse(handler.stayersPaidForExit());
        assertFalse(handler.diluted());
        assertFalse(handler.overpaid());
        assertFalse(handler.priceMovedByEntryOrExit());
        handler.settleAll();
        assertEq(vault.totalOwed(), 0);
        assertFalse(handler.paidOutOfOrder());
        assertApproxEqAbs(vault.netAssets(), handler.expectedNav(), 10);
    }

    /// @notice A withdrawal whose closes find no bid within its band is cancelled once they have landed: every share
    ///         back, nothing charged, the stayers' price where it was before the request.
    function test_handlerReachesACancelledWithdrawal() public {
        handler.deposit(0, 10_000e6);
        _nextBlocks(_creditBlocks() + 1);
        handler.openLong(2);
        address actor = handler.actorAt(0);
        uint256 sharesBefore = vault.balanceOf(actor);
        handler.withdrawUnfilled(0, 3);
        assertEq(handler.unfilledRounds(), 1, "the closes landed on a thin book");
        assertEq(vault.balanceOf(actor), 0, "burned at the request");
        _nextBlocks(_creditBlocks() + 1);
        handler.process(0);
        assertEq(handler.cancellations(), 1, "cancelled: nothing filled within the band");
        assertEq(handler.partials(), 0);
        assertEq(vault.balanceOf(actor), sharesBefore, "every share back");
        assertEq(vault.withdrawal(handler.ids(0)).assets, 0, "nothing owed");
        assertFalse(handler.diluted());
        assertFalse(handler.overpaid());
        assertFalse(handler.priceMovedByEntryOrExit());
        assertFalse(handler.resolutionMismatch());
        assertFalse(handler.feeOutsideProfit());
        assertApproxEqAbs(vault.netAssets(), handler.expectedNav(), 10);
    }

    /// @notice A withdrawal whose closes are dropped while the key's own sell lands in the same block resolves partly
    ///         filled: paid for the part the positions fell by, the rest of the shares back.
    function test_handlerReachesAPartlyFilledWithdrawal() public {
        handler.deposit(0, 10_000e6);
        _nextBlocks(_creditBlocks() + 1);
        handler.openLong(2);
        address actor = handler.actorAt(0);
        uint256 sharesBefore = vault.balanceOf(actor);
        handler.withdrawPartlyFilled(0, 3);
        assertEq(handler.partialRounds(), 1, "the key's sell landed with the closes");
        _nextBlocks(_creditBlocks() + 1);
        handler.process(0);
        assertEq(handler.partials(), 1, "partly filled");
        uint256 back = vault.balanceOf(actor);
        assertGt(back, 0, "part of the shares back");
        assertLt(back, sharesBefore, "part kept");
        assertGt(vault.withdrawal(handler.ids(0)).assets, 0, "paid for the filled part");
        assertFalse(handler.diluted());
        assertFalse(handler.overpaid());
        assertFalse(handler.priceMovedByEntryOrExit());
        assertFalse(handler.resolutionMismatch());
        assertFalse(handler.feeOutsideProfit());
        handler.settleAll();
        assertEq(vault.totalOwed(), 0);
        assertApproxEqAbs(vault.netAssets(), handler.expectedNav(), 10);
    }

    /// @notice The emergency path: the stop revokes the key, refuses deposits, anyone takes contract-sized closing
    ///         steps, and every withdrawal gets paid.
    function test_handlerReachesTheEmergencyPath() public {
        handler.deposit(0, 10_000e6);
        // Past the blocks a depositor's shares wait before they can be withdrawn.
        _nextBlocks(_creditBlocks() + 1);
        handler.openLong(2);
        handler.withdraw(0, 1);
        for (uint256 seed = 0; !vault.emergency(); seed++) {
            handler.leaderStop(seed);
        }
        handler.deposit(1, 1000e6);
        handler.rotateKey(1);
        handler.emergencyClose(0);
        handler.emergencyClose(0);
        assertEq(handler.emergencyCloses(), 1, "a second step within a minute is refused");
        handler.emergencyClose(2 hours);
        assertEq(handler.emergencyCloses(), 2);
        handler.moveFunds(5000);
        handler.settleAll();
        assertEq(vault.totalOwed(), 0);
        assertTrue(handler.distributionDone(), "every holder paid at the final price");
        assertFalse(handler.depositAfterEmergency());
        assertFalse(handler.agentChangedAfterEmergency());
        assertFalse(handler.emergencyOrderRuleBroken());
        assertFalse(handler.keyRuleBroken());
    }

    /// @notice What the vault owes equals the sum of unpaid withdrawals.
    function _totalOwedMatchesUnpaid() internal view {
        uint256 unpaid;
        for (uint256 i = 0; i < handler.idCount(); i++) {
            Withdrawal memory w = vault.withdrawal(handler.ids(i));
            if (!w.paid) unpaid += w.assets;
        }
        assertEq(vault.totalOwed(), unpaid);
    }

    /// @notice Every share belongs to someone we know: holders, the leader, the platform, the dead address and the
    ///         vault itself (none).
    function _supplyIsAccountedFor() internal view {
        uint256 sum = vault.balanceOf(leader) + vault.balanceOf(address(feeRouter))
            + vault.balanceOf(vault.DEAD_ADDRESS()) + vault.balanceOf(address(vault));
        for (uint256 i = 0; i < handler.actorCount(); i++) {
            sum += vault.balanceOf(handler.actorAt(i));
        }
        // Referrers hold their part of the platform's performance-fee shares.
        for (uint256 i = 0; i < refs.length; i++) {
            sum += vault.balanceOf(refs[i]);
        }
        assertEq(vault.totalSupply(), sum);
        // The vault holds only the performance-fee shares of withdrawals whose closes have not been read yet.
        uint256 pending;
        for (uint256 i = 0; i < handler.idCount(); i++) {
            Withdrawal memory w = vault.withdrawal(handler.ids(i));
            if (!w.resolved) pending += w.feeShares;
        }
        assertEq(vault.balanceOf(address(vault)), pending, "the vault holds only fee shares pending a resolution");
    }

    /// @notice Nobody's exit or entry lowers the price for the others, nobody is owed more than their shares were
    ///         worth at the lower of their two prices, and closing for a withdrawer never costs the others more
    ///         than the close fee that withdrawer paid.
    function _noDilutionNoOverpayment() internal view {
        assertFalse(handler.diluted(), "an entry or exit lowered the share price");
        assertFalse(handler.overpaid(), "a withdrawal got more than its shares were worth");
        assertFalse(handler.resolutionMismatch(), "a resolution kept, returned or moved other than the filled part");
        assertLe(handler.tradingCosts(), 0, "trading never creates value");
    }

    /// @notice NAV equals start + deposits + PnL − owed to withdrawers (close fees and entry fees stay in).
    ///         Within CORE_CREDIT_BLOCKS of a deposit it may be off by at most that deposit (open-risks R5).
    function _navIsConserved() internal view {
        uint256 window = _creditBlocks();
        uint256 slack = block.number <= handler.inFlightBlock() + window ? handler.inFlightBound() : 0;
        if (block.number <= vault.pendingToCoreBlock() + window && vault.pendingToCore() > slack) {
            slack = vault.pendingToCore();
        }
        assertApproxEqAbs(vault.netAssets(), handler.expectedNav(), 10 + slack, "value appeared or vanished");
    }

    // ------------------------------------------------------------------------------------------------------------
    // Extended invariants
    // ------------------------------------------------------------------------------------------------------------

    /// @notice A deposit or a withdrawal on its own never moves the share price (within rounding); only a close fee
    ///         paid by a withdrawer can raise it, and by no more than that fee.
    function _entryAndExitKeepSharePrice() internal view {
        assertFalse(handler.priceMovedByEntryOrExit(), "an entry or exit moved the price for the others");
    }

    /// @notice Outside an emergency the leader always holds at least minLeaderShareBps of all shares: deposits by
    ///         others, the leader's withdrawals and the leader's transfers can never push them below it.
    function _leaderKeepsMinimumShare() internal view {
        assertFalse(handler.leaderShareBroken(), "an action left the leader below the minimum share");
        if (vault.emergency()) return;
        // Pending deposits are sized at the last synced price, so allow a rounding margin of a millionth.
        uint256 required = handler._sharesCounted() * vault.minLeaderShareBps() / 10_000;
        assertGe(handler.leaderCounted() + required / 1e6 + 1, required);
    }

    /// @notice What a withdrawal is owed never changes after settlement, it is paid exactly that, money moves only
    ///         when it is marked paid, and payouts go strictly in request order.
    function _withdrawalsPaidExactlyAsSettled() internal view {
        assertFalse(handler.payoutMismatch(), "a payout differed from the settled amount");
        assertFalse(handler.paidOutOfOrder(), "a withdrawal was paid before an earlier one");
        for (uint256 i = 0; i < handler.idCount(); i++) {
            uint256 id = handler.ids(i);
            Withdrawal memory w = vault.withdrawal(id);
            // After a stop the first unpaid one may have been paid in parts (audit M-10).
            // After a stop the first unpaid one may have been paid in parts (audit M-10): what it was paid plus what
            // it is still owed is what was settled.
            uint256 received = handler.receivedAssets(id);
            assertEq(received + (w.paid ? 0 : w.assets), handler.settledAssets(id), "received != owed");
        }
        for (uint256 id = 0; id < vault.payHead(); id++) {
            assertTrue(vault.withdrawal(id).paid, "a withdrawal before the pay head is unpaid");
        }
    }

    /// @notice A processed withdrawal is paid as soon as HyperEVM holds the USDC for it and every one before it, and
    ///         USDC on HyperEVM that is owed to withdrawers is never sent back to HyperCore.
    function _owedUsdcIsPaidNotRedeployed() internal view {
        assertFalse(handler.payableButUnpaid(), "a withdrawal stayed unpaid with the USDC on HyperEVM");
        assertFalse(handler.owedUsdcRedeployed(), "USDC owed to withdrawers was sent to HyperCore");
    }

    /// @notice The FeeRouter only ever gains: its vault shares and USDC never fall, and its USDC is exactly the
    ///         platform's part of the entry fee on every deposit (and of performance fees paid after a stop), after
    ///         the referrers' parts.
    function _feeRouterOnlyGains() internal view {
        assertFalse(handler.feeRouterLost(), "the FeeRouter lost shares or USDC");
        assertEq(usdc.balanceOf(address(feeRouter)), handler.platformFeesPaid(), "FeeRouter USDC != platform fees");
    }

    /// @notice Referrals: every credit in the router is the referrer's share of a platform fee the vault's settings
    ///         give (entry share of the platform entry fee, performance share of the platform's part), with one
    ///         referrer per fee (the holder's own, else the leader's); the router owes exactly what was credited and
    ///         not claimed, holds at least that much, and a referrer set once never changes.
    function _referralLedger() internal view {
        assertFalse(handler.referralMismatch(), "a referral credit or claim did not match");
        assertFalse(handler.referrerChanged(), "a referrer changed once set");
        assertEq(
            referralRouter.totalUsdc(),
            handler.referralUsdcCredited() - handler.referralUsdcClaimed(),
            "router owes != credited - claimed"
        );
        assertGe(usdc.balanceOf(address(referralRouter)), referralRouter.totalUsdc(), "router short of USDC");
        uint256 owed;
        for (uint256 i = 0; i < refs.length; i++) {
            owed += referralRouter.usdcBalance(refs[i]);
        }
        assertEq(owed, referralRouter.totalUsdc(), "sum of balances != total");
    }

    /// @notice Shares never move between addresses: the performance fee cannot be shed or netted by moving them.
    function _sharesNeverTransfer() internal view {
        assertFalse(handler.sharesMoved(), "shares moved between addresses");
    }

    /// @notice Nothing mints fee shares; a depositor's withdrawal moves exactly performanceFeeBps of their own gain
    ///         above their entry price to the leader and the platform, and nothing without a gain.
    function _performanceFeeOnlyOnNewProfit() internal view {
        assertFalse(handler.feeOutsideProfit(), "a performance fee other than the holder's own gain");
    }

    /// @notice Once the emergency stop is on it stays on, the API key is the dead address, deposits always revert and
    ///         the key can never be set again; positions are closed only in contract-sized steps, a minute apart.
    function _emergencyIsFinal() internal view {
        assertFalse(handler.depositAfterEmergency(), "a deposit went through after the stop");
        assertFalse(handler.agentChangedAfterEmergency(), "the key changed after the stop");
        assertFalse(handler.emergencyOrderRuleBroken(), "an emergency close broke the 5% / reduce-only rule");
        if (handler.emergencies() > 0) {
            assertTrue(vault.emergency());
            assertGt(vault.revocations(), 0, "the key was replaced by a fresh address");
        }
    }

    /// @notice Only the leader can stop the vault at will; anyone else only when a withdrawal is overdue (and cannot
    ///         be paid from free USDC) or a drawdown past the limit held for the confirmation delay, and then it
    ///         always works.
    function _emergencyOnlyWithCause() internal view {
        assertFalse(handler.unjustifiedEmergency(), "an outsider stopped the vault without cause");
        assertFalse(handler.justifiedEmergencyRefused(), "a justified stop was refused");
    }

    /// @notice Nobody but the leader (not depositors, the API key, the FeeRouter, the platform owner or a stranger)
    ///         can change any vault setting or trade through the vault; factory changes never reach an existing vault.
    function _outsidersChangeNothing() internal view {
        assertFalse(handler.outsiderChangedSomething(), "an outsider call went through or changed a setting");
        assertEq(vault.leader(), leader);
        assertEq(vault.platformEntryFeePpm(), PLATFORM_ENTRY_FEE_PPM);
        assertEq(vault.platformFeeShareBps(), PLATFORM_FEE_SHARE_BPS);
        assertEq(vault.feeRouter(), address(feeRouter));
    }

    /// @notice An API key address is never registered twice, and a fresh one is always accepted outside an emergency.
    function _apiKeysNeverReused() internal view {
        assertFalse(handler.keyRuleBroken(), "a key was reused or a fresh key refused");
    }

    /// @notice The dead shares burned at creation never move, so the supply can never return to zero.
    function _deadSharesLocked() internal view {
        assertEq(vault.balanceOf(vault.DEAD_ADDRESS()), vault.DEAD_SHARES());
        assertGe(vault.totalSupply(), vault.DEAD_SHARES());
    }

    /// @notice Every rule below, checked after each call of the campaign in one pass (one campaign instead of 17: the
    ///         sequences are the same, the handler's bookkeeping runs once); a failure names the rule in its message.
    function invariant_vaultRules() public view {
        _totalOwedMatchesUnpaid();
        _supplyIsAccountedFor();
        _noDilutionNoOverpayment();
        _navIsConserved();
        _entryAndExitKeepSharePrice();
        _leaderKeepsMinimumShare();
        _withdrawalsPaidExactlyAsSettled();
        _owedUsdcIsPaidNotRedeployed();
        _feeRouterOnlyGains();
        _referralLedger();
        _sharesNeverTransfer();
        _performanceFeeOnlyOnNewProfit();
        _emergencyIsFinal();
        _emergencyOnlyWithCause();
        _outsidersChangeNothing();
        _apiKeysNeverReused();
        _deadSharesLocked();
    }

    /// @notice Afterwards anyone can get every withdrawal paid with no help from the leader.
    function afterInvariant() public {
        handler.settleAll();
        assertFalse(handler.stuckNotOverdue(), "a withdrawal owed that no call pays and no stop can be called for");
        assertEq(vault.totalOwed(), 0, "a withdrawal is stuck");
        if (vault.emergency()) {
            assertTrue(handler.distributionDone(), "the distribution after the stop is stuck");
            assertLt(vault.idleAssets(), vault.DUST_USD(), "every holder was paid");
        }
        emit log_named_uint("withdrawals that closed positions", handler.closingWithdrawals());
        emit log_named_uint("withdrawals cancelled or partly filled", handler.cancellations());
        emit log_named_uint("withdrawals partly filled", handler.partials());
        emit log_named_uint("emergency stops", handler.emergencies());
        emit log_named_uint("overdue stops by the drive", handler.backstopStops());
        emit log_named_uint("performance fees taken", handler.feesTaken());
        emit log_named_uint("key rotations", handler.rotations());
        emit log_named_uint("referrers set", handler.referralsSet());
        emit log_named_uint("referral USDC credited", handler.referralUsdcCredited());
        emit log_named_uint("referral shares paid", handler.referralSharesPaid());
    }
}
