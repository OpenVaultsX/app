// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {CloseCost, TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Second review, the INFO items and the site's UX items: the hold view (`closeCost`, `measuring`), a strict
///         retry round from `processWithdrawal` with no market list, a paid withdrawal's round continued by anyone,
///         `closeFor` keeping another withdrawal's settlement, `reactivate` for a listed spot token, and token prunes
///         waiting for a measurement.
contract R2FixesTest is VaultTestBase {
    uint8 internal constant IOC = 3;
    uint64 internal constant HYPE_SPOT = 107;
    uint32 internal constant HYPE_SPOT_ASSET = 10_107;
    uint64 internal constant HYPE_TOKEN = 150;
    uint64 internal constant PENDING = type(uint64).max - 1;
    uint64 internal constant SENDING = type(uint64).max - 2;
    uint32 internal constant MANY = 30;

    address internal stranger = makeAddr("stranger");

    function setUp() public override {
        super.setUp();
        PrecompileLib.PerpAssetInfo memory info = PrecompileLib.PerpAssetInfo({
            coin: "TEST", marginTableId: 52, szDecimals: 2, maxLeverage: 10, onlyIsolated: false
        });
        for (uint32 i = 0; i < MANY; i++) {
            if (i > 0) hyperCore.registerPerpAssetInfo(HYPE_PERP + i, info);
            _mockOraclePx(HYPE_PERP + i, HYPE_ORACLE_RAW);
            CoreSimulatorLib.setMarkPx(HYPE_PERP + i, HYPE_ORACLE_RAW);
        }
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), 25e6);
        vm.prank(owner);
        factory.setSpotMarket(HYPE_SPOT, HYPE_PERP, true);
    }

    /// @dev Strict vault listing `perps` perps and the HYPE spot pair, Alice's 20,000, and `open` positions of 1,000
    ///      USD each at 5x; quiet afterwards, ten minutes into an hour.
    function _vault(uint32 perps, uint32 open, uint16 bufferBps) internal returns (OpenVault vault) {
        VaultParams memory p = _params(TradingMode.Strict);
        p.markets = new uint32[](perps + 1);
        for (uint32 i = 0; i < perps; i++) {
            p.markets[i] = HYPE_PERP + i;
        }
        p.markets[perps] = HYPE_SPOT_ASSET;
        p.performanceFeeBps = 0;
        p.maxDrawdownBps = 10_000;
        p.liquidityBufferBps = bufferBps;
        vault = _createVault(p);
        _deposit(vault, alice, 20_000e6);
        for (uint32 i = 0; i < open; i++) {
            _open(vault, HYPE_PERP + i, HYPE_ORACLE_RAW, 26e8, 40e8, true);
        }
        _quiet();
    }

    function _quiet() internal {
        _nextBlocks(_creditBlocks() + 2);
        vm.warp((block.timestamp / 1 hours + 1) * 1 hours + 600);
    }

    /*//////////////////////////////////////////////////////////////
                         The hold view (site UX)
    //////////////////////////////////////////////////////////////*/

    /// @notice `closeCost(id)` and `measuring()` follow a round over two calls: waiting (PENDING, nothing reserved),
    ///         going out (SENDING, the measurement held), out in full (its last block), then settled (zeroed; the
    ///         refund is a new record).
    function test_view_closeCostFollowsTheRound() public {
        OpenVault vault = _vault(9, 9, 0);
        uint256 shares = vault.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        CloseCost memory c = vault.closeCost(id);
        assertEq(c.sentBlock, PENDING, "waits to go out");
        assertGt(c.held, 0);
        assertEq(c.keep, c.held / 2, "what an unmeasured round would keep");
        assertEq(vault.measuring(), 0, "nothing reserved yet");

        _nextBlocks(_creditBlocks() + 1);
        vm.prank(stranger);
        vault.closeFor(id, new uint32[](0));
        c = vault.closeCost(id);
        assertEq(c.sentBlock, SENDING, "going out");
        assertTrue(c.sent);
        assertEq(c.baseBlock, block.number, "baseline in this call");
        assertEq(vault.measuring(), id + 1, "the measurement is held");

        vm.prank(stranger);
        vault.processWithdrawal(id, new uint32[](0));
        c = vault.closeCost(id);
        assertEq(c.sentBlock, block.number, "out in full: measured from the next block");

        _nextBlocks(1);
        uint256 next = vault.nextWithdrawalId();
        vm.prank(stranger);
        vault.processWithdrawal(id, new uint32[](0));
        assertEq(vault.closeCost(id).held, 0, "settled");
        assertEq(vault.measuring(), 0, "the measurement is free");
        assertEq(vault.nextWithdrawalId(), next + 1, "the refund record");
    }

    /*//////////////////////////////////////////////////////////////
                  Strict retry with no market list (site UX)
    //////////////////////////////////////////////////////////////*/

    /// @notice A strict withdrawal whose round-1 close did not fill (oracle at 30 keeps the sell above the 25 book) is
    ///         still short: `processWithdrawal` with an empty market list starts the retry round (a strict vault
    ///         closes its own markets, so it needs no list). Was: only a call listing markets did.
    function test_fixed_strictRetryFromProcessWithdrawal_emptyList() public {
        VaultParams memory p = _params(TradingMode.Strict);
        p.maxDrawdownBps = 10_000;
        p.performanceFeeBps = 0;
        OpenVault vault = _createVault(p);
        uint256 shares = _deposit(vault, alice, 1000e6);
        _open(vault, HYPE_PERP, HYPE_ORACLE_RAW, 26e8, 300e8, true); // most margin in use
        _quiet();
        _mockOraclePx(HYPE_PERP, 300_000);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        assertEq(_round(vault, id), 1);
        (, bool out) = vault.closedInRound(id, HYPE_PERP);
        assertTrue(out, "round 1 out with the withdrawal");
        _nextBlocks(_creditBlocks() + 1);
        vm.warp(block.timestamp + _retryDelay());
        vm.prank(stranger);
        vault.processWithdrawal(id, new uint32[](0));
        assertEq(vault.closeCost(id).held, 0, "round 1's hold settled (not measurable: its close never filled)");
        assertEq(_round(vault, id), 2, "the retry round, with no market list");
    }

    /*//////////////////////////////////////////////////////////////
             A paid withdrawal's round, continued by anyone
    //////////////////////////////////////////////////////////////*/

    /// @notice Alice's withdrawal is paid at once from the liquidity buffer, but its round needs two calls (9 held
    ///         perps). Anyone, with no signature of Alice's, sends the rest (`closeFor` and `processWithdrawal`), and
    ///         the round is measured.
    function test_fixed_paidWithdrawal_roundContinuedByAnyone() public {
        OpenVault vault = _vault(9, 9, 2000);
        uint256 shares = vault.balanceOf(alice) / 10;
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        assertTrue(_paid(vault, id), "paid from the buffer");
        (, bool done) = vault.closedInRound(id, HYPE_PERP);
        assertFalse(done, "its round still to go out");
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(stranger);
        vault.closeFor(id, new uint32[](0));
        vm.prank(stranger);
        vault.processWithdrawal(id, new uint32[](0));
        (, done) = vault.closedInRound(id, HYPE_PERP);
        assertTrue(done, "out in full, sent by a stranger");
        _nextBlocks(1);
        uint256 next = vault.nextWithdrawalId();
        vm.prank(stranger);
        vault.processWithdrawal(id, new uint32[](0));
        assertEq(vault.nextWithdrawalId(), next + 1, "measured: a refund record");
    }

    /*//////////////////////////////////////////////////////////////
          closeFor keeps another withdrawal's settlement (INFO)
    //////////////////////////////////////////////////////////////*/

    /// @notice Alice's round is out and measured; Bob's waits for it. A stranger's `closeFor(Bob)` settles Alice's
    ///         measurement and sends nothing for Bob. Was: it reverted `NotReady` and so rolled the settlement back.
    function test_fixed_closeFor_settlesAnotherMeasurementWithoutReverting() public {
        OpenVault vault = _vault(1, 1, 0);
        _deposit(vault, bob, 20_000e6);
        _quiet();
        uint256 aliceShares = vault.balanceOf(alice) / 4;
        uint256 bobShares = vault.balanceOf(bob) / 4;
        vm.prank(alice);
        uint256 aliceId = vault.withdraw(aliceShares, 0, new uint32[](0));
        vm.prank(bob);
        uint256 bobId = vault.withdraw(bobShares, 0, new uint32[](0));
        assertEq(vault.measuring(), aliceId + 1);
        assertEq(vault.closeCost(bobId).sentBlock, PENDING, "Bob's round waits");

        _nextBlocks(1);
        vm.recordLogs();
        vm.prank(stranger);
        vault.closeFor(bobId, new uint32[](0));
        assertEq(vault.closeCost(aliceId).held, 0, "Alice's settled, and it stands");
        assertEq(vault.measuring(), 0);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool settled;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == IOpenVault.CloseCostSettled.selector && uint256(logs[i].topics[1]) == aliceId) {
                settled = true;
            }
        }
        assertTrue(settled);
        (, bool sent) = vault.closedInRound(bobId, HYPE_PERP);
        assertFalse(sent, "Bob's round goes out with a later call");
    }

    /*//////////////////////////////////////////////////////////////
                       reactivate a spot token (INFO)
    //////////////////////////////////////////////////////////////*/

    /// @notice A listed token the vault holds at least 10 USD of, off the tracked list (a buy that filled after a
    ///         prune, or tokens sent to it): anyone `reactivate`s it, the NAV counts it again. Below dust, or already
    ///         active, there is nothing to do.
    function test_fixed_reactivateSpot_anyone_aboveDustOnly() public {
        OpenVault vault = _vault(1, 0, 0);
        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, 0.2e8); // 5 USD
        vm.prank(stranger);
        vm.expectRevert(IOpenVault.NothingToClose.selector);
        vault.reactivate(HYPE_SPOT_ASSET);

        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, 2e8); // 50 USD
        int256 before = vault.netAssets();
        vm.expectEmit(true, false, false, false, address(vault));
        emit IOpenVault.MarketActivated(HYPE_SPOT_ASSET);
        vm.prank(stranger);
        vault.reactivate(HYPE_SPOT_ASSET);
        assertEq(_trackedSpots(vault).length, 1, "tracked again");
        assertApproxEqAbs(vault.netAssets(), before + 50e6, 1, "the NAV counts it");

        vm.prank(stranger);
        vm.expectRevert(IOpenVault.NothingToClose.selector);
        vault.reactivate(HYPE_SPOT_ASSET);
    }

    /// @notice Past MAX_ACTIVE: 30 perps active (opening orders that did not fill), the token still comes back.
    function test_fixed_reactivateSpot_pastMaxActive() public {
        OpenVault vault = _vault(MANY, 0, 0);
        for (uint32 i = 0; i < MANY; i++) {
            _activate(vault, HYPE_PERP + i, true);
        }
        (uint32[] memory active,) = vault.activeMarkets(0);
        assertEq(active.length, MANY, "MAX_ACTIVE active");
        // Review 3 (I-6): past MAX_ACTIVE only a balance worth at least 1% of the NAV comes back (anyone can send
        // tokens); 50 USD of a ~20,000 USD vault waits for room.
        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, 2e8);
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.TooManyOpen.selector, uint256(30)));
        vault.reactivate(HYPE_SPOT_ASSET);
        // 1% of the NAV, at 25 USD a token (8 wei decimals), and one token more.
        uint256 onePercent = uint256(vault.netAssets()) / 100;
        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, uint64(onePercent * 1e8 / 25e6 + 1e8));
        _nextBlocks(1);
        vm.prank(stranger);
        vault.reactivate(HYPE_SPOT_ASSET);
        assertEq(_trackedSpots(vault).length, 1, "31 assets read by the walks");
    }

    /// @notice While a closing-cost measurement runs, a reactivation would change the balances it compares: it waits
    ///         (`NotReady`) until the measurement settles. After a stop it never waits.
    function test_fixed_reactivateSpot_waitsForAMeasurement_notAfterAStop() public {
        OpenVault vault = _vault(1, 1, 0);
        uint256 shares = vault.balanceOf(alice) / 4;
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        assertEq(vault.measuring(), id + 1);
        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, 2e8);
        vm.prank(stranger);
        vm.expectPartialRevert(IOpenVault.NotReady.selector);
        vault.reactivate(HYPE_SPOT_ASSET);

        vm.prank(leader);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        vm.prank(stranger);
        vault.reactivate(HYPE_SPOT_ASSET);
        assertEq(_trackedSpots(vault).length, 1, "after the stop at once");
    }

    /*//////////////////////////////////////////////////////////////
                    Token prunes wait for a measurement
    //////////////////////////////////////////////////////////////*/

    /// @notice A token with dust left is prunable, but not while a measurement runs (it would drop a balance the
    ///         measurement compares and leave the window unmeasurable); after it settles the prune goes through.
    function test_fixed_tokenPrune_waitsForTheMeasurement() public {
        OpenVault vault = _vault(1, 1, 0);
        vm.prank(leader);
        vault.moveUsdc(100e6, false);
        _nextBlocks(1);
        vm.prank(leader);
        vault.placeOrder(HYPE_SPOT_ASSET, true, 25.2e8, 1e8, false, IOC, 0);
        _nextBlocks(1);
        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, 0.2e8); // 5 USD: dust
        _nextBlocks(_pruneBlocks() + 1);
        vm.warp((block.timestamp / 1 hours + 1) * 1 hours + 600);

        uint256 shares = vault.balanceOf(alice) / 4;
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        assertEq(vault.measuring(), id + 1);
        vm.prank(stranger);
        vm.expectRevert(IOpenVault.CannotPrune.selector);
        vault.prune(HYPE_SPOT_ASSET);

        _nextBlocks(1);
        vm.prank(stranger);
        vault.processWithdrawal(id, new uint32[](0));
        assertEq(vault.measuring(), 0, "settled");
        vm.prank(stranger);
        vault.prune(HYPE_SPOT_ASSET);
        assertEq(_trackedSpots(vault).length, 0, "pruned once the measurement settled");
    }
}
