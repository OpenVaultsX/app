// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {console} from "forge-std/Test.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {VaultAccount} from "../../src/VaultAccount.sol";
import {TradingMode, Withdrawal} from "../../src/types/VaultTypes.sol";
import {RehearsalBase} from "./RehearsalBase.t.sol";

/// @notice Vault A of the plan: Strict mode, the site's defaults, six markets.
contract RehearsalA is RehearsalBase {
    OpenVault internal v;

    function test_A() public {
        _run();
    }

    /// @dev The same amounts with every price 40% lower and twice as high: each slice still reaches 10 USD.
    function test_A_pricesDown40() public {
        _prices(6000);
        _run();
    }

    function test_A_pricesUp100() public {
        _prices(20_000);
        _run();
    }

    function _run() internal {
        address a;
        uint256 s;
        uint256 id;
        uint256 before;

        _step("A1 create: seed 100, 0.05 HYPE");
        v = _create(TradingMode.Strict, _six(), address(0), 0.05 ether);
        a = address(v);
        assertEq(v.netAssets(), 100e6, "seed counted in the creation block");
        _next(1);
        _show(v);
        // The deposit arrives whole: the new-account fee was paid in HYPE.
        assertEq(core.value(a, 0), 100e6, "Core got the whole seed");
        _next(15);
        // A strict vault is a draft until its leader starts it.
        vm.prank(w1);
        v.start();

        _step("A2 W2 deposits 100");
        before = v.sharePrice();
        vm.prank(w2);
        v.deposit(100e6, MAX);
        for (uint256 i; i < 15; i++) {
            assertApproxEqRel(v.sharePrice(), before, 1e12, "price steady in every block after the deposit");
            _next(1);
        }
        _show(v);

        _step("A3 W2 withdraws 20 from a flat vault");
        s = _sharesFor(v, 20e6);
        vm.prank(w2);
        id = v.withdraw(s, 0, _none());
        _next(1);
        _show(v);
        vm.prank(w1);
        v.processWithdrawal(id, new uint32[](0));
        _wd(v, id);
        assertApproxEqAbs(usdc.balanceOf(w2), 30e6, 1, "paid in full by the next block");
        assertEq(core.refused(), 0);
        _next(15);

        _step("A4 short HYPE perp, 60 USD");
        _open(v, HYPE, false, 60e6);
        _next(1);
        _show(v);
        assertLt(core.szi(a, HYPE), 0, "filled");
        _next(15);

        _step("A5 W2 withdraws 40: the round closes what the queue is short of");
        int64 size = core.szi(a, HYPE);
        s = _sharesFor(v, 40e6);
        vm.prank(w2);
        id = v.withdraw(s, 0, _none());
        _wd(v, id);
        _next(1);
        console.log("   closed (0.01 HYPE)", uint64(core.szi(a, HYPE) - size));
        assertGe(core.szi(a, HYPE), size, "nothing opened; the round closed part of the short when the queue was short");
        vm.prank(w1);
        v.processWithdrawal(id, new uint32[](0));
        _wd(v, id);
        _next(1);
        _payAll();
        _show(v);
        // Less the fixed closing charge: the 2% band + 5 bps taker + the close fee on its ~24 USD slice of the short.
        assertApproxEqAbs(usdc.balanceOf(w2), 70e6, 0.4e6, "paid less the fixed closing charge only");
        assertLt(usdc.balanceOf(w2), 70e6);
        assertEq(core.refused(), 0);
        _next(15);

        _step("A6 moveUsdc 5 USD over withdrawable");
        int256 nav = v.netAssets();
        uint64 tooMuch = core.free(a, 0) + 5e6;
        vm.prank(w1);
        v.moveUsdc(tooMuch, false);
        _next(1);
        assertEq(core.refused(), 1, "refused whole");
        assertEq(v.netAssets(), nav, "nothing moved");

        _step("A7 47 USDC to spot, 75 to dex 1; HYPE spot 45 USD, NVDA 46 USD");
        vm.startPrank(w1);
        v.moveUsdc(47e6, false);
        v.moveDexUsdc(1, 75e6, true);
        vm.stopPrank();
        _next(1);
        assertApproxEqAbs(v.netAssets(), nav, 1, "moves between dexes do not change the NAV");
        // A spot pair enters the NAV with its first buy (active set): the gas HYPE held on spot since A1 enters it
        // here, and W2, who bought its shares at a price without it, takes its part of that HYPE out in A8.
        (,,,,,, uint64 hypeMark,,,) = core.perps(HYPE);
        uint256 gasHypeShare = uint256(core.spot(a, HYPE_TOKEN)) * hypeMark / 1e6 * v.balanceOf(w2) / v.totalSupply();
        console.log("   W2's part of the gas HYPE", _u(gasHypeShare));
        _open(v, HYPE_SPOT, true, 45e6);
        _open(v, NVDA, true, 46e6);
        _next(1);
        _show(v);
        assertGt(core.szi(a, 10_002), 0);
        _next(15);

        _step("A8 W2 withdraws the rest: three markets, two dexes");
        s = v.balanceOf(w2);
        vm.prank(w2);
        id = v.withdraw(s, 0, _none());
        console.log("   CoreWriter actions in the transaction", core.queued());
        uint256 calls;
        while (!_paid(v, id) && calls < 5) {
            _next(11);
            vm.prank(w1);
            v.processWithdrawal(id, new uint32[](0));
            calls++;
        }
        console.log("   processWithdrawal calls until paid", calls);
        _payAll();
        _show(v);
        assertEq(v.balanceOf(w2), 0);
        // Withdrawals price held perps at the side worse for the leaver, so W2 gets back at least what it put in less
        // fees and spread, and at most that plus its part of the gas HYPE.
        // (The fixed closing charge: 2.15% of its share of three positions, about 0.5 USD.)
        assertGe(usdc.balanceOf(w2) + 1e6, 110e6, "everything back less fees, spread and the closing charge");
        assertLe(usdc.balanceOf(w2), 110e6 + gasHypeShare, "no more than its part of the gas HYPE on top");
        assertEq(core.refused(), 1);
        _next(15);

        _step("A9 W2 deposits 60 with positions open");
        before = v.sharePrice();
        vm.prank(w2);
        v.deposit(60e6, MAX);
        for (uint256 i; i < 15; i++) {
            assertApproxEqRel(v.sharePrice(), before, 1e13);
            _next(1);
        }
        _show(v);

        _step("A10 BTC, ETH, SOL 12 USD each; two resting orders");
        _open(v, BTC, true, 12.4e6);
        _open(v, ETH, true, 12.4e6);
        _open(v, SOL, true, 12.4e6);
        _rest(BTC, true, 12.4e6, 1);
        _rest(HYPE_SPOT, false, 12.8e6, 2);
        _next(1);
        _show(v);
        assertEq(core.openOrders(a), 2);
        assertEq(core.refused(), 1);
        _next(15);

        _step("A11 stop: two cancels and every close in one transaction");
        _stop();
        console.log("   CoreWriter actions in the transaction", core.queued());
        _next(1);
        _show(v);
        assertEq(core.openOrders(a), 0);
        for (uint256 i; i < 5; i++) {
            uint32 m = _six()[i];
            assertEq(core.szi(a, m >= 100_000 ? m - 100_000 : m), 0, "position closed");
        }
        assertLt(core.spot(a, HYPE_TOKEN), 0.01e8, "HYPE sold down to a part of one lot");
        assertEq(core.refused(), 1);

        _step("A12 distribute");
        (uint256 s1, uint256 s2) = (v.balanceOf(w1), v.balanceOf(w2));
        (uint256 u1, uint256 u2) = (usdc.balanceOf(w1), usdc.balanceOf(w2));
        for (uint256 i; i < 5; i++) {
            vm.prank(w2);
            console.log("   distribute: holders paid", v.distribute(25));
            _next(2);
        }
        _show(v);
        (u1, u2) = (usdc.balanceOf(w1) - u1, usdc.balanceOf(w2) - u2);
        assertApproxEqRel(u1 * 1e18 / s1, u2 * 1e18 / s2, 1e13, "the same per share to both");
        assertLt(v.netAssets(), 0.7e6, "only HYPE dust left");
        assertEq(core.refused(), 1);
        _money();
    }

    /// @dev Pays every record left: once its closes have landed (the credit window) a call resolves it and pays it.
    function _payAll() internal {
        _next(11);
        for (uint256 i; i < v.nextWithdrawalId(); i++) {
            Withdrawal memory w = v.withdrawal(i);
            if (w.paidShares == w.shares) continue;
            vm.prank(w1);
            v.processWithdrawal(i, new uint32[](0));
            _next(1);
        }
        for (uint256 i; i < v.nextWithdrawalId(); i++) {
            assertTrue(_paid(v, i), "every record paid");
        }
    }

    /// @dev Resting order: a buy 0.7% under the oracle, a sell 0.7% over it.
    function _rest(uint32 asset, bool buy, uint256 usd, uint128 cloid) internal {
        uint64 px = _limit(asset, !buy);
        _gtc(v, asset, buy, px, _size(asset, usd), cloid);
    }

    function _stop() internal {
        uint32[] memory ca = new uint32[](2);
        uint64[] memory co = new uint64[](2);
        (ca[0], ca[1], co[0], co[1]) = (BTC, HYPE_SPOT, 0, 1);
        vm.prank(w1);
        v.triggerEmergency(0, _none(), ca, co);
    }

    /// @dev At constant prices: 220 USDC in, all of it accounted for.
    function _money() internal view {
        uint256 out =
            usdc.balanceOf(w1) + usdc.balanceOf(w2) + usdc.balanceOf(address(feeRouter)) + usdc.balanceOf(address(v));
        console.log(
            "   W1 %s W2 %s FeeRouter %s",
            _u(usdc.balanceOf(w1)),
            _u(usdc.balanceOf(w2)),
            _u(usdc.balanceOf(address(feeRouter)))
        );
        console.log("   Core trading fees", _u(uint256(core.feesPaid(address(v)))));
        console.log(
            "   HYPE spent on Core (1e-8) %s, left there %s",
            core.hypeSpent(address(v)),
            core.spot(address(v), HYPE_TOKEN)
        );
        // Gas HYPE that the stop sold comes back as USDC: at most 0.05 HYPE of it.
        (,,,,,, uint64 mark,,,) = core.perps(HYPE);
        assertGt(out, 219.5e6);
        assertLt(out, 220e6 + uint256(mark) * 100 / 20);
    }
}

