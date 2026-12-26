// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 3, L-1, I-3 and I-5 (fixed): during a closing-cost measurement the leader's `trackSpot` and
///         `addPerpDex` and anyone's prune of a HIP-3 dex wait (they changed the lists the measured USD and positions
///         are read from); a `distribute` call that settled holds or paid withdrawals no longer rolls them back while
///         positions still hold the first round; prune takes a token or a HIP-3 dex worth strictly less than 10 USD.
contract R3FixesTest is VaultTestBase {
    uint32 internal constant DEX = 1;
    uint32 internal constant DEX2 = 2;
    uint32 internal constant HIP3 = 110_000; // dex 1, perp index 10000
    uint32 internal constant HIP3_2 = 120_000; // dex 2
    uint64 internal constant HYPE_SPOT = 107;
    uint64 internal constant HYPE_TOKEN = 150;
    uint32 internal constant HYPE_SPOT_ASSET = 10_107;

    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        _mockDex(DEX, 0);
        _mockDex(DEX2, 0);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), 25e6);
        _allowSpot(HYPE_SPOT);
        vm.startPrank(owner);
        factory.setHip3Dex(DEX, true);
        factory.setHip3Dex(DEX2, true);
        vm.stopPrank();
        VaultParams memory params = _params(TradingMode.Strict);
        params.markets = new uint32[](4);
        (params.markets[0], params.markets[1], params.markets[2], params.markets[3]) =
        (HYPE_PERP, HIP3, HIP3_2, HYPE_SPOT_ASSET);
        vault = _createVault(params);
        _deposit(vault, alice, 20_000e6);
    }

    /// @dev The vault's account on HIP-3 dex `dex`: `usd` of USDC, no position.
    function _mockDex(uint32 dex, int64 usd) internal {
        vm.mockCall(
            HLConstants.ACCOUNT_MARGIN_SUMMARY_PRECOMPILE_ADDRESS,
            abi.encode(dex),
            abi.encode(PrecompileLib.AccountMarginSummary(usd, 0, 0, usd))
        );
    }

    /// @dev 5 USD on dex 1 (tracked), a HYPE long, then a quiet account: Alice's withdrawal takes the measurement and
    ///      sends its one-market round in the call.
    function _measuring() internal returns (uint256 id) {
        vm.prank(leader);
        vault.moveDexUsdc(DEX, 5e6, true);
        _mockDex(DEX, 5e6);
        _openHypeLong(vault, 100e8);
        _nextBlocks(_pruneBlocks() + 1);
        uint256 shares = vault.balanceOf(alice) / 4;
        vm.prank(alice);
        id = vault.withdraw(shares, 0, new uint32[](0));
        assertEq(vault.measuring(), id + 1, "Alice's round holds the measurement");
    }

    /// @notice L-1: while the measurement runs, the leader cannot add a token or a perp dex to the lists it reads, and
    ///         nobody can prune the HIP-3 dex (5 USD: dust, prunable otherwise); once it settles all three go through.
    function test_fixed_L1_listChangesWaitForTheMeasurement() public {
        uint256 id = _measuring();
        vm.startPrank(leader);
        vm.expectPartialRevert(IOpenVault.NotReady.selector);
        vault.trackSpot(HYPE_TOKEN, HYPE_SPOT);
        vm.expectPartialRevert(IOpenVault.NotReady.selector);
        vault.addPerpDex(DEX2);
        vm.stopPrank();
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.CannotPrune.selector);
        vault.prune(HIP3);
        assertEq(_perpDexes(vault).length, 2, "dex 1 still read");

        _nextBlocks(2);
        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));
        assertEq(vault.measuring(), 0, "settled");
        assertEq(vault.closeCost(id).held, 0);
        vm.prank(keeper);
        vault.prune(HIP3);
        assertEq(_perpDexes(vault).length, 1, "dex 1 pruned after the measurement");
        vm.startPrank(leader);
        vault.trackSpot(HYPE_TOKEN, HYPE_SPOT);
        vault.addPerpDex(DEX2);
        vm.stopPrank();
        assertEq(_perpDexes(vault).length, 2);
        assertEq(_trackedSpots(vault).length, 1);
    }

    /// @notice I-5: prune takes a token or a HIP-3 dex worth strictly less than 10 USD (the NatSpec's "less than"); at
    ///         exactly 10 USD it stays, and `reactivate` would take it back (at least 10 USD).
    function test_fixed_I5_pruneStrictlyBelowTenUsd() public {
        vm.prank(leader);
        vault.moveDexUsdc(DEX, 10e6, true);
        _mockDex(DEX, 10e6);
        vm.prank(leader);
        vault.trackSpot(HYPE_TOKEN, HYPE_SPOT);
        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, 0.4e8); // 0.4 x 25 = 10 USD
        _nextBlocks(_pruneBlocks() + 1);

        vm.startPrank(keeper);
        vm.expectRevert(IOpenVault.CannotPrune.selector);
        vault.prune(HYPE_SPOT_ASSET);
        vm.expectRevert(IOpenVault.CannotPrune.selector);
        vault.prune(HIP3);
        vm.stopPrank();

        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, 0.39e8);
        _mockDex(DEX, 9.99e6);
        _nextBlocks(1);
        vm.startPrank(keeper);
        vault.prune(HYPE_SPOT_ASSET);
        vault.prune(HIP3);
        vm.stopPrank();
        assertEq(_trackedSpots(vault).length, 0);
        assertEq(_perpDexes(vault).length, 1);
    }

    /// @notice I-3: before the first round, positions still open: a `distribute` call that settles a hold and pays the
    ///         withdrawals it can keeps that (returns 0); one with nothing to settle or pay still reverts
    ///         `PositionsOpen`.
    function test_fixed_I3_distributeKeepsItsSettlementsWhilePositionsAreOpen() public {
        _openHypeLong(vault, 400e8); // 10,000 USD long
        _nextBlocks(_creditBlocks() + 2);
        uint256 shares = vault.balanceOf(alice) / 4;
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        assertGt(vault.closeCost(id).held, 0, "a hold outstanding");
        _stop(vault);
        _nextBlocks(2);
        // A long the stop's closes have not taken yet (sent from the vault's account, as a late fill would land).
        _openHypeLong(vault, 400e8);
        assertGt(PrecompileLib.position(address(vault), HYPE_PERP).szi, 0, "a position still open");
        _nextBlocks(_creditBlocks() + 1);

        uint256 heldBefore = vault.totalHeld();
        vm.prank(keeper);
        uint256 paid = vault.distribute(10);
        assertEq(paid, 0);
        assertLt(vault.totalHeld(), heldBefore, "the hold settled and stays settled");

        vm.prank(keeper);
        vm.expectRevert(IOpenVault.PositionsOpen.selector);
        vault.distribute(10);
    }
}
