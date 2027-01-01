// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {OpenVault} from "../src/OpenVault.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {IOpenVault} from "../src/interfaces/IOpenVault.sol";
import {IReferralRouter} from "../src/interfaces/IReferralRouter.sol";
import {PRICE_SCALE} from "../src/types/Constants.sol";
import {FeeKind, ReferralShares, TradingMode} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

/// @notice Referral codes: the router, the leader code at creation, the depositor code with a deposit, the split of
///         every platform fee (creation, entry, performance at a withdrawal and after a stop), self-referral, unknown
///         codes and the caps. What a leader or a depositor pays never changes with a code.
contract ReferralsTest is VaultTestBase {
    uint32 internal constant ENTRY_FEE_PPM = 1000; // 0.1%
    bytes32 internal constant LEADER_CODE = bytes32("leader-friend");
    bytes32 internal constant DEPOSITOR_CODE = bytes32("alice-friend");

    address internal leaderRef = makeAddr("leaderRef");
    address internal aliceRef = makeAddr("aliceRef");

    function setUp() public override {
        super.setUp();
        vm.prank(owner);
        factory.setPlatformEntryFee(ENTRY_FEE_PPM);
        vm.prank(leaderRef);
        referralRouter.register("Leader-Friend");
        vm.prank(aliceRef);
        referralRouter.register("alice-friend");
    }

    /*//////////////////////////////////////////////////////////////
                                Router
    //////////////////////////////////////////////////////////////*/

    function test_register_foldsCaseAndIsFirstComeFirstServed() public {
        assertEq(referralRouter.codeOwner(LEADER_CODE), leaderRef, "stored lower case");
        assertEq(referralRouter.codeOf(leaderRef), LEADER_CODE);
        assertEq(referralRouter.key("LEADER-friend"), LEADER_CODE);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(IReferralRouter.CodeTaken.selector, LEADER_CODE));
        referralRouter.register("leader-friend");
        vm.prank(leaderRef);
        vm.expectRevert(abi.encodeWithSelector(IReferralRouter.AlreadyRegistered.selector, LEADER_CODE));
        referralRouter.register("another");
    }

    function test_register_rejectsInvalidCodes() public {
        string[5] memory bad = ["ab", "has space", "under_score", "dot.com", "123456789012345678901234567890123"];
        for (uint256 i = 0; i < bad.length; i++) {
            assertEq(referralRouter.key(bad[i]), bytes32(0), bad[i]);
            vm.prank(bob);
            vm.expectRevert(IReferralRouter.InvalidCode.selector);
            referralRouter.register(bad[i]);
        }
        vm.prank(bob);
        bytes32 k = referralRouter.register("abc");
        assertEq(k, bytes32("abc"));
        vm.prank(keeper);
        referralRouter.register("12345678901234567890123456789012");
    }

    function test_setReferrer_firstOneStaysAndSelfIsIgnored() public {
        vm.prank(aliceRef);
        referralRouter.setReferrer(LEADER_CODE);
        assertEq(referralRouter.referrerOf(aliceRef), leaderRef);
        // A second code changes nothing, without an error.
        vm.prank(aliceRef);
        referralRouter.setReferrer(DEPOSITOR_CODE);
        assertEq(referralRouter.referrerOf(aliceRef), leaderRef, "the first referrer stays");
        // One's own code sets nothing.
        vm.prank(leaderRef);
        referralRouter.setReferrer(LEADER_CODE);
        assertEq(referralRouter.referrerOf(leaderRef), address(0));
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(IReferralRouter.UnknownReferralCode.selector, bytes32("nobody")));
        referralRouter.setReferrer(bytes32("nobody"));
    }

    function test_onlyVaultsAndFactoriesBindOthers() public {
        vm.prank(bob);
        vm.expectRevert(IReferralRouter.NotAllowed.selector);
        referralRouter.setReferrerFor(alice, DEPOSITOR_CODE);
        vm.prank(bob);
        vm.expectRevert(IReferralRouter.NotAllowed.selector);
        referralRouter.registerVault(bob);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, bob));
        referralRouter.setFactory(bob, true);
        OpenVault vault = _createVault(TradingMode.Agent);
        assertTrue(referralRouter.isVault(address(vault)), "the factory registered its vault");
    }

    function test_credit_needsTheMoney() public {
        // Only a registered vault or an allowed factory credits; here the factory.
        vm.expectRevert(IReferralRouter.NotAllowed.selector);
        referralRouter.creditUsdc(aliceRef, address(1), alice, FeeKind.Entry, 5e6);
        vm.deal(address(this), 1e18);
        vm.expectRevert(IReferralRouter.NotAllowed.selector);
        referralRouter.creditHype{value: 1e18}(aliceRef, address(1), alice, FeeKind.Creation);
        vm.startPrank(address(factory));
        vm.expectRevert(abi.encodeWithSelector(IReferralRouter.NotReceived.selector, 5e6));
        referralRouter.creditUsdc(aliceRef, address(1), alice, FeeKind.Entry, 5e6);
        vm.expectRevert(IReferralRouter.ZeroCredit.selector);
        referralRouter.creditUsdc(address(0), address(1), alice, FeeKind.Entry, 5e6);
        vm.expectRevert(IReferralRouter.ZeroCredit.selector);
        referralRouter.creditHype(aliceRef, address(1), alice, FeeKind.Creation);
        // Money that did arrive is credited; a claim takes both balances.
        deal(address(usdc), address(referralRouter), 5e6);
        referralRouter.creditUsdc(aliceRef, address(1), alice, FeeKind.Entry, 5e6);
        vm.deal(address(factory), 1e18);
        referralRouter.creditHype{value: 1e18}(aliceRef, address(1), alice, FeeKind.Creation);
        vm.stopPrank();
        assertEq(referralRouter.usdcBalance(aliceRef), 5e6);
        assertEq(referralRouter.hypeBalance(aliceRef), 1e18);
        vm.prank(bob);
        vm.expectRevert(IReferralRouter.NothingToClaim.selector);
        referralRouter.claim(payable(bob));
        vm.prank(aliceRef);
        (uint256 u, uint256 h) = referralRouter.claim(payable(bob));
        assertEq(u, 5e6);
        assertEq(h, 1e18);
        assertEq(usdc.balanceOf(bob) - 100_000e6, 5e6);
        assertEq(bob.balance, 1e18);
        assertEq(referralRouter.totalUsdc(), 0);
        assertEq(referralRouter.totalHype(), 0);
    }

    /*//////////////////////////////////////////////////////////////
                              Leader code
    //////////////////////////////////////////////////////////////*/

    function test_createVault_leaderCodeSplitsTheCreationFee() public {
        uint256 treasuryBefore = address(feeRouter).balance;
        vm.prank(leader);
        OpenVault vault =
            OpenVault(payable(factory.createVault{value: CREATION_FEE}(_params(TradingMode.Agent), SEED, LEADER_CODE)));
        uint256 part = CREATION_FEE * REFERRAL_CREATION_SHARE_BPS / 10_000;
        assertEq(vault.leaderReferrer(), leaderRef, "snapshotted into the vault");
        assertEq(referralRouter.hypeBalance(leaderRef), part, "the referrer's part");
        assertEq(address(feeRouter).balance - treasuryBefore, CREATION_FEE - part, "the platform keeps the rest");
        assertEq(part, CREATION_FEE / 4, "25% of the creation fee");
        assertEq(vault.referralEntryShareBps(), REFERRAL_ENTRY_SHARE_BPS);
        assertEq(vault.referralPerfShareBps(), REFERRAL_PERF_SHARE_BPS);
    }

    function test_createVault_noCodeOrOwnCodeSharesNothing() public {
        uint256 treasuryBefore = address(feeRouter).balance;
        vm.prank(leader);
        OpenVault plain = OpenVault(payable(factory.createVault{value: CREATION_FEE}(_params(TradingMode.Agent), SEED)));
        assertEq(plain.leaderReferrer(), address(0));
        assertEq(address(feeRouter).balance - treasuryBefore, CREATION_FEE);

        vm.prank(leader);
        referralRouter.register("the-leader");
        vm.prank(leader);
        OpenVault own = OpenVault(
            payable(factory.createVault{value: CREATION_FEE}(_params(TradingMode.Agent), SEED, bytes32("the-leader")))
        );
        assertEq(own.leaderReferrer(), address(0), "one's own code is ignored");
        assertEq(address(feeRouter).balance - treasuryBefore, 2 * CREATION_FEE);
        assertEq(referralRouter.hypeBalance(leader), 0);
    }

    function test_createVault_unknownCodeReverts() public {
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.UnknownReferralCode.selector, bytes32("nobody")));
        factory.createVault{value: CREATION_FEE}(_params(TradingMode.Agent), SEED, bytes32("nobody"));
    }

    /*//////////////////////////////////////////////////////////////
                             Entry fee split
    //////////////////////////////////////////////////////////////*/

    function _referredVault() internal returns (OpenVault vault) {
        vm.prank(leader);
        vault =
            OpenVault(payable(factory.createVault{value: CREATION_FEE}(_params(TradingMode.Agent), SEED, LEADER_CODE)));
        _nextBlocks(1);
        _start(vault);
        _approveVault(vault, alice);
        _approveVault(vault, bob);
        _nextBlocks(2);
    }

    function test_deposit_noReferrerAnywhere_feeGoesToThePlatform() public {
        OpenVault vault = _createVault(TradingMode.Agent);
        uint256 before = usdc.balanceOf(address(feeRouter));
        _deposit(vault, alice, 1000e6);
        assertEq(usdc.balanceOf(address(feeRouter)) - before, uint256(1000e6) * ENTRY_FEE_PPM / 1_000_000);
        assertEq(referralRouter.totalUsdc(), 0);
    }

    /// @notice A depositor without a referrer of their own in a vault with a leader referrer: the platform keeps the
    ///         whole entry fee; the leader referrer earns from the leader's fees alone (changed from the leader
    ///         referrer's share of every such deposit; owner decision, see docs/SECURITY_REVIEW.md, ninth pass).
    function test_deposit_depositorWithoutAReferrer_platformKeepsAll_leaderReferrerGetsNothing() public {
        OpenVault vault = _referredVault();
        uint256 before = usdc.balanceOf(address(feeRouter));
        uint256 refBefore = referralRouter.usdcBalance(leaderRef);
        _deposit(vault, alice, 1000e6);
        uint256 fee = uint256(1000e6) * ENTRY_FEE_PPM / 1_000_000;
        assertGt(fee, 0);
        assertEq(referralRouter.usdcBalance(leaderRef), refBefore, "the leader referrer gets nothing");
        assertEq(usdc.balanceOf(address(feeRouter)) - before, fee, "the whole fee is the platform's");
    }

    /// @notice The leader's own deposits pay the platform entry fee too, and the leader referrer gets their 25% of
    ///         it: from the leader's own binding on the router, or, when that is gone while the vault's
    ///         `leaderReferrerUntil` stands (the router's terms were shortened), from the vault's leader referrer.
    function test_deposit_leadersOwnEntryFee_leaderReferrerGetsTheShare() public {
        OpenVault vault = _referredVault();
        _approveVault(vault, leader);
        uint256 fee = uint256(1000e6) * ENTRY_FEE_PPM / 1_000_000;
        uint256 part = fee * REFERRAL_ENTRY_SHARE_BPS / 10_000;
        assertEq(part, fee / 4, "25%");
        uint256 before = usdc.balanceOf(address(feeRouter));
        uint256 refBefore = referralRouter.usdcBalance(leaderRef);
        _deposit(vault, leader, 1000e6);
        assertEq(referralRouter.usdcBalance(leaderRef) - refBefore, part, "the leader referrer's part");
        assertEq(usdc.balanceOf(address(feeRouter)) - before, fee - part, "the platform's part");

        // The router's binding ran out under a shorter duration, the vault's leader referrer still stands.
        vm.warp(block.timestamp + 2 days);
        vm.prank(owner);
        referralRouter.setReferralTerms(1 days, 0);
        assertEq(referralRouter.referrerOf(leader), address(0), "no binding on the router");
        assertLt(block.timestamp, vault.leaderReferrerUntil(), "the vault's leader referrer still stands");
        before = usdc.balanceOf(address(feeRouter));
        refBefore = referralRouter.usdcBalance(leaderRef);
        _deposit(vault, leader, 1000e6);
        assertEq(referralRouter.usdcBalance(leaderRef) - refBefore, part, "the vault's leader referrer's part");
        assertEq(usdc.balanceOf(address(feeRouter)) - before, fee - part);
        // A depositor has no such fallback: the platform keeps all.
        before = usdc.balanceOf(address(feeRouter));
        _deposit(vault, alice, 1000e6);
        assertEq(referralRouter.usdcBalance(leaderRef) - refBefore, part, "nothing more");
        assertEq(usdc.balanceOf(address(feeRouter)) - before, fee);
    }

    function test_deposit_depositorsOwnReferrerGetsTheShare_notTheLeaderReferrer() public {
        OpenVault vault = _referredVault();
        uint256 before = usdc.balanceOf(address(feeRouter));
        vm.expectEmit(true, true, false, true, address(referralRouter));
        emit IReferralRouter.ReferrerSet(
            alice, aliceRef, DEPOSITOR_CODE, address(vault), uint64(block.timestamp + referralRouter.referralDuration())
        );
        vm.prank(alice);
        uint256 shares = vault.deposit(1000e6, type(uint256).max, DEPOSITOR_CODE);
        uint256 fee = uint256(1000e6) * ENTRY_FEE_PPM / 1_000_000;
        uint256 part = fee * REFERRAL_ENTRY_SHARE_BPS / 10_000;
        assertEq(part, fee / 4, "25%");
        assertEq(referralRouter.referrerOf(alice), aliceRef, "set for every vault");
        assertEq(referralRouter.usdcBalance(aliceRef), part);
        assertEq(referralRouter.usdcBalance(leaderRef), 0, "one referrer per fee");
        assertEq(usdc.balanceOf(address(feeRouter)) - before, fee - part);

        // The same deposit without a code mints the same shares: the code costs the depositor nothing.
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(bob);
        uint256 bobShares = vault.deposit(1000e6, type(uint256).max);
        assertEq(bobShares, shares, "same price with and without a code");

        // Her referrer follows her into another vault, created later, with no code passed.
        OpenVault other = _createVault(TradingMode.Strict);
        _deposit(other, alice, 1000e6);
        assertEq(referralRouter.usdcBalance(aliceRef), 2 * part, "global referrer");
    }

    function test_deposit_secondCodeKeepsTheFirstReferrer() public {
        OpenVault vault = _referredVault();
        vm.prank(alice);
        vault.deposit(100e6, type(uint256).max, DEPOSITOR_CODE);
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(alice);
        vault.deposit(100e6, type(uint256).max, LEADER_CODE);
        assertEq(referralRouter.referrerOf(alice), aliceRef);
    }

    function test_deposit_unknownCodeReverts() public {
        OpenVault vault = _createVault(TradingMode.Agent);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(IReferralRouter.UnknownReferralCode.selector, bytes32("nobody")));
        vault.deposit(100e6, type(uint256).max, bytes32("nobody"));
    }

    function test_deposit_selfReferralEarnsNothing() public {
        OpenVault vault = _referredVault();
        // The leader's referrer deposits: the only referrer in sight is themselves.
        _fund(leaderRef, 10_000e6);
        _approveVault(vault, leaderRef);
        uint256 before = usdc.balanceOf(address(feeRouter));
        uint256 routerBefore = referralRouter.usdcBalance(leaderRef);
        _deposit(vault, leaderRef, 1000e6);
        uint256 fee = uint256(1000e6) * ENTRY_FEE_PPM / 1_000_000;
        assertEq(usdc.balanceOf(address(feeRouter)) - before, fee, "the whole fee to the platform");
        assertEq(referralRouter.usdcBalance(leaderRef), routerBefore);
        // A depositor passing their own code: no referrer set, and no leader referrer for a depositor's fee either.
        vm.prank(aliceRef);
        referralRouter.setReferrer(DEPOSITOR_CODE);
        _fund(aliceRef, 10_000e6);
        _approveVault(vault, aliceRef);
        before = usdc.balanceOf(address(feeRouter));
        _deposit(vault, aliceRef, 1000e6);
        assertEq(referralRouter.referrerOf(aliceRef), address(0));
        assertEq(referralRouter.usdcBalance(leaderRef), routerBefore, "the leader referrer gets nothing");
        assertEq(referralRouter.usdcBalance(aliceRef), 0);
        assertEq(usdc.balanceOf(address(feeRouter)) - before, fee, "the whole fee to the platform");
    }

    /*//////////////////////////////////////////////////////////////
                          Performance fee split
    //////////////////////////////////////////////////////////////*/

    function _gain(OpenVault vault, uint256 bps) internal {
        uint64 perp = hyperCore.readPerpBalance(address(vault), 0);
        _setPerpBalance(vault, perp + uint64(uint256(vault.netAssets()) * bps / 10_000));
    }

    function test_withdraw_referrerGetsSharesOutOfThePlatformsPart() public {
        OpenVault vault = _referredVault();
        vm.prank(alice);
        uint256 shares = vault.deposit(1000e6, type(uint256).max, DEPOSITOR_CODE);
        _nextBlocks(_creditBlocks() + 1);
        uint256 entry = vault.entryPrice(alice);
        _gain(vault, 5000);
        uint256 price = vault.sharePrice();
        uint256 fee = shares * ((price - entry) * 2000) / (price * 10_000);
        uint256 platform = fee * PLATFORM_FEE_SHARE_BPS / 10_000;
        uint256 part = platform * REFERRAL_PERF_SHARE_BPS / 10_000;
        assertEq(part, platform / 4, "25% of the platform's part");
        uint256 leaderBefore = vault.balanceOf(leader);

        // No position to close: the USDC comes from HyperCore a block later and the call that pays moves the
        // fee's shares.
        uint256 id = _requestWithdrawal(vault, alice, shares);
        _settle(vault);
        vm.expectEmit(true, true, false, true, address(vault));
        emit IOpenVault.ReferralSharesPaid(aliceRef, alice, part, price);
        vm.expectEmit(true, false, false, true, address(vault));
        emit IOpenVault.PerformanceFeeTaken(alice, fee - platform, platform - part, price);
        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));

        assertEq(vault.balanceOf(aliceRef), part, "referrer's shares");
        assertEq(vault.balanceOf(address(feeRouter)), platform - part, "platform's shares");
        assertEq(vault.balanceOf(leader) - leaderBefore, fee - platform, "the leader's part is untouched");
        assertEq(vault.withdrawal(id).paidShares, shares, "the depositor pays the same fee: the rest burned");
        assertEq(vault.entryPrice(aliceRef), price, "the referrer bought at this price");
        assertEq(vault.holderCount(), 4, "leader, alice, referrer, platform");

        // The referrer redeems like any holder; no gain since, so no fee on it.
        uint256 before = usdc.balanceOf(aliceRef);
        _withdraw(vault, aliceRef, part);
        assertApproxEqAbs(usdc.balanceOf(aliceRef) - before, part * price / PRICE_SCALE, 2);
    }

    /// @notice A holder without a referrer of their own pays the performance fee: the platform's shares are all the
    ///         platform's, the leader referrer gets none (changed, see the deposit test above).
    function test_withdraw_holderWithoutAReferrer_platformKeepsItsWholePart() public {
        OpenVault vault = _referredVault();
        uint256 shares = _deposit(vault, alice, 1000e6);
        uint256 entry = vault.entryPrice(alice);
        _gain(vault, 5000);
        uint256 price = vault.sharePrice();
        uint256 fee = shares * ((price - entry) * 2000) / (price * 10_000);
        uint256 platform = fee * PLATFORM_FEE_SHARE_BPS / 10_000;
        assertGt(platform, 0);
        uint256 leaderBefore = vault.balanceOf(leader);
        uint256 id = _requestWithdrawal(vault, alice, shares);
        _settle(vault);
        vm.expectEmit(true, false, false, true, address(vault));
        emit IOpenVault.PerformanceFeeTaken(alice, fee - platform, platform, price);
        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));
        assertEq(vault.balanceOf(leaderRef), 0, "the leader referrer gets nothing");
        assertEq(vault.balanceOf(aliceRef), 0);
        assertEq(vault.balanceOf(address(feeRouter)), platform, "the platform's whole part");
        assertEq(vault.balanceOf(leader) - leaderBefore, fee - platform, "the leader's part");
    }

    /// @notice The same after a stop: `distribute` sends the platform its whole part in USDC, nothing to the router.
    function test_distribute_holderWithoutAReferrer_platformKeepsItsWholePart() public {
        OpenVault vault = _referredVault();
        uint256 shares = _deposit(vault, alice, 1000e6);
        _gain(vault, 5000);
        _stop(vault);
        uint256 treasuryBefore = usdc.balanceOf(address(feeRouter));
        uint256 routerBefore = usdc.balanceOf(address(referralRouter));
        _distributeAll(vault, 10);
        uint256 price = vault.paidPerShare();
        uint256 fee = shares * ((price - vault.entryPrice(alice)) * 2000) / (PRICE_SCALE * 10_000);
        uint256 platform = fee * PLATFORM_FEE_SHARE_BPS / 10_000;
        assertGt(platform, 0);
        assertApproxEqAbs(usdc.balanceOf(address(feeRouter)) - treasuryBefore, platform, 3, "platform keeps all");
        assertEq(usdc.balanceOf(address(referralRouter)), routerBefore, "nothing to the router");
    }

    function test_withdraw_zeroShareLeavesEverythingAsBefore() public {
        vm.prank(owner);
        factory.setReferralShares(ReferralShares({creationBps: 0, entryBps: 0, perfBps: 0, tradeBps: 0}));
        OpenVault vault = _referredVault();
        uint256 shares = _deposit(vault, alice, 1000e6);
        _gain(vault, 5000);
        _withdraw(vault, alice, shares);
        assertEq(vault.balanceOf(leaderRef), 0);
        assertEq(referralRouter.usdcBalance(leaderRef), 0);
        assertEq(referralRouter.hypeBalance(leaderRef), 0);
    }

    function test_distribute_referrerPartInUsdc() public {
        OpenVault vault = _referredVault();
        vm.prank(alice);
        uint256 shares = vault.deposit(1000e6, type(uint256).max, DEPOSITOR_CODE);
        _nextBlocks(_creditBlocks() + 1);
        _gain(vault, 5000);
        _stop(vault);
        uint256 treasuryBefore = usdc.balanceOf(address(feeRouter));
        uint256 refBefore = referralRouter.usdcBalance(aliceRef);
        _distributeAll(vault, 10);
        uint256 price = vault.paidPerShare();
        uint256 fee = shares * ((price - vault.entryPrice(alice)) * 2000) / (PRICE_SCALE * 10_000);
        uint256 platform = fee * PLATFORM_FEE_SHARE_BPS / 10_000;
        uint256 part = platform * REFERRAL_PERF_SHARE_BPS / 10_000;
        assertApproxEqAbs(referralRouter.usdcBalance(aliceRef) - refBefore, part, 3, "referrer, in USDC");
        assertApproxEqAbs(usdc.balanceOf(address(feeRouter)) - treasuryBefore, platform - part, 3, "platform");
    }

    /*//////////////////////////////////////////////////////////////
                        Router refused by the USDC contract
    //////////////////////////////////////////////////////////////*/

    /// @notice The USDC contract refuses the transfer to the router (it can blacklist an address): the deposit goes
    ///         through and the platform keeps the whole fee, so a refused router cannot stop deposits.
    function test_deposit_routerRefused_platformKeepsTheFee() public {
        OpenVault vault = _referredVault();
        vm.mockCallRevert(
            address(usdc), abi.encodeWithSelector(IERC20.transfer.selector, address(referralRouter)), "blacklisted"
        );
        uint256 treasuryBefore = usdc.balanceOf(address(feeRouter));
        vm.prank(alice);
        vault.deposit(1000e6, type(uint256).max, DEPOSITOR_CODE);
        vm.clearMockedCalls();
        uint256 fee = uint256(1000e6) * ENTRY_FEE_PPM / 1_000_000;
        assertEq(usdc.balanceOf(address(feeRouter)) - treasuryBefore, fee, "the whole fee is the platform's");
        assertEq(referralRouter.usdcBalance(aliceRef), 0, "nothing credited");
        assertEq(referralRouter.referrerOf(alice), aliceRef, "the referrer is still set for later fees");
    }

    /// @notice The same after a stop: `distribute` pays every holder, the platform keeps the referrer's part.
    function test_distribute_routerRefused_platformKeepsThePart() public {
        OpenVault vault = _referredVault();
        vm.prank(alice);
        uint256 shares = vault.deposit(1000e6, type(uint256).max, DEPOSITOR_CODE);
        _nextBlocks(_creditBlocks() + 1);
        _gain(vault, 5000);
        _stop(vault);
        vm.mockCallRevert(
            address(usdc), abi.encodeWithSelector(IERC20.transfer.selector, address(referralRouter)), "blacklisted"
        );
        uint256 treasuryBefore = usdc.balanceOf(address(feeRouter));
        uint256 aliceBefore = usdc.balanceOf(alice);
        uint256 refBefore = referralRouter.usdcBalance(aliceRef);
        _distributeAll(vault, 10);
        vm.clearMockedCalls();
        uint256 price = vault.paidPerShare();
        uint256 fee = shares * ((price - vault.entryPrice(alice)) * 2000) / (PRICE_SCALE * 10_000);
        uint256 platform = fee * PLATFORM_FEE_SHARE_BPS / 10_000;
        assertApproxEqAbs(
            usdc.balanceOf(alice) - aliceBefore, shares * price / PRICE_SCALE - fee, 3, "alice paid in full"
        );
        assertApproxEqAbs(usdc.balanceOf(address(feeRouter)) - treasuryBefore, platform, 3, "platform keeps all");
        assertEq(referralRouter.usdcBalance(aliceRef), refBefore, "nothing credited after the stop");
    }

    /*//////////////////////////////////////////////////////////////
                                 Caps
    //////////////////////////////////////////////////////////////*/

    function test_setReferralShares_capsAndOwnerOnly() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        factory.setReferralShares(ReferralShares({creationBps: 1, entryBps: 1, perfBps: 1, tradeBps: 1}));
        vm.startPrank(owner);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "referralCreationShareBps"));
        factory.setReferralShares(ReferralShares({creationBps: 10_001, entryBps: 0, perfBps: 0, tradeBps: 0}));
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "referralEntryShareBps"));
        factory.setReferralShares(ReferralShares({creationBps: 0, entryBps: 10_001, perfBps: 0, tradeBps: 0}));
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "referralTradeShareBps"));
        factory.setReferralShares(ReferralShares({creationBps: 0, entryBps: 0, perfBps: 0, tradeBps: 5001}));
        factory.setReferralShares(
            ReferralShares({creationBps: 10_000, entryBps: 10_000, perfBps: 10_000, tradeBps: 5000})
        );
        vm.stopPrank();
        // Existing vaults keep their shares; new ones take the new values.
        OpenVault vault = _referredVault();
        assertEq(vault.referralPerfShareBps(), 10_000);
        assertEq(factory.MAX_REFERRAL_SHARE_BPS(), 10_000);
        assertEq(factory.MAX_PLATFORM_ENTRY_FEE_PPM(), 10_000);
    }

    /*//////////////////////////////////////////////////////////////
                                 Fuzz
    //////////////////////////////////////////////////////////////*/

    /// @notice For any entry fee and shares: the referrer's part plus the platform's part is the whole fee, and a
    ///         depositor with a code gets the same shares as one without.
    function testFuzz_entryFeeSplit(uint32 feePpm, uint16 entryShare, uint96 amount) public {
        feePpm = uint32(bound(feePpm, 0, 10_000));
        entryShare = uint16(bound(entryShare, 0, 10_000));
        amount = uint96(bound(amount, 10e6, 50_000e6));
        vm.startPrank(owner);
        factory.setPlatformEntryFee(feePpm);
        factory.setReferralShares(ReferralShares({creationBps: 0, entryBps: entryShare, perfBps: 0, tradeBps: 0}));
        vm.stopPrank();
        OpenVault vault = _referredVault();
        uint256 treasuryBefore = usdc.balanceOf(address(feeRouter));
        vm.prank(alice);
        uint256 aliceShares = vault.deposit(amount, type(uint256).max, DEPOSITOR_CODE);
        uint256 fee = uint256(amount) * feePpm / 1_000_000;
        uint256 part = fee * entryShare / 10_000;
        assertEq(referralRouter.usdcBalance(aliceRef), part);
        assertEq(usdc.balanceOf(address(feeRouter)) - treasuryBefore, fee - part);
        assertEq(referralRouter.totalUsdc(), usdc.balanceOf(address(referralRouter)));
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(bob);
        uint256 bobShares = vault.deposit(amount, type(uint256).max);
        assertEq(bobShares, aliceShares, "same shares with and without a code");
    }

    /// @notice For any performance share: leader shares and the fee burned from the holder are what they are
    ///         without a referral; referrer + platform shares make up the platform's part.
    function testFuzz_performanceFeeSplit(uint16 perfShare, uint16 gainBps) public {
        perfShare = uint16(bound(perfShare, 0, 10_000));
        gainBps = uint16(bound(gainBps, 100, 9000));
        vm.prank(owner);
        factory.setReferralShares(
            ReferralShares({creationBps: 0, entryBps: 0, perfBps: perfShare, tradeBps: perfShare / 2})
        );
        OpenVault vault = _referredVault();
        vm.prank(alice);
        uint256 shares = vault.deposit(1000e6, type(uint256).max, DEPOSITOR_CODE);
        _nextBlocks(_creditBlocks() + 1);
        uint256 entry = vault.entryPrice(alice);
        _gain(vault, gainBps);
        uint256 price = vault.sharePrice();
        uint256 fee = shares * ((price - entry) * 2000) / (price * 10_000);
        uint256 platform = fee * PLATFORM_FEE_SHARE_BPS / 10_000;
        uint256 leaderBefore = vault.balanceOf(leader);
        uint256 id = _withdraw(vault, alice, shares);
        assertEq(vault.balanceOf(leader) - leaderBefore, fee - platform, "leader");
        assertEq(vault.balanceOf(aliceRef) + vault.balanceOf(address(feeRouter)), platform, "platform's part");
        assertEq(vault.balanceOf(aliceRef), platform * perfShare / 10_000, "referrer");
        assertEq(vault.withdrawal(id).paidShares, shares, "all of hers paid, the fee's shares moved, the rest burned");
    }
}