/// @notice Vault B of the plan: Agent mode, two API keys in turn.
contract RehearsalB is RehearsalBase {
    uint32 internal constant SPOT_DEX = type(uint32).max;
    OpenVault internal v;

    function test_B() public {
        _run();
    }

    function test_B_pricesDown40() public {
        _prices(6000);
        _run();
    }

    function test_B_pricesUp100() public {
        _prices(20_000);
        _run();
    }

    function _run() internal {
        _step("B1 create: seed 100, key K1, 0.05 HYPE; activate");
        v = _create(TradingMode.Agent, _none(), k1, 0.05 ether);
        address a = address(v);
        _next(1);
        v.activate();
        _next(1);
        _show(v);
        assertEq(v.sharePrice(), 1e18, "nothing taken from the seed");
        _next(15);

        _step("B2 K1: leverage 1x, long HYPE perp 85 USD");
        core.apiLeverage(k1, a, HYPE, 1);
        assertTrue(core.apiOrder(k1, a, HYPE, true, _limit(HYPE, true), _size(HYPE, 85e6), 3, false));
        _next(1);
        _show(v);
        assertLt(core.free(a, 0), 20e6);

        _step("B3 W1 withdraws 40 with less than that free");
        uint256 w1Before = usdc.balanceOf(w1);
        uint256 s = _sharesFor(v, 40e6);
        vm.prank(w1);
        uint256 id = v.withdraw(s, 0, _list(HYPE));
        _wd(v, id);
        uint256 calls;
        while (!_paid(v, id) && calls < 5) {
            _next(11);
            vm.prank(w2);
            v.processWithdrawal(id, _list(HYPE));
            calls++;
        }
        console.log("   processWithdrawal calls until paid", calls);
        // Less the fixed closing charge on its share of the position.
        assertApproxEqAbs(usdc.balanceOf(w1) - w1Before, 40e6, 1e6);
        assertLt(usdc.balanceOf(w1) - w1Before, 40e6);
        assertEq(core.refused(), 0);
        _show(v);

        _step("B4 K2 replaces K1");
        vm.prank(w1);
        v.setAgent(k2);
        _next(1);
        assertFalse(core.apiOrder(k1, a, HYPE, false, _limit(HYPE, false), _size(HYPE, 12e6), 3, true));
        assertTrue(core.apiOrder(k2, a, HYPE, false, _limit(HYPE, false), _size(HYPE, 25e6), 3, true));
        _next(1);
        _show(v);
        uint256 price = v.sharePrice();

        _step("B6 K2 switches the account to unified; recover(5)");
        core.apiMode(k2, a, 2);
        _next(1);
        assertEq(v.sharePrice(), price, "the NAV does not count anything twice");
        vm.prank(w2);
        v.recover(5, "");
        _next(1);
        _show(v);
        assertEq(v.sharePrice(), price);
        assertFalse(v.emergency());

        _step("B7 K2 moves 12 USDC to dex 1, not tracked; recover(1)");
        core.apiMove(k2, a, SPOT_DEX, 1, 12e6);
        _next(1);
        _show(v);
        assertLt(v.sharePrice(), price * 81 / 100, "the NAV loses the hidden 12 USDC");
        vm.prank(w2);
        v.recover(1, abi.encode(uint32(1)));
        _next(1);
        assertApproxEqRel(v.sharePrice(), price, 1e12, "and gets them back");
        assertFalse(v.emergency());

        _step("B8 K2 lends 10 USDC; recover(4) stops the vault");
        core.apiSupply(k2, a, 10e6);
        _next(1);
        _show(v);
        assertLt(v.sharePrice(), price * 85 / 100);
        vm.prank(w2);
        v.recover(4, "");
        assertTrue(v.emergency(), "stopped");
        _next(1);
        assertApproxEqRel(v.sharePrice(), price, 1e12);
        assertFalse(core.apiOrder(k2, a, HYPE, false, _limit(HYPE, false), _size(HYPE, 12e6), 3, true), "key revoked");

        _step("B9 emergencyClose, distribute");
        vm.prank(w2);
        v.emergencyClose(_list(HYPE));
        _next(1);
        assertEq(core.szi(a, HYPE), 0);
        for (uint256 i; i < 3; i++) {
            vm.prank(w2);
            console.log("   distribute: holders paid", v.distribute(25));
            _next(2);
        }
        _show(v);
        console.log("   W1 %s W2 %s", _u(usdc.balanceOf(w1)), _u(usdc.balanceOf(w2)));
        console.log("   Core trading fees", _u(uint256(core.feesPaid(a))));
        console.log("   HYPE left on Core (1e-8)", core.spot(a, HYPE_TOKEN));
        assertApproxEqAbs(usdc.balanceOf(w1), 110e6, 0.2e6);
        assertEq(core.refused(), 2, "only the two orders of dead keys");
    }
}

