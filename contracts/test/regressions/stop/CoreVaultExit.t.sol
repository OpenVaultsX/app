// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../../src/OpenVault.sol";
import {IOpenVault} from "../../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../../utils/VaultTestBase.sol";

/// @notice Review 10, finding 2: a stopped vault with money in a Hyperliquid vault (HLP or another) pays nobody.
///         `CoreOrders._exitVault` asks for the whole equity read at the block (`num / den` = 1), and HyperCore runs a
///         vault transfer about 4 s after the block (knowledge V7) and refuses one above the equity of that moment
///         ("Insufficient vault equity for withdrawal") or one that leaves between nothing and $5 (V6): with the
///         vault's equity moving every second, an exact exit is refused nearly every time (12 of 12 on mainnet, V7).
///         `distribute` then reverts `PositionsOpen` while the equity is 10 USD or more, and every `emergencyClose`
///         step asks for the exact equity again.
///
///         The simulator runs vault transfers late (LateCoreWriter) and refuses one above the equity of the
///         moment; it does not model the "$5 remainder" rule, so the drift here is always down. On mainnet both
///         directions are refused, so the real case is worse than this one.
contract CoreVaultExitRegressionTest is VaultTestBase {
    address internal constant HLP = address(0xdfc24b077bc1425AD1DEA75bCB6f8158E10Df303);

    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        VaultParams memory params = _params(TradingMode.Agent);
        params.performanceFeeBps = 0;
        vault = _createVault(params);
        _deposit(vault, alice, 10_000e6);
        vm.prank(leader);
        vault.trackCoreVault(HLP);
        // The API key put 5,000 USDC into HLP; the lock is over.
        uint64 perp = hyperCore.readPerpBalance(address(vault), 0);
        _setPerpBalance(vault, perp - 5000e6);
        CoreSimulatorLib.forceVaultEquity(address(vault), HLP, 5000e6, 1);
        _nextBlocks(2);
    }

    function _equity() internal view returns (uint64) {
        return PrecompileLib.userVaultEquity(address(vault), HLP).equity;
    }

    /// @dev The vault's equity drifts `bpsDown` down before the transfer sent this block runs (4 s later).
    function _driftBeforeTheTransferRuns(uint256 multiplier, uint256 bpsDown) internal returns (uint256) {
        multiplier = multiplier * (10_000 - bpsDown) / 10_000;
        hyperCore.setVaultMultiplier(HLP, multiplier);
        _nextBlocks(6);
        return multiplier;
    }

    /// Before the fix (R10-2): the stop asked for the exact 5,000 equity; after a 1 bp drift the transfer was
    /// refused, 4,999.5 stayed in HLP, `distribute` reverted `PositionsOpen`, and three later steps were refused the
    /// same way (4,998 left after four tries, 5,999 free USDC unpaid meanwhile). Fixed: an exit leaves 0.1%, at
    /// least 6 USDC, so it runs however the equity drifted; what stays is under the exchange minimum.
    function test_fixed_finding2_exitLeavesSixUsdc_runsDespiteTheDrift_distributionStarts() public {
        assertApproxEqAbs(uint256(vault.netAssets()), 11_000e6, 2e6, "the HLP equity is in the NAV");
        _stop(vault);
        _driftBeforeTheTransferRuns(1e18, 1);
        uint64 equity = _equity();
        emit log_named_decimal_uint("HLP equity after the stop's exit (USDC)", equity, 6);
        assertLt(equity, 7e6, "the exit ran: about 6 USDC left");
        assertLt(equity, vault.DUST_USD(), "under the exchange minimum: dust");

        _nextBlocks(_creditBlocks() + 1);
        vm.prank(keeper);
        vault.distribute(10); // asks HyperCore for the USDC
        _nextBlocks(2);
        vm.prank(keeper);
        vault.distribute(10);
        assertGt(vault.paidPerShare(), 0, "round 1 started");
    }

    /// A large equity: 0.1% of 100,000 is 100, over the minimum, so the next step (a minute later) exits again and
    /// leaves 6.
    function test_fixed_finding2_largeEquity_twoStepsToDust() public {
        _setPerpBalance(vault, 1000e6);
        CoreSimulatorLib.forceVaultEquity(address(vault), HLP, 100_000e6, 1);
        _nextBlocks(2);
        uint256 multiplier = 1e18;
        _stop(vault);
        multiplier = _driftBeforeTheTransferRuns(multiplier, 1);
        // About 0.1% left (the simulator's multiplier bookkeeping takes a little more off); over the minimum.
        assertGt(_equity(), 50e6, "about 0.1% left after the first exit");
        assertLt(_equity(), 110e6);
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.PositionsOpen.selector);
        vault.distribute(10);
        vm.warp(block.timestamp + vault.EMERGENCY_STEP_DELAY());
        vm.prank(keeper);
        vault.emergencyClose(new uint32[](0));
        _driftBeforeTheTransferRuns(multiplier, 1);
        assertLt(_equity(), 7e6, "6 USDC left after the second");
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(keeper);
        vault.distribute(10);
        _nextBlocks(2);
        vm.prank(keeper);
        vault.distribute(10);
        assertGt(vault.paidPerShare(), 0, "round 1 started");
    }

    /// @dev Control: with the equity unchanged between the block and the transfer the exit runs as well.
    function test_control_equityUnchanged_exitRuns() public {
        _stop(vault);
        _nextBlocks(6);
        assertEq(_equity(), 6e6, "exit ran, 6 USDC left");
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(keeper);
        vault.distribute(10); // asks HyperCore for the USDC
        _nextBlocks(2);
        vm.prank(keeper);
        vault.distribute(10);
        assertGt(vault.paidPerShare(), 0, "round 1 started");
    }
}
