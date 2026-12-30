// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 11, R11-3: a deposit of the minimum (10 USDC) is sent to HyperCore at once and counts as in flight
///         until the account shows it: both the HyperCore value and the main dex's account value must be up by ALL of
///         it (`_inFlight`). Any loss in the window (a mark tick against a position worth more than 10 USD of PnL)
///         keeps it unseen until `pendingToCoreUntil` (10 blocks), and every pricing call reverts `NotReady`
///         meanwhile: `withdraw`, `deposit` and, in a strict vault, `placeOrder` reduce-only included (`_settled`).
///         `_deployIdle` sends again the moment the window ends, so a griefer depositing 10 USDC every 10 blocks in a
///         falling market keeps the leader from closing positions nine blocks in ten (R3-R5 said "every pricing call
///         waits meanwhile"; the cost of making it wait is what this shows: 10 USDC, recoverable, per 10 blocks).
contract R11_InFlightGriefTest is VaultTestBase {
    uint64 internal constant PX = 25e8;
    address internal griefer = makeAddr("griefer");
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        VaultParams memory p = _params(TradingMode.Strict);
        p.performanceFeeBps = 0;
        vault = _createVault(p);
        _deposit(vault, bob, 10_000e6);
        _fund(griefer, 1000e6);
        _approveVault(vault, griefer);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 5);
        // 1,200 HYPE long at 25: 30,000 USD, 2.7x of the 11,000 USDC vault.
        _openLong(vault, HYPE_PERP, HYPE_ORACLE_RAW, 26e8, 1200e8);
        _nextBlocks(_creditBlocks() + 1);
        assertEq(PrecompileLib.position(address(vault), HYPE_PERP).szi, 120_000);
    }

    /// The leader's reduce-only IOC, within the band: the one order a leader sends to cut a loss.
    function _leaderTriesToClose(uint64 rawPx) internal returns (bool ok, bytes memory err) {
        uint64 limit = uint64(rawPx) * 1e4 * 99 / 100; // 1% under the oracle (the band), as 1e8 x price
        vm.prank(leader);
        (ok, err) = address(vault)
            .call(abi.encodeCall(OpenVault.placeOrder, (HYPE_PERP, false, limit, 100e8, true, uint8(3), uint128(0))));
    }

    function test_R11_3_tenUsdcDepositEveryTenBlocks_inAFallingMarket_blocksTheLeadersCloses() public {
        uint64 px = HYPE_ORACLE_RAW;
        uint256 blocked;
        uint256 total;
        uint256 cycles = 3;
        for (uint256 c = 0; c < cycles; c++) {
            // The griefer's 10 USDC (the minimum) goes to HyperCore in the same call.
            vm.prank(griefer);
            vault.deposit(10e6, type(uint256).max);
            assertEq(vault.pendingToCore(), 10e6, "sent at once");
            uint256 until = vault.pendingToCoreUntil();
            // The market drifts down 0.1% a block (30 USD of PnL a block on 30,000 USD, more than the 10 USDC credit):
            // the account never shows the deposit "landed" by the whole-amount rule.
            for (uint256 b = 1; b < 10; b++) {
                px = px - px / 1000;
                _mockOraclePx(HYPE_PERP, px);
                CoreSimulatorLib.setMarkPx(HYPE_PERP, px);
                _nextBlocks(1);
                total++;
                (bool ok, bytes memory err) = _leaderTriesToClose(px);
                if (!ok) {
                    assertEq(bytes4(err), IOpenVault.NotReady.selector, "blocked by the unseen credit");
                    blocked++;
                } else {
                    emit log_named_uint("leader's close went through at block offset", b);
                }
                // The same for a depositor who wants out.
                vm.prank(bob);
                vm.expectRevert(abi.encodeWithSelector(IOpenVault.NotReady.selector, until));
                vault.withdraw(1e18, 0, 200, new uint32[](0));
            }
            // Block 10: the window ends; the leader could trade in this one block; the griefer deposits again.
            _nextBlocks(1);
            total++;
            assertEq(block.number, until);
        }
        emit log_named_uint("blocks", total);
        emit log_named_uint("blocks in which the leader could not send a reduce-only order", blocked);
        emit log_named_uint("griefer's capital (6 dec, all of it still their shares)", cycles * 10e6);
        emit log_named_uint("HYPE price now (raw)", px);
        assertEq(blocked, cycles * 9, "nine blocks in ten");
        assertEq(PrecompileLib.position(address(vault), HYPE_PERP).szi, 120_000, "nothing of the position was closed");
    }
}
