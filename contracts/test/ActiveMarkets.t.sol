// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Vm} from "forge-std/Vm.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../src/OpenVault.sol";
import {IOpenVault} from "../src/interfaces/IOpenVault.sol";
import {AssetState, TrackedSpot, TradingMode, VaultParams, Withdrawal} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

/// @notice Strict vaults without list caps (docs/design/NO_LIST_CAPS.md): the listed markets are permissions, the
///         contract keeps the active ones (a perp from its first order that may open, a spot token from its first
///         buy, a HIP-3 dex from the first USDC moved to it), anyone prunes an empty one, and closing rounds and stop
///         steps take CLOSES_PER_CALL markets per call. Agent-mode leaders can untrack an empty item.
contract ActiveMarketsTest is VaultTestBase {
    uint64 internal constant HYPE_SPOT = 107;
    uint64 internal constant HYPE_TOKEN = 150;
    uint32 internal constant HYPE_SPOT_ASSET = 10_107;
    /// @dev 0.8% under the 25 USD oracle: inside the 1% band, and a buy there does not cross the mark (no fill).
    uint64 internal constant LOW_PX = 24.8e8;
    uint8 internal constant IOC = 3;
    uint8 internal constant GTC = 2;

    /// @dev HIP-3 dex 1, perp xyz:XYZ100 (precompile index 10000, order asset id 110000), as in Hip3.t.sol.
    uint32 internal constant DEX = 1;
    uint32 internal constant XYZ = 10_000;
    uint32 internal constant XYZ_ASSET = 110_000;
    uint64 internal constant XYZ_RAW = 2_640_000;
    uint64 internal constant XYZ_PX = 26_400e8;

    function setUp() public override {
        super.setUp();
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), 25e6);
        PrecompileLib.PerpAssetInfo memory info = PrecompileLib.PerpAssetInfo({
            coin: "TEST", marginTableId: 52, szDecimals: 2, maxLeverage: 10, onlyIsolated: false
        });
        for (uint32 i = 1; i < 16; i++) {
            hyperCore.registerPerpAssetInfo(HYPE_PERP + i, info);
        }
    }

    function _strict(uint32[] memory markets) internal returns (OpenVault vault) {
        VaultParams memory params = _params(TradingMode.Strict);
        params.markets = markets;
        vault = _createVault(params);
        _deposit(vault, alice, 20_000e6);
    }

    function _perps(uint32 count) internal pure returns (uint32[] memory markets) {
        markets = new uint32[](count);
        for (uint32 i = 0; i < count; i++) {
            markets[i] = HYPE_PERP + i;
        }
    }

    function _state(OpenVault vault, uint32 asset) internal view returns (AssetState memory state) {
        (, state) = vault.activeMarkets(asset);
    }

    function _activeCount(OpenVault vault) internal view returns (uint256) {
        (uint32[] memory active,) = vault.activeMarkets(0);
        return active.length;
    }

    function _prune(OpenVault vault, uint32 asset) internal {
        vm.prank(keeper);
        vault.prune(asset);
    }

    function _pruneRefused(OpenVault vault, uint32 asset) internal {
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.CannotPrune.selector);
        vault.prune(asset);
    }

    /*//////////////////////////////////////////////////////////////
                         Active set and prune
    //////////////////////////////////////////////////////////////*/

    /// @notice A perp enters on its first order that may open; a reduce-only order does not make it active. Prune is
    ///         refused while a position is open or an order is newer than CORE_CREDIT_BLOCKS, and goes through once
    ///         the position is flat; after it a fill can only come from a new opening order, which activates again.
    function test_prune_perpOnlyWhenFlatAndNoOrderOnItsWay() public {
        OpenVault vault = _strict(_perps(1));
        _pruneRefused(vault, HYPE_PERP); // not active

        // (Priced above the mark, so the simulator, which does not enforce reduce-only, fills nothing.)
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, false, 25.2e8, 1e8, true, IOC, 0);
        assertFalse(_state(vault, HYPE_PERP).active, "reduce-only opens nothing");

        // A long through the vault: 20 HYPE at the 25.25 limit, filled at the 25 mark.
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 5);
        vm.expectEmit(true, false, false, false, address(vault));
        emit IOpenVault.MarketActivated(HYPE_PERP);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, 25.25e8, 20e8, false, IOC, 0);
        assertTrue(_state(vault, HYPE_PERP).active);
        assertEq(_state(vault, HYPE_PERP).orderBlock, block.number);
        _nextBlocks(2);
        assertEq(PrecompileLib.position(address(vault), HYPE_PERP).szi, 2000, "filled");
        _pruneRefused(vault, HYPE_PERP); // position, and the order is recent
        _nextBlocks(_pruneBlocks());
        _pruneRefused(vault, HYPE_PERP); // position

        // Closed with a reduce-only sale, which does not count as an opening order.
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, false, LOW_PX, 20e8, true, IOC, 0);
        _nextBlocks(2);
        assertEq(PrecompileLib.position(address(vault), HYPE_PERP).szi, 0, "flat");
        vm.expectEmit(true, false, false, false, address(vault));
        emit IOpenVault.MarketPruned(HYPE_PERP);
        _prune(vault, HYPE_PERP);
        assertFalse(_state(vault, HYPE_PERP).active);
        assertEq(_activeCount(vault), 0);
        _pruneRefused(vault, HYPE_PERP);

        // Trading it again makes it active again.
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, LOW_PX, 1e8, false, IOC, 0);
        assertEq(_activeCount(vault), 1);
    }

    /// @notice A resting order that may open needs a client id and is counted on its market until `cancelOrder`
    ///         releases it, on the market it was placed on whatever the call names. Prune is refused while it is
    ///         counted and for CORE_CREDIT_BLOCKS after the cancel (the order may fill before the cancel lands).
    function test_prune_restingOrderCountedUntilReleasedAndLanded() public {
        uint32[] memory markets = new uint32[](2);
        markets[0] = HYPE_PERP;
        markets[1] = HYPE_PERP + 1;
        OpenVault vault = _strict(markets);

        vm.prank(leader);
        vm.expectRevert(IOpenVault.CloidRequired.selector);
        vault.placeOrder(HYPE_PERP, true, LOW_PX, 1e8, false, GTC, 0);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, LOW_PX, 1e8, false, GTC, 7);
        // The same client id cannot be counted twice, on any market.
        _mockOraclePx(HYPE_PERP + 1, HYPE_ORACLE_RAW);
        vm.prank(leader);
        vm.expectRevert(IOpenVault.CloidRequired.selector);
        vault.placeOrder(HYPE_PERP + 1, true, LOW_PX, 1e8, false, GTC, 7);
        assertEq(_state(vault, HYPE_PERP).resting, 1);

        // (Was `coreCreditBlocks` + 1: a cancel releases only an order PRUNE_FLOOR_BLOCKS and 30 s old since the
        // exposure-release rule; ReviewCancelRelease tests the earlier cancel.)
        _nextBlocks(_pruneBlocks() + 1);
        assertEq(PrecompileLib.position(address(vault), HYPE_PERP).szi, 0, "rests unfilled");
        _pruneRefused(vault, HYPE_PERP);

        // Cancelled naming another market: the vault cancels it where it was placed.
        vm.expectEmit(true, false, false, true, CORE_WRITER);
        emit RawAction(
            address(vault), _action(HLConstants.CANCEL_ORDER_BY_CLOID_ACTION, abi.encode(HYPE_PERP, uint128(7)))
        );
        vm.prank(leader);
        vault.cancelOrder(HYPE_PERP + 1, 7);
        assertEq(_state(vault, HYPE_PERP).resting, 0);
        assertEq(vault.restingOpen(), 0, "released from the exposure cap too");
        _pruneRefused(vault, HYPE_PERP);
        _nextBlocks(_pruneBlocks() + 1);
        _prune(vault, HYPE_PERP);
        assertEq(_activeCount(vault), 0);
    }

    /// @notice A spot token enters on the vault's first buy (a sale does not count); a resting buy needs a client id.
    ///         Prune is refused while the balance is worth 10 USD or more at the oracle, or while its oracle cannot
    ///         be read, and allowed with dust (anyone can send a token to the vault's account).
    function test_prune_spotOnlyBelowDust() public {
        _allowSpot(HYPE_SPOT);
        uint32[] memory markets = new uint32[](2);
        markets[0] = HYPE_PERP;
        markets[1] = HYPE_SPOT_ASSET;
        OpenVault vault = _strict(markets);

        vm.prank(leader);
        vault.placeOrder(HYPE_SPOT_ASSET, false, 25.2e8, 1e8, false, IOC, 0);
        assertEq(_trackedSpots(vault).length, 0, "a sale buys nothing");
        vm.prank(leader);
        vm.expectRevert(IOpenVault.CloidRequired.selector);
        vault.placeOrder(HYPE_SPOT_ASSET, true, LOW_PX, 1e8, false, GTC, 0);
        vm.prank(leader);
        vault.placeOrder(HYPE_SPOT_ASSET, true, LOW_PX, 1e8, false, IOC, 0);
        assertEq(_trackedSpots(vault).length, 1, "counted from the first buy");
        assertTrue(_state(vault, HYPE_SPOT_ASSET).active);

        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, 10e8); // 250 USD
        _nextBlocks(_pruneBlocks() + 1);
        _pruneRefused(vault, HYPE_SPOT_ASSET);
        // Its oracle lost: the balance cannot be told to be dust, so it stays.
        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, 0.2e8); // 5 USD
        vm.mockCallRevert(HLConstants.ORACLE_PX_PRECOMPILE_ADDRESS, abi.encode(HYPE_PERP), "");
        _pruneRefused(vault, HYPE_SPOT_ASSET);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);

        int256 before = vault.netAssets();
        vm.expectEmit(true, false, false, false, address(vault));
        emit IOpenVault.SpotUntracked(HYPE_TOKEN);
        _prune(vault, HYPE_SPOT_ASSET);
        assertEq(_trackedSpots(vault).length, 0);
        assertEq(before - vault.netAssets(), 5e6, "only the dust leaves the NAV");
    }

    /// @notice A HIP-3 dex enters the NAV when USDC is moved to it or a perp of it opens; it is pruned (with the perp
    ///         id of any of its markets) only once no perp of it is active, no move is newer than CORE_CREDIT_BLOCKS,
    ///         and it holds no position and less than 10 USD.
    function test_prune_hip3DexOnceEmptyAndQuiet() public {
        _mockHip3();
        vm.prank(owner);
        factory.setHip3Dex(DEX, true);
        uint32[] memory markets = new uint32[](2);
        markets[0] = HYPE_PERP;
        markets[1] = XYZ_ASSET;
        OpenVault vault = _strict(markets);
        assertEq(_perpDexes(vault).length, 1, "listing reads no dex");

        _mockDex(500e6, 0);
        vm.prank(leader);
        vault.moveDexUsdc(DEX, 500e6, true);
        assertEq(_perpDexes(vault).length, 2, "counted from the move");
        _pruneRefused(vault, XYZ_ASSET); // the move may still land
        _nextBlocks(_creditBlocks() + 1);
        _pruneRefused(vault, XYZ_ASSET); // 500 USD on it

        // A perp of the dex opens: the dex stays while it is active.
        vm.prank(leader);
        vault.placeOrder(XYZ_ASSET, true, XYZ_PX, 1e6, false, IOC, 0);
        assertTrue(_state(vault, XYZ_ASSET).active);
        _mockDex(5e6, 0);
        _nextBlocks(_pruneBlocks() + 1);
        // The perp (flat: the simulator does not fill HIP-3 orders) goes, and with it the empty dex.
        vm.expectEmit(true, false, false, false, address(vault));
        emit IOpenVault.PerpDexRemoved(DEX);
        _prune(vault, XYZ_ASSET);
        assertFalse(_state(vault, XYZ_ASSET).active);
        assertEq(_perpDexes(vault).length, 1, "dust may stay on a pruned dex");
        _pruneRefused(vault, XYZ_ASSET);
    }

    /// @notice MAX_ACTIVE: a strict vault listing 31 perps makes 30 active (orders that do not fill); the 31st opening
    ///         order reverts `TooManyOpen(30)`; once one of the 30 is pruned (flat, no order on its way) the 31st goes.
    function test_maxActive_thirtyFirstRefusedUntilAPrune() public {
        PrecompileLib.PerpAssetInfo memory info = PrecompileLib.PerpAssetInfo({
            coin: "TEST", marginTableId: 52, szDecimals: 2, maxLeverage: 10, onlyIsolated: false
        });
        for (uint32 i = 16; i < 31; i++) {
            hyperCore.registerPerpAssetInfo(HYPE_PERP + i, info);
        }
        OpenVault vault = _strict(_perps(31));
        vm.startPrank(leader);
        for (uint32 i = 0; i < 31; i++) {
            _mockOraclePx(HYPE_PERP + i, HYPE_ORACLE_RAW);
            CoreSimulatorLib.setMarkPx(HYPE_PERP + i, HYPE_ORACLE_RAW);
            if (i == 30) vm.expectRevert(abi.encodeWithSelector(IOpenVault.TooManyOpen.selector, 30));
            vault.placeOrder(HYPE_PERP + i, true, LOW_PX, 1e8, false, IOC, 0);
        }
        vm.stopPrank();
        assertEq(_activeCount(vault), vault.MAX_ACTIVE());

        _nextBlocks(_pruneBlocks() + 1);
        _prune(vault, HYPE_PERP);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP + 30, true, LOW_PX, 1e8, false, IOC, 0);
        assertEq(_activeCount(vault), 30);
        assertTrue(_state(vault, HYPE_PERP + 30).active);
    }

    function test_prune_strictModeOnly() public {
        OpenVault vault = _createVault(TradingMode.Agent);
        vm.expectRevert(IOpenVault.WrongMode.selector);
        vault.prune(HYPE_PERP);
    }

    /// @notice Pruning a flat market between a withdrawal's closes and their measurement changes nothing measured:
    ///         the positions hash sums the open positions only, so the hold is still settled to the measured cost.
    function test_prune_betweenClosesAndMeasurementKeepsTheMeasurement() public {
        OpenVault vault = _strict(_perps(3));
        _open(vault, HYPE_PERP, HYPE_ORACLE_RAW, 26e8, 40e8, true);
        // A second market traded and flat again.
        _mockOraclePx(HYPE_PERP + 1, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP + 1, HYPE_ORACLE_RAW);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP + 1, true, LOW_PX, 1e8, false, IOC, 0);
        _nextBlocks(_pruneBlocks() + 2);
        assertEq(_activeCount(vault), 2);

        uint256 next = vault.nextWithdrawalId();
        uint256 shares = vault.balanceOf(alice) / 2;
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        _nextBlocks(2);
        _prune(vault, HYPE_PERP + 1);
        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));
        assertEq(vault.totalHeld(), 0, "settled");
        assertEq(vault.nextWithdrawalId(), next + 2, "measured: what the closes did not cost is refunded");
    }

    /*//////////////////////////////////////////////////////////////
                        Rounds over several calls
    //////////////////////////////////////////////////////////////*/

    /// @notice A vault holding 12 perps of different sizes (more than CLOSES_PER_CALL): the withdrawal sends no close
    ///         itself; `closeFor` sends 8, then 4; each market is closed once in the round (one order each) and by
    ///         the same fraction, the withdrawal's share; a third call within CLOSE_RETRY_DELAY has nothing to send.
    function test_round_spreadOverCallsClosesEachMarketOnceBySameFraction() public {
        uint32 count = 12;
        OpenVault vault = _strict(_perps(count));
        int64[] memory sizes = new int64[](count);
        for (uint32 i = 0; i < count; i++) {
            _open(vault, HYPE_PERP + i, HYPE_ORACLE_RAW, 26e8, uint64(4 + i) * 1e8, true);
            sizes[i] = PrecompileLib.position(address(vault), HYPE_PERP + i).szi;
        }
        _nextBlocks(_creditBlocks() + 1);

        uint256 shares = vault.balanceOf(alice) / 2;
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        Withdrawal memory w = vault.withdrawal(id);
        assertEq(w.round, 1);
        assertEq(_closedIn(vault, id, count), 0, "nothing sent by the withdrawal itself");
        // (Since review 2 the measured round waits for the withdrawal's own funds request to land.)
        _nextBlocks(_creditBlocks() + 1);

        uint32[] memory none = new uint32[](0);
        vm.recordLogs();
        vm.prank(keeper);
        vault.closeFor(id, none);
        assertEq(_closedIn(vault, id, count), vault.CLOSES_PER_CALL());
        vm.prank(keeper);
        vault.closeFor(id, none);
        assertEq(_closedIn(vault, id, count), count);
        (, bool done) = vault.closedInRound(id, HYPE_PERP);
        assertTrue(done, "round done");
        _assertOneOrderEach(vm.getRecordedLogs(), count);
        // The round has gone out; free USDC covers the rest, so no new round starts. (The round went on above even
        // so: the withdrawal's share was settled when it was made.)
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.NothingToClose.selector);
        vault.closeFor(id, none);

        _nextBlocks(2);
        for (uint32 i = 0; i < count; i++) {
            int64 left = PrecompileLib.position(address(vault), HYPE_PERP + i).szi;
            uint256 part = Math.mulDiv(uint256(uint64(sizes[i])), w.closeNum, w.closeDen);
            assertEq(uint256(uint64(sizes[i] - left)), part, "the withdrawal's share of each position");
        }
    }

    /// @notice RA-6: a strict round keeps no mark per market, only where its calls stopped (`CoreOrders.closeRound`).
    ///         So that each market is walked once, only one round is partly sent at a time and `prune` waits for it:
    ///         with 12 perps holding and a 13th active but flat (prunable), Alice's first call sends 8 closes; prune
    ///         is refused; Bob's withdrawal and calls naming Bob go on with Alice's round (4 closes and the flat 13th);
    ///         then prune goes through.
    function test_round_partlySentRoundGoesFirstAndPruneWaits() public {
        uint32 count = 12;
        OpenVault vault = _strict(_perps(count + 1));
        _deposit(vault, bob, 5000e6);
        for (uint32 i = 0; i < count; i++) {
            _open(vault, HYPE_PERP + i, HYPE_ORACLE_RAW, 26e8, 4e8, true);
        }
        // The 13th: an opening order under the mark that fills nothing.
        _mockOraclePx(HYPE_PERP + count, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP + count, HYPE_ORACLE_RAW);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP + count, true, LOW_PX, 1e8, false, IOC, 0);
        _nextBlocks(_pruneBlocks() + 1);
        assertEq(_activeCount(vault), count + 1);

        uint256 shares = vault.balanceOf(alice) / 2;
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        _nextBlocks(_creditBlocks() + 1);
        uint32[] memory none = new uint32[](0);
        vm.prank(keeper);
        vault.closeFor(id, none);
        assertEq(_closedIn(vault, id, count + 1), vault.CLOSES_PER_CALL(), "8 closes, then it stops");
        _pruneRefused(vault, HYPE_PERP + count);

        shares = vault.balanceOf(bob) / 2;
        vm.prank(bob);
        uint256 bobId = vault.withdraw(shares, 0, new uint32[](0));
        assertEq(_closedIn(vault, bobId, count + 1), 0, "Bob's round waits");
        vm.prank(keeper);
        vault.closeFor(bobId, none);
        (, bool done) = vault.closedInRound(id, HYPE_PERP);
        assertTrue(done, "the call naming Bob sent the rest of Alice's round");
        assertEq(_closedIn(vault, bobId, count + 1), 0, "and none of Bob's");

        _prune(vault, HYPE_PERP + count);
        assertEq(_activeCount(vault), count);
    }

    /// @dev Markets HYPE_PERP .. HYPE_PERP + count - 1 that round 1 of withdrawal `id` closed.
    function _closedIn(OpenVault vault, uint256 id, uint32 count) internal view returns (uint256 closed) {
        for (uint32 i = 0; i < count; i++) {
            (uint32 round,) = vault.closedInRound(id, HYPE_PERP + i);
            if (round == 1) closed++;
        }
    }

    /// @dev Exactly one limit order (a reduce-only IOC) per perp in `logs`.
    function _assertOneOrderEach(Vm.Log[] memory logs, uint32 count) internal pure {
        uint256[] memory orders = new uint256[](count);
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != CORE_WRITER) continue;
            bytes memory data = abi.decode(logs[i].data, (bytes));
            if (
                uint24(uint8(data[1])) << 16 | uint24(uint8(data[2])) << 8 | uint24(uint8(data[3]))
                    != HLConstants.LIMIT_ORDER_ACTION
            ) continue;
            bytes memory args = new bytes(data.length - 4);
            for (uint256 j = 0; j < args.length; j++) {
                args[j] = data[j + 4];
            }
            (uint32 asset,,,, bool reduceOnly,,) =
                abi.decode(args, (uint32, bool, uint64, uint64, bool, uint8, uint128));
            require(reduceOnly, "closes only");
            orders[asset - HYPE_PERP]++;
        }
        for (uint256 i = 0; i < count; i++) {
            require(orders[i] == 1, "one close per market per round");
        }
    }

    /// @notice The stop over 12 held perps: the stopping call takes 8, `emergencyClose` the other 4 in the same minute,
    ///         then `NotReady` until the next step; every position is closed and the holders are paid.
    function test_stop_chunkedClosesEveryPositionAndPays() public {
        uint32 count = 12;
        OpenVault vault = _strict(_perps(count));
        for (uint32 i = 0; i < count; i++) {
            _open(vault, HYPE_PERP + i, HYPE_ORACLE_RAW, 26e8, 10e8, true);
        }
        _nextBlocks(_creditBlocks() + 1);

        _stop(vault);
        assertEq(_stepped(vault, count), vault.CLOSES_PER_CALL());
        vm.prank(keeper);
        vault.emergencyClose(new uint32[](0));
        assertEq(_stepped(vault, count), count);
        vm.prank(keeper);
        vm.expectPartialRevert(IOpenVault.NotReady.selector);
        vault.emergencyClose(new uint32[](0));

        _nextBlocks(2);
        for (uint32 i = 0; i < count; i++) {
            assertEq(PrecompileLib.position(address(vault), HYPE_PERP + i).szi, 0, "closed");
        }
        uint256 before = usdc.balanceOf(alice);
        _distributeAll(vault, 10);
        assertGt(usdc.balanceOf(alice) - before, 19_000e6, "alice paid");
    }

    function _stepped(OpenVault vault, uint32 count) internal view returns (uint256 stepped) {
        for (uint32 i = 0; i < count; i++) {
            if (vault.emergencyClosedAt(HYPE_PERP + i) == block.timestamp) stepped++;
        }
    }

    /*//////////////////////////////////////////////////////////////
                    Agent mode: untracking empty items
    //////////////////////////////////////////////////////////////*/

    /// @notice An Agent-mode leader untracks a spot token, a HIP-3 dex or a HyperCore vault only once it holds
    ///         nothing; the caps stay. Strict vaults use `prune` for tokens and dexes.
    function test_agent_untrackOnlyEmptyItems() public {
        _allowSpot(HYPE_SPOT);
        _nextBlocks(1);
        _mockHip3();
        OpenVault vault = _createVault(TradingMode.Agent);
        address hlp = makeAddr("hlp");
        vm.startPrank(leader);
        vault.trackSpot(HYPE_TOKEN, HYPE_SPOT);
        _mockDex(1e6, 0);
        vault.addPerpDex(DEX);
        CoreSimulatorLib.forceVaultEquity(address(vault), hlp, 0, 0);
        vault.trackCoreVault(hlp);

        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, 1);
        vm.expectRevert(IOpenVault.CannotPrune.selector);
        vault.untrackSpot(HYPE_TOKEN);
        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, 0);
        vault.untrackSpot(HYPE_TOKEN);
        assertEq(_trackedSpots(vault).length, 0);
        vm.expectRevert(IOpenVault.CannotPrune.selector);
        vault.untrackSpot(HYPE_TOKEN);

        vm.expectRevert(IOpenVault.CannotPrune.selector);
        vault.removePerpDex(DEX); // 1 USD on it
        vm.expectRevert(IOpenVault.CannotPrune.selector);
        vault.removePerpDex(0); // never the main dex
        _mockDex(0, 0);
        vault.removePerpDex(DEX);
        assertEq(_perpDexes(vault).length, 1);

        CoreSimulatorLib.forceVaultEquity(address(vault), hlp, 5e6, 0);
        vm.expectRevert(IOpenVault.CannotPrune.selector);
        vault.untrackCoreVault(hlp);
        CoreSimulatorLib.forceVaultEquity(address(vault), hlp, 0, 0);
        vault.untrackCoreVault(hlp);
        assertEq(_coreVaults(vault).length, 0);

        // Tracked again later, within the same caps.
        vault.trackSpot(HYPE_TOKEN, HYPE_SPOT);
        assertEq(_trackedSpots(vault).length, 1);
        vm.stopPrank();
        assertEq(vault.MAX_TRACKED_SPOTS(), 8);

        vm.prank(alice);
        vm.expectRevert(IOpenVault.NotLeader.selector);
        vault.untrackSpot(HYPE_TOKEN);

        OpenVault strict = _createVault(TradingMode.Strict);
        vm.startPrank(leader);
        vm.expectRevert(IOpenVault.WrongMode.selector);
        strict.untrackSpot(HYPE_TOKEN);
        vm.expectRevert(IOpenVault.WrongMode.selector);
        strict.removePerpDex(DEX);
        vm.stopPrank();
    }

    /*//////////////////////////////////////////////////////////////
                                Helpers
    //////////////////////////////////////////////////////////////*/

    function _mockHip3() internal {
        _mockDex(0, 0);
        vm.mockCall(
            HLConstants.PERP_ASSET_INFO_PRECOMPILE_ADDRESS,
            abi.encode(XYZ),
            abi.encode(PrecompileLib.PerpAssetInfo("xyz:XYZ100", 30, 4, 30, false))
        );
        vm.mockCall(HLConstants.ORACLE_PX_PRECOMPILE_ADDRESS, abi.encode(XYZ), abi.encode(XYZ_RAW));
        vm.mockCall(HLConstants.MARK_PX_PRECOMPILE_ADDRESS, abi.encode(XYZ), abi.encode(XYZ_RAW));
    }

    function _mockDex(int64 accountValue, uint64 ntlPos) internal {
        vm.mockCall(
            HLConstants.ACCOUNT_MARGIN_SUMMARY_PRECOMPILE_ADDRESS,
            abi.encode(DEX),
            abi.encode(PrecompileLib.AccountMarginSummary(accountValue, 0, ntlPos, accountValue))
        );
    }
}