/// @notice Part C: a deposit into one of Hyperliquid's own vaults through the depositor's VaultAccount. The exit
///         takes three calls: HyperCore runs a vault transfer 4 s after the block, later than every other action.
contract RehearsalC is RehearsalBase {
    address internal target = makeAddr("some Hyperliquid vault");
    VaultAccount internal acc;

    function test_C() public {
        vm.startPrank(w1);
        accounts.setGasPerAccount(0.03 ether);
        (bool ok,) = address(accounts).call{value: 0.03 ether}("");
        vm.stopPrank();
        assertTrue(ok);
        _deposit(20e6);
        (uint64 equity,,) = _at("C1");
        assertEq(equity, 19.998e6);
        assertEq(_takeOut(10e6), 10e6, "C2");
        assertEq(_takeOut(0), 9.998e6, "C3");
        assertEq(usdc.balanceOf(w2), 109.998e6);
    }

    /// @dev An account that got no HYPE pays 1 USDC for its first transfer out and cannot send its last USDC.
    function test_C_noHypeOnCore_collectWaitsForFundCoreGas() public {
        _deposit(20e6);
        assertEq(_takeOut(0), 0, "nothing left to pay the transfer fee from");
        acc.fundCoreGas{value: 0.02 ether}();
        _next(1);
        assertEq(_collect(), 19.998e6);
    }

    function _deposit(uint256 usd) internal {
        core.setVaultPx(target, 1e6);
        vm.startPrank(w2);
        usdc.approve(address(accounts), usd);
        acc = VaultAccount(payable(accounts.deposit(target, usd)));
        vm.stopPrank();
        _next(1);
        acc.investPending();
        _next(10);
        vm.warp(block.timestamp + 1 days + 60);
    }

    function _takeOut(uint64 usd) internal returns (uint256) {
        vm.prank(w2);
        acc.withdraw(target, usd);
        _next(6);
        _at("withdrawn from the vault");
        return _collect();
    }

    function _collect() internal returns (uint256 paid) {
        vm.prank(w2);
        acc.collect();
        _next(1);
        _at("collected");
        paid = usdc.balanceOf(w2);
        if (usdc.balanceOf(address(acc)) > 0) acc.claim();
        paid = usdc.balanceOf(w2) - paid;
    }

    function _at(string memory s) internal view returns (uint64 equity, uint64 onCore, uint256 claimable) {
        (equity,, onCore, claimable) = acc.position(target);
        console.log(
            string.concat(
                "   ",
                s,
                ": equity ",
                _u(uint256(equity)),
                ", on Core ",
                _u(uint256(onCore)),
                ", to claim ",
                _u(claimable)
            )
        );
    }
}

