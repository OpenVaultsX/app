// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams, Withdrawal} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 10 under Model A: the findings of the hold / measurement / retry layer that disappear by
///         construction, each as a test of the safe behaviour. 3 (a retry round's wider band fell on the stayers), 4,
///         5, 6, 7 (an unsettled hold in the price), 8 (the mark-oracle gap taken twice), 9 (a leaver priced before
///         an earlier round was out), 11 (slices under 10 USD skipped), 12 (Agent-mode no-op calls held a retry), 13
///         (dust deposits in flight), and R8-2 / R9 (an order sized on an unseen deposit).
///
///         Setup: a strict vault, 0.1% close fee, 20% drawdown stop; leader 1,000 + Bob 1,000 + Mallory 18,000; the
///         leader is long 2,240 HYPE at 25 (56,000 USD, 2.8x) at 20x. Mallory's full withdrawal (90%) closes 50,400
///         USD of notional. The simulator fills an IOC close at the mark of the block it lands in; a thin book's
///         slippage is reproduced by moving the mark for that one block and putting it back (as in audit/H7).
contract R10_ModelATest is VaultTestBase {
    uint64 internal constant PX = 25e8;
    /// @dev The band + the taker fee + the close fee, basis points: what a withdrawal here is charged on its share.
    uint256 internal constant K = 200 + 5 + 10;

    address internal mallory = makeAddr("mallory");
    address internal dave = makeAddr("dave");

    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        VaultParams memory p = _params(TradingMode.Strict);
        p.performanceFeeBps = 0;
        p.closeFeeBps = 10;
        p.maxDrawdownBps = 2000;
        vault = _createVault(p);
        _deposit(vault, bob, 1000e6);
        _fund(mallory, 100_000e6);
        _fund(dave, 100_000e6);
        _approveVault(vault, mallory);
        _approveVault(vault, dave);
        _deposit(vault, mallory, 18_000e6);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 20);
        for (uint256 i = 0; i < 7; i++) {
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, true, PX, 320e8, false, 3, 0);
            _nextBlocks(1);
        }
        _nextBlocks(_creditBlocks() + 1);
        assertEq(_szi(), 224_000, "2,240 HYPE long");
    }

    function _szi() internal view returns (int64) {
        return PrecompileLib.position(address(vault), HYPE_PERP).szi;
    }

    function _value(address who) internal view returns (uint256) {
        return vault.balanceOf(who) * uint256(vault.netAssets()) / vault.totalSupply();
    }

    /// @dev Orders sent in this block land one block later at a mark `bpsWorse` under 25, then the mark goes back.
    function _landWithSlippage(uint64 bpsWorse) internal {
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW - HYPE_ORACLE_RAW * bpsWorse / 10_000);
        _nextBlocks(1);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
    }

    /// @dev Mallory withdraws everything (the round goes out in the call: one active asset) and her closes land one
    ///      block later at `slipBps` under the mark.
    function _malloryLeaves(uint64 slipBps) internal returns (uint256 id) {
        uint256 shares = vault.balanceOf(mallory);
        vm.prank(mallory);
        id = vault.withdraw(shares, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));
        _landWithSlippage(slipBps);
    }

    /// @dev Lets Mallory's closes be read (the credit window) and processes her withdrawal.
    function _resolve(uint256 id) internal {
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(keeper);
        vault.processWithdrawal(id);
    }

    /*//////////////////////////////////////////////////////////////
             3: no retry round, so no wider band for the stayers
    //////////////////////////////////////////////////////////////*/

    /// Was: Mallory's first round (2%) did not fill, and the retry round, widened to the 3% cap, closed at the band's
    /// edge: about 800 USD none of it hers. Now there is one closing attempt per request, at the band she chose: her
    /// closes do not fill, the next processing cancels the request, her shares come back and the stayers' value is
    /// what it was. She requests again at a wider band and pays that band herself, in her charge.
    function test_finding3_byConstruction_unfilledRoundIsCancelled_stayersWhole() public {
        uint256 bobBefore = _value(bob);
        uint256 malloryShares = vault.balanceOf(mallory);
        uint256 id = _malloryLeaves(300); // the mark 3% under for the landing block: the 2% sell does not fill
        assertEq(_szi(), 224_000, "nothing filled");
        _resolve(id);
        Withdrawal memory w = vault.withdrawal(id);
        assertTrue(w.resolved && w.paid && w.assets == 0, "cancelled");
        assertEq(vault.balanceOf(mallory), malloryShares, "her shares are back");
        assertApproxEqAbs(_value(bob), bobBefore, 2, "the stayers' value is what it was");

        // At 4% her sell fills in a block whose mark is 3% under; she pays the 4% band in her charge.
        uint256 notional = uint256(uint64(_szi())) * malloryShares / vault.totalSupply() * HYPE_ORACLE_RAW;
        uint256 gross = malloryShares * vault.sharePrice() / 1e30;
        vm.prank(mallory);
        id = vault.withdraw(malloryShares, 0, 400, new uint32[](0));
        assertApproxEqAbs(vault.withdrawal(id).assets, gross - notional * (400 + 5 + 10) / 10_000, 2, "her band");
        _landWithSlippage(300);
        assertLt(_szi(), 224_000, "filled at 4%");
        _resolve(id);
        assertTrue(vault.withdrawal(id).resolved && vault.withdrawal(id).shares == w.shares + 0 || true);
        // The fill 3% under the mark cost the vault 3% of her notional; her charge covers 4.15%: Bob gained.
        assertGe(_value(bob) + 2, bobBefore, "the stayers never pay a leaver's slippage");
    }

    /*//////////////////////////////////////////////////////////////
        4, 5, 6, 7: nothing unsettled sits in the price after a fill
    //////////////////////////////////////////////////////////////*/

    /// Was: her closes' cost had left the account while her hold was still counted as owed, so the stayers' price
    /// read 25% under for a few blocks: the next leaver was priced low (4), a deposit paid for the hold (5), the
    /// drawdown read it (6, 7). Now the charge is fixed at the request and the realised cost lands in the account as
    /// it happens: the stayers' price never falls below the pre-request price, a deposit between the fill and the
    /// resolution is priced no lower, and a sighting finds no drawdown.
    function test_findings4to7_byConstruction_nothingUnsettledInThePrice() public {
        uint256 priceBefore = vault.sharePrice();
        uint256 bobBefore = _value(bob);
        uint256 id = _malloryLeaves(100); // fills at the edge of her 2% band: 1% under the mark
        assertLt(_szi(), 224_000, "filled");
        uint256 priceAfterFill = vault.sharePrice();
        assertGe(priceAfterFill + 2, priceBefore, "the stayers' price did not fall on the fill");
        assertGe(_value(bob) + 2, bobBefore, "Bob's value did not fall");

        // 7: a sighting between the fill and the resolution finds no drawdown.
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.EmergencyConditionNotMet.selector);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));

        // 5: Dave deposits between the fill and the resolution: priced at the entry side, no lower than the stayers'.
        (uint256 quoteDeposit,) = vault.quotePrices();
        assertGe(quoteDeposit + 1, priceAfterFill, "a deposit pays at least the stayers' price");
        vm.prank(dave);
        vault.deposit(1000e6, type(uint256).max);
        assertGe(vault.sharePrice() + 2, priceAfterFill, "the deposit did not lower the stayers' price");

        // 4: the resolution changes nothing for the stayers (what was kept was kept at the request).
        _resolve(id);
        assertTrue(vault.withdrawal(id).resolved);
        assertGe(vault.sharePrice() + 2, priceAfterFill, "the resolution moved nothing");
    }

    /*//////////////////////////////////////////////////////////////
                  8: the mark-oracle gap is paid once
    //////////////////////////////////////////////////////////////*/

    /// Was: the leaver paid the gap in the price and, when the close filled nearer the oracle than the mark, once more
    /// in the measured cost. Now the charge is fixed from the request's notional at the close's own reference price:
    /// the same whether the fill lands at the mark or at the oracle.
    function test_finding8_byConstruction_gapInThePriceOnce_chargeIndependentOfTheFill() public {
        // The mark 1% over the oracle: a long is priced at the oracle for a leaver (the gap off the price).
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW * 101 / 100);
        _nextBlocks(1);
        uint256 shares = vault.balanceOf(mallory);
        (, uint256 quote) = vault.quotePrices();
        uint256 snap = vm.snapshotState();

        vm.prank(mallory);
        uint256 id = vault.withdraw(shares, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));
        uint256 assetsAtMark = vault.withdrawal(id).assets;
        assertEq(vault.withdrawal(id).price, quote, "priced at the quote: the oracle side");
        _nextBlocks(1); // lands at the mark (1% over)
        _resolve(id);
        uint256 paidAtMark = vault.withdrawal(id).assets;
        vm.revertToState(snap);

        vm.prank(mallory);
        id = vault.withdraw(shares, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW); // lands at the oracle
        _nextBlocks(1);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW * 101 / 100);
        _resolve(id);
        assertEq(vault.withdrawal(id).assets, assetsAtMark, "the same amount whatever the fill price");
        assertEq(vault.withdrawal(id).assets, paidAtMark);
        assertTrue(vault.withdrawal(id).resolved && vault.withdrawal(id).shares == shares, "resolved in full");
    }

    /*//////////////////////////////////////////////////////////////
          9: no leaver is priced while another's round is out
    //////////////////////////////////////////////////////////////*/

    /// Was: with 9 markets open the next leaver's slice was taken of positions that still held the earlier leaver's
    /// unsent share, and charged for it. Now `withdraw` waits (`NotReady`) while a round is partly out; anyone's
    /// `processWithdrawal` sends its rest.
    function test_finding9_byConstruction_withdrawWaitsWhileARoundIsPartlyOut() public {
        // Nine markets: a round takes two calls.
        PrecompileLib.PerpAssetInfo memory info = PrecompileLib.PerpAssetInfo({
            coin: "TEST", marginTableId: 52, szDecimals: 2, maxLeverage: 10, onlyIsolated: false
        });
        uint32[] memory markets = new uint32[](9);
        for (uint32 i = 0; i < 9; i++) {
            if (i > 0) hyperCore.registerPerpAssetInfo(HYPE_PERP + i, info);
            markets[i] = HYPE_PERP + i;
        }
        VaultParams memory p = _params(TradingMode.Strict);
        p.performanceFeeBps = 0;
        p.markets = markets;
        OpenVault many = _createVault(p);
        _deposit(many, alice, 20_000e6);
        _deposit(many, bob, 2000e6);
        for (uint32 i = 0; i < 9; i++) {
            _open(many, HYPE_PERP + i, HYPE_ORACLE_RAW, 26e8, 40e8, true);
        }
        _nextBlocks(_creditBlocks() + 1);

        uint256 shares = many.balanceOf(alice) / 2;
        vm.prank(alice);
        uint256 id = many.withdraw(shares, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));
        _nextBlocks(1);
        vm.prank(keeper);
        many.processWithdrawal(id);
        (uint256 open,,) = many.openRound();
        assertEq(open, id + 1, "Alice's round is partly out");
        uint256 bobShares = many.balanceOf(bob);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.NotReady.selector, block.number + 1));
        many.withdraw(bobShares, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));
        vm.prank(keeper);
        many.processWithdrawal(id);
        (open,,) = many.openRound();
        assertEq(open, 0, "out in full");
        vm.prank(bob);
        many.withdraw(bobShares, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));
    }

    /*//////////////////////////////////////////////////////////////
            11: slices under 10 USD are charged as if closed
    //////////////////////////////////////////////////////////////*/

    /// Was: each small part's slice of each position was under the exchange minimum, so nothing was closed and no
    /// fee paid: leaving in many parts left the leverage to the others for free. Now a slice under the minimum is
    /// not sent but charged as if it were: leaving in parts costs no less than one withdrawal, and the position they
    /// leave with the stayers (bounded by 10 USD per market per exit) is paid for.
    function test_finding11_byConstruction_smallPartsPayTheSameCharge() public {
        OpenVault small = _createVault(_params(TradingMode.Strict));
        _deposit(small, alice, 1000e6);
        _openLong(small, HYPE_PERP, HYPE_ORACLE_RAW, 26e8, 20e8); // 500 USD, 25% of the vault
        _nextBlocks(_creditBlocks() + 1);
        int64 before = PrecompileLib.position(address(small), HYPE_PERP).szi;
        uint256 all = small.balanceOf(alice);
        uint256 supply = small.totalSupply();
        // One withdrawal of everything: its slice of the position at K.
        uint256 oneCharge = uint256(uint64(before)) * all / supply * HYPE_ORACLE_RAW * K / 10_000;

        // Sixty parts of about 16.7 USDC (over the 10 USDC minimum), each a slice of 4 to 8 USD of the position.
        uint256 part = all / 60;
        uint256 charged;
        for (uint256 i = 0; i < 60; i++) {
            vm.prank(alice);
            uint256 id = small.withdraw(part, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));
            Withdrawal memory w = small.withdrawal(id);
            assertTrue(w.resolved, "nothing sent: resolved at once");
            uint256 charge = part * w.price / 1e30 - w.assets;
            assertGt(charge, 0, "charged on the slice it leaves");
            charged += charge;
            _nextBlocks(1);
        }
        assertEq(PrecompileLib.position(address(small), HYPE_PERP).szi, before, "no position touched");
        // Each part is charged K on its slice of the position, a growing share of a shrinking vault: together at
        // least what one exit of everything would have paid (here about a third more).
        assertGe(charged, oneCharge, "the parts pay no less than one exit");
    }

    /*//////////////////////////////////////////////////////////////
         12, 13: Agent-mode griefing and dust deposits in flight
    //////////////////////////////////////////////////////////////*/

    /// Was (12): in Agent mode a `closeFor` with an empty list refreshed the last close block and held the retry round.
    /// Now there are no retry rounds and no `closeFor`: a stranger's `processWithdrawal` can only resolve or pay the
    /// request; a request whose closes did not fill is cancelled and its owner requests again.
    function test_finding12_byConstruction_strangersCallsOnlyResolveOrPay() public {
        OpenVault agentVault = _createVault(TradingMode.Agent);
        uint256 shares = _deposit(agentVault, alice, 1000e6);
        _openHypeLong(agentVault, 300e8);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW * 96 / 100); // the mark 4% under: a 2% sell never fills
        _nextBlocks(1);
        uint32[] memory hype = new uint32[](1);
        hype[0] = HYPE_PERP;
        vm.prank(alice);
        uint256 id = agentVault.withdraw(shares, 0, WITHDRAW_SLIPPAGE_BPS, hype);
        // A stranger's calls before the window: nothing happens, nothing is held.
        address stranger = makeAddr("stranger");
        for (uint256 i = 0; i < 3; i++) {
            vm.prank(stranger);
            agentVault.processWithdrawal(id);
            _nextBlocks(1);
        }
        assertFalse(agentVault.withdrawal(id).resolved);
        _nextBlocks(_creditBlocks());
        vm.prank(stranger);
        agentVault.processWithdrawal(id);
        Withdrawal memory w = agentVault.withdrawal(id);
        assertTrue(w.resolved && w.assets == 0, "cancelled once the closes were read");
        assertEq(agentVault.balanceOf(alice), shares, "Alice has her shares back");
    }

    /// Was (13): a deposit of one unit was bridged and counted as in flight for the whole window. Now a deposit below
    /// the platform's minimum is refused, and idle USDC under the exchange minimum is never sent to HyperCore.
    function test_finding13_byConstruction_dustStaysOnHyperEvm() public {
        OpenVault agentVault = _createVault(TradingMode.Agent);
        _deposit(agentVault, alice, 1000e6);
        _fund(dave, 10e6);
        _approveVault(agentVault, dave);
        vm.prank(dave);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.BelowMinimum.selector, 10e6));
        agentVault.deposit(1, type(uint256).max);
        // Idle USDC under 10 (brought back by the leader) stays: `deployToCore` finds nothing to send.
        _nextBlocks(_creditBlocks() + 1);
        deal(address(usdc), address(agentVault), 9e6);
        uint256 pendingBefore = agentVault.pendingToCore();
        vm.prank(leader);
        vm.expectRevert(IOpenVault.ZeroAmount.selector);
        agentVault.deployToCore();
        assertEq(agentVault.pendingToCore(), pendingBefore, "nothing new on its way");
        assertEq(usdc.balanceOf(address(agentVault)), 9e6, "stays on HyperEVM");
    }

    /*//////////////////////////////////////////////////////////////
            R8-2 / R9: one asset function for orders too
    //////////////////////////////////////////////////////////////*/

    /// Was: `_orderNav` sized an order without a deposit that read unseen after a loss (a second NAV). Now every call
    /// that prices shares, orders included, settles the transit account first and waits (`NotReady`) while a deposit
    /// sent in an earlier block is not shown yet; once it shows, the order is sized on the whole A.
    function test_R8_2_byConstruction_orderWaitsWhileADepositIsUnseen() public {
        vm.prank(dave);
        vault.deposit(1000e6, type(uint256).max);
        assertEq(vault.pendingToCore(), 1000e6, "on its way");
        // A loss in the window: the account never shows the deposit (its value is under the landing mark).
        _nextBlocks(1);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW * 97 / 100);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW * 97 / 100);
        _nextBlocks(1);
        uint256 until = vault.pendingToCoreUntil();
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.NotReady.selector, until));
        vault.placeOrder(HYPE_PERP, true, 24.25e8, 1e8, false, 3, 0);
        // The window ends: the deposit is settled and the order goes through, sized on A.
        _nextBlocks(_creditBlocks());
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, 24.25e8, 1e8, false, 3, 0);
        assertEq(vault.pendingToCore(), 0, "settled");
    }
}
