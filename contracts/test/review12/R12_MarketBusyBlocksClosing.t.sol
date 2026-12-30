// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 12, R12-1: `OpenVaultOps.placeOrder` runs `_requireMarketFree` for every perp order, the leader's
///         reduce-only ones included (`if (perp) _requireMarketFree(asset)`), so `MarketBusy` blocks the one order a
///         leader sends to cut a loss. A withdrawal's round keeps the market busy from its send until someone
///         resolves it (`coreCreditBlocks` + 1 blocks later at the earliest), and the depositor's next `withdraw`
///         resolves the old round and sends the new one in the same call, so there is no block in which the market
///         is free. R11-3 said closing must never be blocked; R11-5's doc says "a few blocks; other markets are
///         free". Setup: leader 1,000 + Bob 10,000 + griefer 2,000; the leader is long 1,200 HYPE at 25 (30,000 USD,
///         2.3x) at 5x.
contract R12_MarketBusyBlocksClosingTest is VaultTestBase {
    address internal griefer = makeAddr("griefer");
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        VaultParams memory p = _params(TradingMode.Strict);
        p.performanceFeeBps = 0;
        vault = _createVault(p);
        _deposit(vault, bob, 10_000e6);
        _fund(griefer, 2000e6);
        _approveVault(vault, griefer);
        _deposit(vault, griefer, 2000e6);
        _setPx(HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 5);
        _openLong(vault, HYPE_PERP, HYPE_ORACLE_RAW, 26e8, 1200e8);
        _nextBlocks(_creditBlocks() + 1);
        assertEq(_szi(), 120_000, "1,200 HYPE long");
    }

    function _szi() internal view returns (int64) {
        return PrecompileLib.position(address(vault), HYPE_PERP).szi;
    }

    function _setPx(uint64 raw) internal {
        _mockOraclePx(HYPE_PERP, raw);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, raw);
    }

    function _value(address who) internal view returns (uint256) {
        int256 nav = vault.netAssets();
        return nav <= 0 ? 0 : vault.balanceOf(who) * uint256(nav) / vault.totalSupply();
    }

    /// The leader's reduce-only IOC at 0.5% under the oracle (inside the 1% band): the order that cuts a loss.
    function _leaderTriesToClose(uint64 rawPx) internal returns (bool ok, bytes memory err) {
        uint64 limit = uint64(rawPx) * 1e4 * 995 / 1000;
        vm.prank(leader);
        (ok, err) = address(vault)
            .call(abi.encodeCall(OpenVault.placeOrder, (HYPE_PERP, false, limit, 100e8, true, uint8(3), uint128(0))));
    }

    function _isBusy(bytes memory err) internal pure returns (bool) {
        return err.length == 36 && bytes4(err) == IOpenVault.MarketBusy.selector;
    }

    /// A steady market: the griefer's 15-share withdrawals (about 15 USDC, slice 35 USD) fill and are paid; each
    /// one keeps HYPE busy for the whole window, and the next request is sent in the call that resolves the last, so
    /// the leader's reduce-only order is refused in every block of 5 cycles (55 blocks). Cost to the griefer: the
    /// fixed closing charge, 25 bps of a 35 USD slice, under 0.1 USDC a cycle.
    function test_R12_1_depositorKeepsMarketBusyBackToBack_leaderCannotReduceInAnyBlock() public {
        uint256 cycles = 5;
        uint256 window = _creditBlocks() + 1;
        uint256 total;
        uint256 blocked;
        uint256 grossSum;
        uint256 paidSum;
        uint256 usdcBefore = usdc.balanceOf(griefer);
        for (uint256 c = 0; c < cycles; c++) {
            (, uint256 exitPx) = vault.quotePrices();
            grossSum += 15e18 * exitPx / 1e30;
            vm.prank(griefer);
            uint256 id = vault.withdraw(15e18, 0, 10, new uint32[](0));
            assertEq(vault.withdrawal(id).sentBlock, block.number, "the round went out in the request");
            for (uint256 b = 0; b < window; b++) {
                _nextBlocks(1);
                total++;
                (bool ok, bytes memory err) = _leaderTriesToClose(HYPE_ORACLE_RAW);
                assertFalse(ok, "the leader's reduce-only order is refused");
                if (_isBusy(err)) blocked++;
            }
            // Resolvable now (block > sentBlock + coreCreditBlocks): the griefer's next request resolves it and sends
            // its own round in the same call, so the market never has a free block.
        }
        // The last round: anyone resolves it, and the leader can trade again.
        _nextBlocks(1);
        vm.prank(keeper);
        vault.processWithdrawal(cycles - 1);
        for (uint256 i = 0; i < cycles; i++) {
            paidSum += vault.withdrawal(i).assets;
            assertTrue(vault.withdrawal(i).paid, "each filled and was paid");
        }
        (bool okNow,) = _leaderTriesToClose(HYPE_ORACLE_RAW);
        assertTrue(okNow, "free once nobody keeps it busy");

        assertEq(blocked, total, "MarketBusy in every one of the blocks");
        assertEq(total, cycles * window, "55 blocks for 5 cycles");
        uint256 charge = grossSum - paidSum;
        emit log_named_uint("blocks the leader could not reduce", blocked);
        emit log_named_uint("griefer's total closing charge (USDC, 6 dec)", charge);
        emit log_named_uint("griefer USDC received", usdc.balanceOf(griefer) - usdcBefore);
        assertLt(charge, 5e5, "under 0.5 USDC for 55 blocks of blocked closing");
        assertLt(uint64(_szi()), 120_000, "the griefer's slices closed");
        assertGt(uint64(_szi()), 119_000, "and nothing else: the leader could not sell");
    }

    /// A falling market (0.2% a block, the case the leader must cut): the griefer's sells at ref - 10 bps never fill,
    /// so each withdrawal is cancelled uncharged (shares back) and the griefing costs nothing but gas; the market is
    /// busy in every block all the same, and Bob carries the position's whole fall.
    function test_R12_1_fallingMarket_griefingIsFree_leaderBlockedWhileStayersCarryTheFall() public {
        uint256 cycles = 5;
        uint256 window = _creditBlocks() + 1;
        uint64 px = HYPE_ORACLE_RAW;
        uint256 total;
        uint256 blocked;
        uint256 bobBefore = _value(bob);
        uint256 grieferShares = vault.balanceOf(griefer);
        uint256 grieferUsdc = usdc.balanceOf(griefer);
        for (uint256 c = 0; c < cycles; c++) {
            vm.prank(griefer);
            vault.withdraw(15e18, 0, 10, new uint32[](0));
            for (uint256 b = 0; b < window; b++) {
                px = px - px * 2 / 1000;
                _setPx(px);
                _nextBlocks(1);
                total++;
                (bool ok, bytes memory err) = _leaderTriesToClose(px);
                assertFalse(ok, "refused");
                if (_isBusy(err)) blocked++;
            }
        }
        _nextBlocks(1);
        vm.prank(keeper);
        vault.processWithdrawal(cycles - 1);
        assertEq(blocked, total, "MarketBusy in every block of a 10% fall");
        assertEq(_szi(), 120_000, "nothing closed: the griefer's sells never filled, the leader could not sell");
        assertEq(vault.balanceOf(griefer), grieferShares, "every withdrawal cancelled: all shares back");
        assertEq(usdc.balanceOf(griefer), grieferUsdc, "nothing paid, nothing charged");
        uint256 bobAfter = _value(bob);
        emit log_named_uint("Bob before", bobBefore);
        emit log_named_uint("Bob after", bobAfter);
        // 30,000 USD long falling about 10.4% is about 3,100 USD on a 13,000 USDC vault, of which Bob holds 10/13.
        // (The simulator books unrealised PnL over the leverage, `_previewAccountMarginSummary`: at 5x it shows a
        // fifth of it, about 480 USDC for Bob. HyperCore books all of it.)
        assertGt(bobBefore - bobAfter, 400e6, "Bob lost what the leader could not cut (the simulator's fifth)");
    }
}