/// @notice The incident table of the plan: what it tells to do works.
contract RehearsalIncidents is RehearsalBase {
    OpenVault internal v;

    /// @dev A vault without HYPE (the owner set minCoreGas to 0): the first payout costs it 1 USDC, and once everything is
    ///      to be sent there is nothing to pay the transfer from, so HyperCore refuses it until someone sends HYPE.
    function test_noHypeOnCore_payoutWaitsForFundCoreGas() public {
        vm.prank(w1);
        factory.setMinCoreGas(0);
        v = _create(TradingMode.Strict, _list(HYPE), address(0), 0);
        _next(15);
        vm.prank(w1);
        v.start();
        vm.prank(w2);
        v.deposit(100e6, MAX);
        _next(15);
        uint256 price = v.sharePrice();
        uint256 s = _sharesFor(v, 20e6);
        vm.prank(w2);
        uint256 id = v.withdraw(s, 0, _none());
        _next(1);
        v.processWithdrawal(id, new uint32[](0));
        assertTrue(_paid(v, id));
        console.log("   price before %s, after the first payout %s", _u(price / 1e12), _u(v.sharePrice() / 1e12));
        // The fee fell between the request and the payment: the leaver bears their fifth of it (paid at the lower
        // price, review 14 R14-4), the rest is the stayers'.
        assertLt(v.sharePrice(), price - 0.004e18, "1 USD of the new-account fee");
        assertLt(v.withdrawal(id).paidAssets, 20e6 - 0.1e6, "the leaver's part of it");

        vm.prank(w1);
        v.triggerEmergency(0, _none(), _none(), new uint64[](0));
        // The leaver's part of the fee stayed on HyperEVM: the first call distributes that; the rest is on HyperCore,
        // which refuses the transfer without HYPE.
        _next(1);
        assertEq(v.distribute(25), 2, "the leftover of the capped payout, a round of its own");
        for (uint256 i; i < 3; i++) {
            _next(1);
            assertEq(v.distribute(25), 0, "refused whole every time");
        }
        vm.prank(w2);
        v.fundCoreGas{value: 0.02 ether}();
        uint256 paid;
        for (uint256 i; i < 3; i++) {
            _next(1);
            paid += v.distribute(25);
        }
        assertEq(paid, 2, "both holders paid");
    }

    /// @dev Closes that fill only in part: the next round closes what is missing once the last round's closing cost is
    ///      measured (`coreCreditBlocks`, 10 blocks, after its call) and 30 s have passed.
    function test_partialFill_processAgainAfter30s() public {
        v = _create(TradingMode.Strict, _six(), address(0), 0.05 ether);
        _next(15);
        vm.prank(w1);
        v.start();
        vm.prank(w2);
        v.deposit(100e6, MAX);
        _next(15);
        // Enough notional at 10x that a full exit needs the margin its closes free.
        for (uint256 i; i < 5; i++) {
            _open(v, HYPE, false, 95e6);
            _next(1);
        }
        _next(15);
        _show(v);
        core.setDepth(HYPE, 10);
        uint256 s = v.balanceOf(w2);
        vm.prank(w2);
        uint256 id = v.withdraw(s, 0, _none());
        _next(1);
        _show(v);
        core.setDepth(HYPE, type(uint64).max);
        uint256 calls;
        while (!_paid(v, id) && calls < 6) {
            vm.warp(block.timestamp + 31);
            v.processWithdrawal(id, new uint32[](0));
            _next(11);
            v.processWithdrawal(id, new uint32[](0));
            calls++;
        }
        _wd(v, id);
        console.log("   rounds of 31 s", calls);
        assertTrue(_paid(v, id));
    }
}
