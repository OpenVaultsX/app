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

    /// The leader's reduce-only IOC at 0.5% under the oracle (inside the 1% band): the order that cuts a loss. (10
    /// HYPE a block: the stock simulator does not clamp a reduce-only order to the position, so the 55 sells of a
    /// test must stay under the 1,200 held.)
    function _leaderTriesToClose(uint64 rawPx) internal returns (bool ok, bytes memory err) {
        uint64 limit = uint64(rawPx) * 1e4 * 995 / 1000;
        vm.prank(leader);
        (ok, err) = address(vault)
            .call(abi.encodeCall(OpenVault.placeOrder, (HYPE_PERP, false, limit, 10e8, true, uint8(3), uint128(0))));
    }

    /// FIXED (review 12): the leader is never refused. The griefer's back-to-back rounds mark HYPE as touched by the
    /// leader's sales, so each resolves from the band alone: a steady market reads them as filled and they are
    /// paid; the leader's reduce-only orders go through in every block and cut the position.
    function test_fixed_R12_1_leaderReducesInEveryBlock_steadyMarket_griefersRoundsPaidByTheBand() public {
        uint256 cycles = 5;
        uint256 window = _creditBlocks() + 1;
        uint256 total;
        uint256 passed;
        for (uint256 c = 0; c < cycles; c++) {
            vm.prank(griefer);
            uint256 id = vault.withdraw(15e18, 0, 10, new uint32[](0));
            assertEq(vault.withdrawal(id).sentBlock, block.number, "the round went out in the request");
            for (uint256 b = 0; b < window; b++) {
                _nextBlocks(1);
                total++;
                (bool ok,) = _leaderTriesToClose(HYPE_ORACLE_RAW);
                if (ok) passed++;
            }
        }
        _nextBlocks(1);
        vm.prank(keeper);
        vault.processWithdrawal(cycles - 1);
        for (uint256 i = 0; i < cycles; i++) {
            assertTrue(vault.withdrawal(i).paid, "each read as filled (the band holds) and paid");
        }
        assertEq(passed, total, "the leader's reduce-only order went through in every block");
        assertLt(_szi(), int64(119_000), "the leader cut the position");
    }

    /// FIXED: a falling market, the case the leader must cut: the leader sells in every block (recorded on the
    /// griefer's rounds), the griefer's sells at ref - 10 bps never fill and the band at the resolution says so:
    /// cancelled uncharged, shares back; the position is cut by the leader, not left to the stayers.
    function test_fixed_R12_1_fallingMarket_leaderCuts_griefersRoundsCancelledByTheBand() public {
        uint256 cycles = 5;
        uint256 window = _creditBlocks() + 1;
        uint64 px = HYPE_ORACLE_RAW;
        uint256 total;
        uint256 passed;
        uint256 grieferShares = vault.balanceOf(griefer);
        for (uint256 c = 0; c < cycles; c++) {
            vm.prank(griefer);
            vault.withdraw(15e18, 0, 10, new uint32[](0));
            for (uint256 b = 0; b < window; b++) {
                px = px - px * 2 / 1000;
                _setPx(px);
                _nextBlocks(1);
                total++;
                (bool ok,) = _leaderTriesToClose(px);
                if (ok) passed++;
            }
        }
        _nextBlocks(1);
        vm.prank(keeper);
        vault.processWithdrawal(cycles - 1);
        assertEq(passed, total, "the leader could sell in every block");
        assertLt(_szi(), int64(120_000), "the position was cut");
        for (uint256 i = 0; i < cycles; i++) {
            assertTrue(vault.withdrawal(i).resolved && vault.withdrawal(i).assets == 0, "cancelled: out of band");
        }
        assertEq(vault.balanceOf(griefer), grieferShares, "every withdrawal cancelled: all shares back");
    }
}
