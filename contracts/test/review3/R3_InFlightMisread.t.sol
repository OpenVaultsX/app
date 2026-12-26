// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 3, finding R3-2 (fixed; found by the bounded deep campaign as "conservation in a call | kind 8"): a
///         USDC deposit sent to HyperCore counted as in flight only while the HyperCore value was below the value
///         before the send plus half the deposit. Anything else that lifted the HyperCore value by half the deposit
///         before the credit showed (a `reactivate` of a listed token held off the list, which anyone may call; a USDC
///         or token gift; a leader's `trackSpot`) made the vault read the deposit as landed, lifting the `NotReady`
///         guard while the NAV missed it. Now a deposit counts as landed only once both the HyperCore value and the
///         main perp dex's account value (where the credit lands) have risen by all of it, and nothing may add to the
///         lists the NAV reads meanwhile (`reactivate`, `recover`, `trackSpot`, `addPerpDex`, `trackCoreVault` revert
///         `NotReady`). The PoCs are now `test_fixed_*` regressions.
contract R3InFlightMisreadTest is VaultTestBase {
    uint64 internal constant HYPE_SPOT = 107;
    uint64 internal constant HYPE_TOKEN = 150;
    uint32 internal constant HYPE_SPOT_ASSET = 10_107;
    address internal mallory = makeAddr("mallory");

    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), 25e6);
        _allowSpot(HYPE_SPOT);
        VaultParams memory params = _params(TradingMode.Strict);
        uint32[] memory markets = new uint32[](2);
        (markets[0], markets[1]) = (HYPE_PERP, HYPE_SPOT_ASSET);
        params.markets = markets;
        vault = _createVault(params);
        _deposit(vault, alice, 20_000e6);
        _fund(mallory, 1_000_000e6);
        _approveVault(vault, mallory);
    }

    /// @dev Bob deposits 10,000 USDC; its credit misses the next block (the CoreDepositWallet queue is not flushed).
    function _bobsDepositInFlight() internal returns (uint256 navWithBob) {
        vm.prank(bob);
        vault.deposit(10_000e6, type(uint256).max);
        assertEq(vault.pendingToCore(), 10_000e6, "sent to HyperCore");
        CoreSimulatorLib.nextBlock(); // a block passes, the credit has not landed
        navWithBob = uint256(vault.netAssets());
        // The guard: while a credit is unseen in a later block, deposits and withdrawals wait.
        _depositWaits();
    }

    function _depositWaits() internal {
        vm.prank(mallory);
        vm.expectPartialRevert(IOpenVault.NotReady.selector);
        vault.deposit(1000e6, type(uint256).max);
    }

    /// @notice Was the PoC: a listed token worth 6,000 USD sits on the account off the tracked list; in the block after
    ///         Bob's deposit Mallory called `reactivate` and deposited 50,000 USDC at a NAV without Bob's 10,000. Now
    ///         `reactivate` waits while the deposit is unseen; once the credit lands it brings the token back, and
    ///         Mallory's deposit is priced with Bob's money and the token in the NAV: she gains nothing.
    function test_fixed_R3_2_reactivateWaitsWhileADepositIsUnseen() public {
        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, 240e8); // 240 tokens x 25 = 6,000 USD
        _nextBlocks(1);
        uint256 navWithBob = _bobsDepositInFlight();

        vm.prank(mallory);
        vm.expectPartialRevert(IOpenVault.NotReady.selector);
        vault.reactivate(HYPE_SPOT_ASSET);
        assertEq(uint256(vault.netAssets()), navWithBob, "the unseen deposit still counts");

        _nextBlocks(_creditBlocks() + 2); // the credit lands
        vm.prank(mallory);
        vault.reactivate(HYPE_SPOT_ASSET);
        assertApproxEqAbs(uint256(vault.netAssets()), navWithBob + 6000e6, 1e6, "Bob's deposit and the token");

        vm.prank(mallory);
        uint256 shares = vault.deposit(50_000e6, type(uint256).max);
        _nextBlocks(_creditBlocks() + 2);
        uint256 worth = shares * vault.sharePrice() / 1e30;
        assertLe(worth, 50_000e6, "no gain at the other holders' expense");
    }

    /// @notice Was the PoC: Mallory sent 5,000 USDC (half of Bob's deposit) to the vault's spot account and deposited
    ///         500,000 USDC in that block at a NAV without Bob's 10,000. Now the gift lifts neither reading by the
    ///         deposit: the NAV keeps counting Bob's deposit (plus the gift) and deposits keep waiting.
    function test_fixed_R3_2_usdcGiftDoesNotLiftTheGuard() public {
        uint256 navWithBob = _bobsDepositInFlight();
        uint64 spot = PrecompileLib.spotBalance(address(vault), 0).total;
        CoreSimulatorLib.forceSpotBalance(address(vault), 0, spot + 5000e8); // Mallory's 5,000 USDC gift
        assertEq(uint256(vault.netAssets()), navWithBob + 5000e6, "Bob's deposit still counted, and the gift");
        _depositWaits();
        // Even a gift of the whole deposit to spot (the HyperCore value up by all of it) does not: the perp dex the
        // credit lands on has not moved.
        CoreSimulatorLib.forceSpotBalance(address(vault), 0, spot + 10_000e8);
        assertEq(uint256(vault.netAssets()), navWithBob + 10_000e6, "still counted");
        _depositWaits();
    }

    /// @notice A move within the account (the leader's USDC from spot to the perp dex, as large as the deposit) lifts
    ///         the perp dex's value but not the HyperCore value: the deposit stays counted.
    function test_fixed_R3_2_moveWithinTheAccountDoesNotLiftTheGuard() public {
        vm.prank(leader);
        vault.moveUsdc(15_000e6, false); // perp -> spot, before the deposit
        _nextBlocks(_creditBlocks() + 2);
        uint256 navWithBob = _bobsDepositInFlight();
        vm.prank(leader);
        vault.moveUsdc(15_000e6, true); // spot -> perp while the credit is unseen
        CoreSimulatorLib.nextBlock();
        assertEq(uint256(vault.netAssets()), navWithBob, "the unseen deposit still counts");
        _depositWaits();
    }

    /// @notice Bound: USDC sent to the perp dex the credit lands on, all of the deposit, lifts both readings: the NAV
    ///         then counts the gift instead of the unseen deposit, so pricing shares without it pays the sender less
    ///         than the gift cost (a large deposit's share of the missing 10,000 is less than the 10,000 sent).
    function test_fixed_R3_2_giftOfTheWholeDepositCostsMoreThanItReturns() public {
        uint256 navWithBob = _bobsDepositInFlight();
        int64 perp = PrecompileLib.accountMarginSummary(0, address(vault)).accountValue;
        CoreSimulatorLib.forcePerpBalance(address(vault), uint64(perp) + 10_000e6);
        assertEq(uint256(vault.netAssets()), navWithBob, "the gift stands in for the unseen deposit");
        vm.prank(mallory);
        uint256 shares = vault.deposit(500_000e6, type(uint256).max);
        _nextBlocks(_creditBlocks() + 2);
        uint256 worth = shares * vault.sharePrice() / 1e30;
        emit log_named_uint("Mallory paid (deposit + gift)", 510_000e6);
        emit log_named_uint("Mallory's shares are worth", worth);
        assertLt(worth, 510_000e6, "a loss for the sender");
    }

    /// @notice The leader's list changes wait too while a deposit is unseen (and so does `recover`), as they would
    ///         add to what its landing is judged by; once it lands they go through.
    function test_fixed_R3_2_listChangesWaitWhileADepositIsUnseen() public {
        _bobsDepositInFlight();
        vm.startPrank(leader);
        vm.expectPartialRevert(IOpenVault.NotReady.selector);
        vault.trackSpot(HYPE_TOKEN, HYPE_SPOT);
        vm.expectPartialRevert(IOpenVault.NotReady.selector);
        vault.addPerpDex(0);
        vm.expectPartialRevert(IOpenVault.NotReady.selector);
        vault.trackCoreVault(address(0xC0FFEE));
        vm.stopPrank();
        vm.prank(mallory);
        vm.expectPartialRevert(IOpenVault.NotReady.selector);
        vault.recover(1, abi.encode(uint32(1)));

        _nextBlocks(_creditBlocks() + 2);
        vm.prank(leader);
        vault.trackSpot(HYPE_TOKEN, HYPE_SPOT);
        assertEq(_trackedSpots(vault).length, 1, "tracked once the deposit landed");
    }

    /// @notice Found by the bounded deep campaign after the fix: a deposit that landed exactly (the account up by all of
    ///         it) but was not settled yet read as unseen again once a `prune` took 5 USD of dust off the NAV, so the
    ///         NAV counted the 10,000 twice. `prune` (and a sized order, and a drawdown sighting) now settle a landed
    ///         deposit first.
    function test_fixed_R3_2_pruneAfterTheCreditLandedDoesNotCountItAgain() public {
        vm.prank(leader);
        vault.trackSpot(HYPE_TOKEN, HYPE_SPOT);
        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, 0.2e8); // 5 USD: dust
        _nextBlocks(_pruneBlocks() + 1);
        vm.prank(bob);
        vault.deposit(10_000e6, type(uint256).max);
        _nextBlocks(1); // the credit lands; nothing settles it yet
        uint256 nav = uint256(vault.netAssets());
        assertEq(vault.pendingToCore(), 10_000e6, "not settled yet");
        vm.prank(mallory);
        vault.prune(HYPE_SPOT_ASSET);
        assertEq(vault.pendingToCore(), 0, "settled by the prune");
        assertApproxEqAbs(uint256(vault.netAssets()), nav - 5e6, 1e6, "only the dust left the NAV");
    }

    /// @notice R5 kept coherent: a loss in the window (here the leader's long falls) keeps the deposit counted after
    ///         it landed, until `pendingToCoreUntil`; deposits wait meanwhile, then the deposit is taken as landed.
    function test_fixed_R3_2_lossInTheWindowDelaysTheReadingUntilTheWindowEnds() public {
        _openHypeLong(vault, 400e8); // 10,000 USD long
        _nextBlocks(_creditBlocks() + 2);
        vm.prank(bob);
        vault.deposit(10_000e6, type(uint256).max);
        uint256 until = vault.pendingToCoreUntil();
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW * 99 / 100);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW * 99 / 100); // -100 USD
        _nextBlocks(1); // the credit lands with the loss
        _depositWaits();
        while (block.number < until) _nextBlocks(1);
        vm.prank(mallory);
        vault.deposit(1000e6, type(uint256).max);
        assertEq(vault.pendingToCore(), 1000e6, "Bob's taken as landed; Mallory's own in flight");
    }
}
