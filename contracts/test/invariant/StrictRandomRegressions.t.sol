// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {StrictRandomBase} from "./StrictRandomInvariants.t.sol";
import {PxStub} from "./StrictRandomSim.sol";

/// @notice Findings of the random strict-vault campaign (StrictRandomInvariants.t.sol), as standalone tests.
contract StrictRandomRegressionsTest is StrictRandomBase {
    /// @dev What the last `_closeAndMeasure` round keeps if it cannot be measured.
    uint256 internal fixedEstimate;

    /// @dev The leader opens 40 HYPE long (1,000 USD) through the vault; the account goes quiet; Alice withdraws a
    ///      quarter (the vault holds one asset, so her round goes out in the call and is measured). If `donateUsd` is
    ///      not 0, an outsider sends that much USDC to the vault's spot account (or, `toPerp`, its perp account) in the
    ///      next block, inside the measurement window. Returns what the settlement charged her and the round's real
    ///      cost (the close's fee: the simulator fills at the mark the measurement prices it at).
    function _closeAndMeasure(uint64 donateUsd) internal returns (uint256 cost, uint256 realCost) {
        return _closeAndMeasure(donateUsd, false);
    }

    function _closeAndMeasure(uint64 donateUsd, bool toPerp) internal returns (uint256 cost, uint256 realCost) {
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, 25.25e8, 40e8, false, 3, 0);
        _nextBlocks(_creditBlocks() + 2);
        int64 before = PrecompileLib.position(address(vault), HYPE_PERP).szi;
        assertEq(before, 4000, "long open");

        uint256 quarter = vault.balanceOf(alice) / 4;
        vm.prank(alice);
        uint256 id = vault.withdraw(quarter, 0, new uint32[](0));
        assertGt(vault.closeCost(id).held, 0, "hold kept until measured");
        fixedEstimate = vault.closeCost(id).keep;
        _nextBlocks(1);
        int64 closed = before - PrecompileLib.position(address(vault), HYPE_PERP).szi;
        assertGt(closed, 0, "her slice closed");
        // The simulator's fee: 1.5 bps of the closed notional at the 25 USD mark.
        realCost = uint256(uint64(closed)) * HYPE_ORACLE_RAW * 150 / 1e6;
        if (donateUsd != 0 && toPerp) {
            CoreSimulatorLib.forcePerpBalance(address(vault), hyperCore.readPerpBalance(address(vault)) + donateUsd);
        } else if (donateUsd != 0) {
            uint64 cur = PrecompileLib.spotBalance(address(vault), 0).total;
            CoreSimulatorLib.forceSpotBalance(address(vault), 0, cur + donateUsd * 100);
        }
        _nextBlocks(2);
        vm.recordLogs();
        vm.prank(stranger);
        vault.processWithdrawal(id, new uint32[](0));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool settled;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] != IOpenVault.CloseCostSettled.selector) continue;
            (cost,,) = abi.decode(logs[i].data, (uint256, uint256, uint256));
            settled = true;
        }
        assertTrue(settled, "settled");
    }

    /// @notice Control: with no donation, the measured cost is the real cost of her close.
    function test_measuredCost_noDonation_isTheRealCost() public {
        (uint256 cost, uint256 realCost) = _closeAndMeasure(0);
        assertGt(realCost, 0);
        assertApproxEqAbs(cost, realCost, 2, "measured = real");
    }

    /// @notice FIXED (low; outsiders' actions changed a holder's claim). USDC anyone sent to the vault's HyperCore account
    ///         inside a closing-cost measurement window was booked as negative closing cost: the measured quantity
    ///         (realised USD of every perp dex + spot USDC + HyperCore vault equity, one sum) rose by the gift, and the
    ///         positions hash (perp sizes and token balances) does not see USDC, so the window counted as clean. The
    ///         leaver's refund grew by min(gift, real cost) and the stayers got the rest of the gift instead of all of
    ///         it. Found by the campaign (step 85 of a default-profile run: a 100-plus USD spot donation two blocks
    ///         after a two-order round; measured 0 against 0.21 USD real). Now the account's USD is measured where the
    ///         round's orders add it (`CoreValuation.roundCost`): this round only closes a perp, so spot USDC is not
    ///         read and the gift changes nothing; the measured cost is the real one.
    function test_fixed_usdcSentInsideTheWindowIsNotBookedAsNegativeCost() public {
        (uint256 cost, uint256 realCost) = _closeAndMeasure(100e6);
        assertGt(realCost, 0);
        assertApproxEqAbs(cost, realCost, 2, "measured = real: the gift is not read");
    }

    /// @notice FIXED, the other place: USDC sent to the perp account, where this round's close adds its realised USD,
    ///         raises it by more than the close can add at the mark. That is unexplained (HyperCore shows no fills, so
    ///         a gift and a better fill look the same), and the round keeps the fixed estimate, as any spoiled window:
    ///         the leaver does not get the gift, and cannot game it (a gift large enough to be seen costs her more
    ///         than the fixed estimate saves).
    function test_fixed_usdcSentToThePerpAccountKeepsTheFixedEstimate() public {
        (uint256 cost, uint256 realCost) = _closeAndMeasure(100e6, true);
        assertGt(fixedEstimate, realCost);
        assertEq(cost, fixedEstimate, "unexplained USD: the fixed estimate");
    }

    /// @notice FIXED (liveness, griefable by anyone holding a listed token). After a stop the distribution waited until
    ///         nothing above dust (10 USD at the oracle) was held, but a token sale is sized in whole lots and skipped
    ///         under the 10 USD order minimum (`CoreOrders._sellSpot`), and `sellUntrackedSpot` sells only a quarter.
    ///         A tracked balance worth at least 10 USD whose whole-lot part is worth less (here 0.3999996 of a 25 USD
    ///         token: 10.00 USD held, 0.39 = 9.76 USD sellable) was never sold and `distribute` reverted
    ///         `PositionsOpen` while the oracle stayed within that one-lot band. Anyone could make it: send the vault
    ///         that amount of a listed token, then `reactivate` it (R2-I4, anyone). Found by the CI-profile campaign
    ///         (two actions: a large price move, a token gift). Now `CoreValuation.onlyDust` values a token at the
    ///         part a sale can order (`sellable`, whole lots at the oracle), the test the sale itself uses, so a
    ///         balance no order can sell does not hold the distribution up; the sub-lot dust stays on HyperCore.
    function test_fixed_subLotTokenDustDoesNotBlockTheDistribution() public {
        uint64 token = FIRST_SPOT + 3;
        uint32 asset = uint32(10_000 + token);
        // The token's oracle (perp 153) at 25.0375 USD, as in the campaign: 10 USD is 0.3994 tokens.
        PxStub(HLConstants.ORACLE_PX_PRECOMPILE_ADDRESS).set(HYPE_PERP + 3, 250_375);
        CoreSimulatorLib.setMarkPx(HYPE_PERP + 3, 250_375);
        CoreSimulatorLib.setSpotPx(uint32(token), 25_037_500);
        // 0.3999996 tokens (8 wei decimals, lots of 0.01): 10.015 USD held, 0.39 tokens = 9.76 USD sellable.
        CoreSimulatorLib.forceSpotBalance(address(vault), token, 39_999_960);
        _nextBlocks(1);
        vm.prank(stranger);
        vault.reactivate(asset);
        _stop(vault);
        for (uint256 i = 0; i < 10; i++) {
            vm.warp(block.timestamp + 6 hours);
            vm.prank(stranger);
            try vault.emergencyClose(new uint32[](0)) {} catch {}
            vm.prank(stranger);
            try vault.sellUntrackedSpot(token, token) {} catch {}
            _nextBlocks(3);
        }
        assertGt(PrecompileLib.spotBalance(address(vault), token).total, 0, "never sold");
        vm.prank(stranger);
        vault.distribute(10);
        assertGt(vault.paidPerShare(), 0, "the first round started");
    }

    /// @notice FIXED (informational, no money at risk). `closeFor` on an id that does not exist reverted with an
    ///         arithmetic underflow (Panic 0x11: `withdrawal.cumAssets - cumPaid` on an empty record, once anything was
    ///         paid) instead of `UnknownWithdrawal`, which `processWithdrawal` returns for the same id. Found by the
    ///         campaign's settle driver (closeFor(payHead) with nothing left unpaid).
    function test_fixed_closeForUnknownIdRevertsUnknownWithdrawal() public {
        // Something paid, so cumPaid > 0.
        uint256 shares = vault.balanceOf(alice) / 10;
        vm.prank(alice);
        vault.withdraw(shares, 0, new uint32[](0));
        _nextBlocks(3);
        vm.prank(stranger);
        vault.processWithdrawal(0, new uint32[](0));
        assertGt(vault.cumPaid(), 0);
        uint256 unknown = vault.nextWithdrawalId();

        vm.prank(stranger);
        vm.expectRevert(IOpenVault.UnknownWithdrawal.selector);
        vault.processWithdrawal(unknown, new uint32[](0));

        vm.prank(stranger);
        vm.expectRevert(IOpenVault.UnknownWithdrawal.selector);
        vault.closeFor(unknown, new uint32[](0));
    }

    /// @notice FIXED (liveness, low; griefable by anyone holding a listed token). A withdrawal was priced on the whole
    ///         NAV, tracked tokens included, but a closing round sells a token in whole lots and sends no order under
    ///         the 10 USD exchange minimum (`CoreOrders._sellSpot`): a tracked balance whose whole lots are worth less
    ///         (here 0.2 of a 25 USD token, 5 USD, sent by an outsider and counted from the trading key's first buy on
    ///         that market) was paid to no leaver. Every earlier leaver was paid out of free USDC and the retry rounds
    ///         that closed the shortfall from the positions; the last one, with nothing else left, was 5 USD short
    ///         for good: retry round after retry round sent nothing, and only the overdue stop a day later paid what
    ///         there was. Found by the CI-profile campaign (replay: test/review4/R4_CampaignRepro.t.sol). Now a
    ///         withdrawal is priced without what no sale can take (`CoreValuation.unsellable`: balances whose whole lots
    ///         are under the minimum in full, the sub-lot rest of the others; `quotePrices` shows the same), so the
    ///         last leaver is paid in full at once and the dust stays with the vault.
    function test_fixed_unsellableTokenIsNotPricedToTheLeaver() public {
        uint64 token = FIRST_SPOT;
        (, uint256 quoteBefore) = vault.quotePrices();
        uint256 supply = vault.totalSupply();
        // 0.2 tokens (8 wei decimals, lots of 0.01) at 25 USD: 5 USD, under the minimum, so no sale can take any of it.
        // Counted from the leader's first order on that market (as in the campaign) or, as here, their `trackSpot`
        // (`reactivate` by anyone takes only a balance worth 10 USD or more).
        CoreSimulatorLib.forceSpotBalance(address(vault), token, 20_000_000);
        _nextBlocks(1);
        vm.prank(leader);
        vault.trackSpot(token, token);
        int256 nav = vault.netAssets();
        (uint256 depositQuote, uint256 withdrawalQuote) = vault.quotePrices();
        assertApproxEqAbs(
            uint256(nav), supply * quoteBefore / vault.PRICE_SCALE() + 5e6, 1, "the gift counts in the NAV"
        );
        assertApproxEqAbs(withdrawalQuote, quoteBefore, 1, "a leaver is not priced on it");
        assertApproxEqAbs(depositQuote, quoteBefore + 5e6 * vault.PRICE_SCALE() / supply, 1, "a depositor pays for it");

        // Everyone leaves, the leader last; each is paid in full once HyperCore's USDC lands (a block later).
        address[5] memory holders = [alice, bob, carol, dave, leader];
        for (uint256 i = 0; i < holders.length; i++) {
            uint256 shares = vault.balanceOf(holders[i]);
            vm.prank(holders[i]);
            uint256 id = vault.withdraw(shares, 0, new uint32[](0));
            _nextBlocks(2);
            vm.prank(stranger);
            vault.processWithdrawal(id, new uint32[](0));
            assertTrue(vault.withdrawal(id).paid, "paid in full");
        }
        assertEq(vault.totalOwed(), 0, "nothing owed");
        assertEq(vault.balanceOf(leader), 0, "everyone left");
        assertEq(PrecompileLib.spotBalance(address(vault), token).total, 20_000_000, "the dust stays on HyperCore");
        assertLt(usdc.balanceOf(address(vault)), 10, "no USDC left behind");
    }

    /// @notice Control for the fix above: a tracked balance whose whole lots reach the minimum is priced to the leaver
    ///         in full but for its sub-lot rest (0.4100996 tokens at 25 USD: 0.41 sellable, 0.0000996 = 0.00249 USD
    ///         not), which `quotePrices` leaves out of the withdrawal price alone.
    function test_sellableTokenIsPricedToTheLeaverButForItsSubLotRest() public {
        uint64 token = FIRST_SPOT;
        (, uint256 quoteBefore) = vault.quotePrices();
        uint256 supply = vault.totalSupply();
        CoreSimulatorLib.forceSpotBalance(address(vault), token, 41_009_960);
        _nextBlocks(1);
        vm.prank(stranger);
        vault.reactivate(uint32(10_000 + token));
        (uint256 depositQuote, uint256 withdrawalQuote) = vault.quotePrices();
        uint256 scale = vault.PRICE_SCALE();
        // 0.4100996 x 25 = 10.25249 USD held, 0.41 x 25 = 10.25 USD sellable.
        assertApproxEqAbs(depositQuote, quoteBefore + 10_252_490 * scale / supply, 1, "the deposit counts all of it");
        assertApproxEqAbs(withdrawalQuote, quoteBefore + 10_250_000 * scale / supply, 1, "the leaver the whole lots");
    }

    /// @notice Control for the dust fix: a token balance whose whole lots reach the order minimum still holds the
    ///         distribution up until the stop's sale has sold it (0.41 tokens at 25.0375 USD: 10.27 USD sellable).
    function test_sellableTokenStillHoldsTheDistributionUntilSold() public {
        uint64 token = FIRST_SPOT + 3;
        PxStub(HLConstants.ORACLE_PX_PRECOMPILE_ADDRESS).set(HYPE_PERP + 3, 250_375);
        CoreSimulatorLib.setMarkPx(HYPE_PERP + 3, 250_375);
        CoreSimulatorLib.setSpotPx(uint32(token), 25_037_500);
        CoreSimulatorLib.forceSpotBalance(address(vault), token, 41_000_000);
        _nextBlocks(1);
        vm.prank(stranger);
        vault.reactivate(uint32(10_000 + token));
        _stop(vault);
        vm.prank(stranger);
        vm.expectRevert(IOpenVault.PositionsOpen.selector);
        vault.distribute(10);
        // The stop's sale fills; then the distribution goes ahead.
        _distributeAll(vault, 10);
        assertEq(PrecompileLib.spotBalance(address(vault), token).total, 0, "sold");
    }

    /// @notice Behaviour (campaign): after a stop `distribute` settled only the measurement in progress; other
    ///         withdrawals' holds (their refunds and kept costs) stayed in `totalOwed` until someone called
    ///         `processWithdrawal(id)` for each. Now each `distribute` call settles up to three outstanding holds in
    ///         request order and pays their refunds, so after a stop everything resolves through `distribute` calls
    ///         alone. Here Alice's round holds the measurement and Bob's hold waits its turn when the leader stops the
    ///         vault in the same block; then only `emergencyClose` and `distribute` are called.
    function test_fixed_distributeSettlesEveryHoldAfterAStop() public {
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, 25.25e8, 40e8, false, 3, 0);
        _nextBlocks(_creditBlocks() + 2);
        uint256 shares = vault.balanceOf(alice) / 4;
        vm.prank(alice);
        uint256 a = vault.withdraw(shares, 0, new uint32[](0));
        shares = vault.balanceOf(bob) / 4;
        vm.prank(bob);
        uint256 b = vault.withdraw(shares, 0, new uint32[](0));
        assertEq(vault.measuring(), a + 1, "Alice's round holds the measurement");
        assertGt(vault.closeCost(b).held, 0, "Bob's hold waits its turn");
        _stop(vault);

        for (uint256 i = 0; i < 20 && (vault.totalOwed() != 0 || vault.paidPerShare() == 0); i++) {
            _nextBlocks(_creditBlocks() + 1);
            vm.warp(block.timestamp + vault.EMERGENCY_STEP_DELAY());
            vm.prank(stranger);
            try vault.emergencyClose(new uint32[](0)) {} catch {}
            _nextBlocks(2);
            vm.prank(stranger);
            try vault.distribute(10) {} catch {}
        }
        assertEq(vault.closeCost(a).held, 0, "Alice's hold settled");
        assertEq(vault.closeCost(b).held, 0, "Bob's hold settled");
        assertEq(vault.totalHeld(), 0, "nothing held");
        assertEq(vault.totalOwed(), 0, "refunds paid");
        assertGt(vault.paidPerShare(), 0, "distribution started");
        uint256 next = vault.nextWithdrawalId();
        assertGt(next, b + 1, "refund records made");
        for (uint256 id = 0; id < next; id++) {
            assertTrue(vault.withdrawal(id).paid, "every withdrawal and refund paid");
        }
    }

    /// @notice Found by the CI-profile campaign after the fix above (liveness): a round whose cost was kept unmeasured
    ///         before all its calls were out held the measurement slot (`measuring`) until someone sent its last chunk.
    ///         After a stop only `processWithdrawal` / `closeFor` would; `distribute` never asked HyperCore for USDC
    ///         while the slot was held, so the holders were never paid what sat on HyperCore. Now the slot frees after a
    ///         stop once the cost is settled. Here nine perps are open (a round takes two calls), the leader keeps the
    ///         account busy until the round goes out unmeasured, its first call goes out and its cost settles, and the
    ///         leader stops the vault before the second call.
    function test_fixed_distributeFreesTheSlotOfARoundKeptUnmeasuredBeforeItWasOut() public {
        for (uint32 k = 0; k < 9; k++) {
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP + k, true, 25.25e8, 40e8, false, 3, 0);
        }
        _nextBlocks(_creditBlocks() + 2);
        uint256 shares = vault.balanceOf(alice) / 2;
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        for (uint256 i = 0; i < 6 * _creditBlocks() && vault.closeCost(id).held != 0; i++) {
            // A sell above the mark: refused by the book (IOC), but the leader's activity keeps the baseline waiting.
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, false, 25.2e8, 1e8, true, 3, 0);
            _nextBlocks(1);
            vm.prank(stranger);
            vault.processWithdrawal(id, new uint32[](0));
        }
        assertEq(vault.closeCost(id).held, 0, "kept unmeasured");
        assertEq(vault.measuring(), id + 1, "its round is not out yet");
        _stop(vault);

        for (uint256 i = 0; i < 20 && vault.measuring() != 0; i++) {
            _nextBlocks(_creditBlocks() + 1);
            vm.warp(block.timestamp + vault.EMERGENCY_STEP_DELAY());
            vm.prank(stranger);
            try vault.emergencyClose(new uint32[](0)) {} catch {}
            _nextBlocks(2);
            vm.prank(stranger);
            try vault.distribute(10) {} catch {}
        }
        assertEq(vault.measuring(), 0, "the slot is free");
        _distributeAll(vault, 10);
        uint256 coreFree =
            PrecompileLib.spotBalance(address(vault), 0).total / 100 + PrecompileLib.withdrawable(address(vault));
        assertLt(coreFree, vault.DUST_USD(), "HyperCore's USDC came over and was distributed");
        assertLt(vault.idleAssets(), vault.DUST_USD(), "nothing left undistributed");
    }
}
