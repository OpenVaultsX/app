// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../src/OpenVault.sol";
import {IOpenVault} from "../src/interfaces/IOpenVault.sol";
import {AssetState, TradingMode, VaultParams} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

using {concat} for uint32[];

/// @dev `a` followed by `b`.
function concat(uint32[] memory a, uint32[] memory b) pure returns (uint32[] memory c) {
    c = new uint32[](a.length + b.length);
    for (uint256 i = 0; i < a.length; i++) {
        c[i] = a[i];
    }
    for (uint256 i = 0; i < b.length; i++) {
        c[a.length + i] = b[i];
    }
}

/// @notice Draft public vaults (docs/SECURITY_REVIEW.md, "Draft public vaults"): a strict vault is created as a draft
///         with the markets that fit the creation's small block, its leader lists more with `listMarkets` (each call
///         against the factory's allowlist of that moment), and `start` fixes the list for good and activates the
///         vault. Until then nothing prices its shares: no deposit, order, withdrawal, stop or checkpoint, and nobody
///         but the leader can activate it, so nobody but the leader holds shares while the list may still grow.
contract DraftVaultTest is VaultTestBase {
    /// @dev Perps HYPE_PERP .. HYPE_PERP + PERPS - 1 are known to the simulator.
    uint32 internal constant PERPS = 100;
    uint32 internal constant SPOTS = 40;
    uint32 internal constant DEXES = 5;
    uint64 internal constant FIRST_SPOT = 300;
    /// @dev A small HyperEVM block (knowledge W9).
    uint256 internal constant SMALL_BLOCK = 3_000_000;
    /// @dev The site's margin over the simulator's figure (CreateGas.t.sol).
    uint256 internal constant SITE_MARGIN_PCT = 130;

    address internal outsider = makeAddr("outsider");
    /// @dev The vault `_expect` calls.
    OpenVault internal _vaultUnderTest;

    function setUp() public override {
        super.setUp();
        PrecompileLib.PerpAssetInfo memory info = PrecompileLib.PerpAssetInfo({
            coin: "TEST", marginTableId: 52, szDecimals: 2, maxLeverage: 10, onlyIsolated: false
        });
        for (uint32 i = 1; i < PERPS; i++) {
            hyperCore.registerPerpAssetInfo(HYPE_PERP + i, info);
        }
        for (uint32 i = 0; i < SPOTS; i++) {
            _registerSpot(FIRST_SPOT + i);
            _allowSpot(FIRST_SPOT + i);
        }
        for (uint32 dex = 1; dex <= DEXES; dex++) {
            vm.prank(owner);
            factory.setHip3Dex(dex, true);
        }
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), 25e6);
    }

    function _registerSpot(uint64 index) internal {
        uint64[] memory spots = new uint64[](1);
        spots[0] = index;
        hyperCore.registerTokenInfo(
            index,
            PrecompileLib.TokenInfo({
                name: "TOKEN",
                spots: spots,
                deployerTradingFeeShare: 0,
                deployer: address(0),
                evmContract: address(0),
                szDecimals: 2,
                weiDecimals: 8,
                evmExtraWeiDecimals: 0
            })
        );
        hyperCore.registerSpotInfo(uint32(index), PrecompileLib.SpotInfo({name: "TOKEN", tokens: [index, uint64(0)]}));
        CoreSimulatorLib.setSpotPx(uint32(index), 25e6);
    }

    /// @dev Validator perps HYPE_PERP + from .. HYPE_PERP + from + count - 1.
    function _perps(uint32 from, uint32 count) internal pure returns (uint32[] memory list) {
        list = new uint32[](count);
        for (uint32 i = 0; i < count; i++) {
            list[i] = HYPE_PERP + from + i;
        }
    }

    /// @dev Spot pairs FIRST_SPOT + from .. (order asset ids 10000 + spot index).
    function _spots(uint32 from, uint32 count) internal pure returns (uint32[] memory list) {
        list = new uint32[](count);
        for (uint32 i = 0; i < count; i++) {
            list[i] = 10_000 + uint32(FIRST_SPOT) + from + i;
        }
    }

    /// @dev `count` HIP-3 perps spread over dexes 1 .. DEXES.
    function _hip3(uint32 count) internal pure returns (uint32[] memory list) {
        list = new uint32[](count);
        for (uint32 i = 0; i < count; i++) {
            list[i] = 100_000 + (1 + (i % DEXES)) * 10_000 + i / DEXES;
        }
    }

    function _one(uint32 asset) internal pure returns (uint32[] memory list) {
        list = new uint32[](1);
        list[0] = asset;
    }

    /// @dev A strict vault created as a draft listing `markets`, one block on (its HyperCore account exists, the seed
    ///      has landed): ready to start, not started.
    function _draft(uint32[] memory markets) internal returns (OpenVault vault) {
        VaultParams memory p = _params(TradingMode.Strict);
        p.markets = markets;
        vm.prank(leader);
        vault = OpenVault(payable(factory.createVault{value: CREATION_FEE}(p, SEED)));
        _approveVault(vault, alice);
        _approveVault(vault, leader);
        _nextBlocks(2);
        assertTrue(vault.draft(), "created as a draft");
        assertFalse(vault.activated());
    }

    function _listGas(OpenVault vault, uint32[] memory markets) internal returns (uint256 gas) {
        // Cold, as a transaction of its own on the chain finds them.
        vm.cool(address(vault));
        vm.cool(address(factory));
        vm.prank(leader);
        gas = gasleft();
        vault.listMarkets(markets);
        gas -= gasleft();
    }

    function _startVault(OpenVault vault) internal returns (uint256 gas) {
        vm.cool(address(vault));
        vm.prank(leader);
        gas = gasleft();
        vault.start();
        gas -= gasleft();
    }

    /// @dev The site's estimate (the simulator's figure + 30%) fits a small block.
    function _fits(uint256 gas, string memory what) internal {
        emit log_named_uint(what, gas);
        assertLt(gas * SITE_MARGIN_PCT / 100, SMALL_BLOCK, what);
    }

    /*//////////////////////////////////////////////////////////////
                    Listing in batches, start, trading
    //////////////////////////////////////////////////////////////*/

    /// @notice The scenario of the feature: a draft with 10 perps, two more `listMarkets` calls take it to 30 perps and
    ///         15 spot pairs (60 perp-equivalents, a spot pair counting as two), the leader starts it, Alice deposits
    ///         and the leader trades an appended perp and an appended spot pair. Each call fits a small block.
    function test_draft_listInBatches_start_tradeAppended() public {
        _allowSpot(HYPE_SPOT);
        OpenVault vault = _draft(_perps(1, 10));

        vm.expectEmit(address(vault));
        emit IOpenVault.MarketsListed(20, 30);
        uint256 g1 = _listGas(vault, _perps(11, 19).concat(_one(HYPE_PERP)));
        uint32[] memory spots = _spots(0, 14).concat(_one(HYPE_SPOT_ASSET));
        uint256 g2 = _listGas(vault, spots);
        assertEq(_markets(vault).length, 45, "30 perps and 15 spot pairs");
        assertTrue(vault.isMarket(HYPE_PERP) && vault.isMarket(HYPE_SPOT_ASSET), "appended");
        _fits(g1, "listMarkets, 20 perps (simulator gas)");
        _fits(g2, "listMarkets, 15 spot pairs (simulator gas)");

        vm.expectEmit(address(vault));
        emit IOpenVault.Started(45);
        uint256 g3 = _startVault(vault);
        _fits(g3, "start (simulator gas)");
        assertFalse(vault.draft());
        assertTrue(vault.activated());

        vm.prank(leader);
        vm.expectRevert(IOpenVault.AlreadyStarted.selector);
        vault.listMarkets(_perps(40, 1));

        _deposit(vault, alice, 1000e6);
        vm.startPrank(leader);
        vault.placeOrder(HYPE_PERP, true, 25e8, 1e8, false, 3, 0);
        vault.placeOrder(HYPE_SPOT_ASSET, true, 25e8, 1e8, false, 3, 0);
        vm.stopPrank();
        (, AssetState memory perp) = vault.activeMarkets(HYPE_PERP);
        (, AssetState memory spot) = vault.activeMarkets(HYPE_SPOT_ASSET);
        assertTrue(perp.active && spot.active, "appended markets trade");
    }

    /// @notice The largest batches: one `listMarkets` of each kind sized so the site's estimate (+30%) stays in a
    ///         small block, and the cost per market (cold, as a transaction of its own finds the slots), which the
    ///         site's creation gas model already prices (`creationGas`: a listing costs what it costs at creation).
    function test_gas_largestBatches() public {
        OpenVault vault = _draft(_perps(0, 1));
        uint256 one = _listGas(vault, _perps(1, 1));
        emit log_named_uint("listMarkets, 1 perp (simulator gas)", one);
        uint256 perps = _listGas(vault, _perps(2, 50));
        _fits(perps, "listMarkets, 50 perps (simulator gas)");
        emit log_named_uint("  per perp", (perps - one) / 49);
        uint256 spots = _listGas(vault, _spots(0, 24));
        _fits(spots, "listMarkets, 24 spot pairs (simulator gas)");
        emit log_named_uint("  per spot pair", (spots - one) / 23);
        uint256 hip3 = _listGas(vault, _hip3(40));
        _fits(hip3, "listMarkets, 40 HIP-3 perps on 5 dexes (simulator gas)");
        emit log_named_uint("  per HIP-3 perp (dexes included)", (hip3 - one) / 39);
        assertEq(_markets(vault).length, 2 + 50 + 24 + 40);
        _fits(_startVault(vault), "start after 116 markets (simulator gas)");
    }

    /*//////////////////////////////////////////////////////////////
                     Nothing prices a draft's shares
    //////////////////////////////////////////////////////////////*/

    /// @notice Sanity of the invariant campaigns' premise: a draft rejects every call that prices or moves shares, or
    ///         that would activate it, from anyone, the leader included; only the leader's and the dead address's
    ///         seed shares exist until `start`.
    function test_draft_rejectsEveryPricingCall() public {
        OpenVault vault = _draft(_one(HYPE_PERP));
        _vaultUnderTest = vault;
        uint256 supply = vault.totalSupply();
        _fund(outsider, 1000e6);
        _approveVault(vault, outsider);
        vm.prank(leader);
        vault.setTrader(bob, uint64(block.timestamp + 1 days));
        address[3] memory callers = [outsider, leader, bob];
        bytes4 notStarted = IOpenVault.NotStarted.selector;
        uint32[] memory none = new uint32[](0);

        for (uint256 i = 0; i < callers.length; i++) {
            address who = callers[i];
            _expect(who, notStarted, abi.encodeWithSignature("deposit(uint256,uint256)", 100e6, type(uint256).max));
            _expect(
                who,
                notStarted,
                abi.encodeWithSignature("deposit(uint256,uint256,bytes32)", 100e6, type(uint256).max, bytes32(0))
            );
            _expect(
                who,
                notStarted,
                abi.encodeWithSignature(
                    "depositWithPermit(uint256,uint256,uint256,uint8,bytes32,bytes32)",
                    100e6,
                    type(uint256).max,
                    block.timestamp,
                    uint8(27),
                    bytes32(0),
                    bytes32(0)
                )
            );
            _expect(
                who,
                notStarted,
                abi.encodeWithSignature(
                    "depositWithPermit(uint256,uint256,bytes32,uint256,uint8,bytes32,bytes32)",
                    100e6,
                    type(uint256).max,
                    bytes32(0),
                    block.timestamp,
                    uint8(27),
                    bytes32(0),
                    bytes32(0)
                )
            );
            _expect(who, notStarted, abi.encodeCall(vault.withdraw, (1e18, 0, none)));
            _expect(who, notStarted, abi.encodeCall(vault.checkpoint, ()));
            _expect(who, notStarted, abi.encodeCall(vault.activate, ()));
            _expect(who, notStarted, abi.encodeCall(vault.placeOrder, (HYPE_PERP, true, 25e8, 1e8, false, 3, 0)));
            _expect(who, notStarted, abi.encodeCall(vault.cancelOrder, (HYPE_PERP, 1)));
            _expect(who, notStarted, abi.encodeCall(vault.moveUsdc, (10e6, false)));
            _expect(who, notStarted, abi.encodeCall(vault.moveDexUsdc, (1, 10e6, true)));
            _expect(
                who, who == leader ? notStarted : IOpenVault.NotLeader.selector, abi.encodeCall(vault.deployToCore, ())
            );
            _expect(who, notStarted, abi.encodeCall(vault.withdrawFromCore, (10e6)));
            _expect(who, notStarted, abi.encodeCall(vault.triggerEmergency, (0, none, none, new uint64[](0))));
            _expect(who, notStarted, abi.encodeCall(vault.recover, (0, "")));
            _expect(who, notStarted, abi.encodeCall(vault.approveBuilder, ()));
            // No record can exist, so nothing to process; no stop, so nothing to distribute.
            _expect(who, IOpenVault.UnknownWithdrawal.selector, abi.encodeCall(vault.processWithdrawal, (0, none)));
            _expect(who, IOpenVault.NotEmergency.selector, abi.encodeCall(vault.distribute, (10)));
        }
        // Listing and starting are the leader's alone (not the trading key's).
        _expect(outsider, IOpenVault.NotLeader.selector, abi.encodeCall(vault.listMarkets, (_perps(1, 1))));
        _expect(bob, IOpenVault.NotLeader.selector, abi.encodeCall(vault.listMarkets, (_perps(1, 1))));
        _expect(outsider, IOpenVault.NotLeader.selector, abi.encodeCall(vault.start, ()));
        _expect(bob, IOpenVault.NotLeader.selector, abi.encodeCall(vault.start, ()));

        assertTrue(vault.draft(), "still a draft");
        assertEq(vault.totalSupply(), supply, "no share minted, burned or moved");
        assertEq(vault.balanceOf(leader) + vault.balanceOf(vault.DEAD_ADDRESS()), supply, "the seed's shares only");
        assertEq(vault.holderCount(), 1, "the leader alone");
        assertFalse(vault.emergency());
    }

    function _expect(address who, bytes4 err, bytes memory data) internal {
        vm.prank(who);
        (bool ok, bytes memory ret) = address(_vaultUnderTest).call(data);
        assertFalse(ok, "reverts");
        assertEq(bytes4(ret), err, string.concat("error of ", vm.toString(bytes4(data))));
    }

    /// @notice An outsider cannot block `start`: money sent to the draft (on HyperEVM, on HyperCore, a listed token)
    ///         only adds to the leader's seed, which starts at the share price the account shows; no share goes to
    ///         the sender. Anyone's `reactivate` of a sent token is allowed (it changes no share) and `start` still
    ///         goes through.
    function test_draft_giftsCannotBlockStart_noSharesToTheSender() public {
        OpenVault vault = _draft(_one(HYPE_PERP).concat(_spots(0, 1)));
        uint256 leaderShares = vault.balanceOf(leader);
        // USDC to the contract and to its HyperCore account, and a listed token worth 100 USD.
        deal(address(usdc), outsider, 50e6);
        vm.prank(outsider);
        usdc.transfer(address(vault), 50e6);
        CoreSimulatorLib.forcePerpBalance(
            address(vault), uint64(PrecompileLib.accountMarginSummary(0, address(vault)).accountValue) + 50e6
        );
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forceSpotBalance(address(vault), FIRST_SPOT, 4e8);
        vm.prank(outsider);
        vault.reactivate(10_000 + uint32(FIRST_SPOT));
        _nextBlocks(1);

        _startVault(vault);
        assertEq(vault.balanceOf(leader), leaderShares, "no cut: the gifts are the leader's");
        assertEq(vault.balanceOf(outsider), 0);
        assertGt(vault.sharePrice(), 1e18, "the gifts lift the price of the seed's shares");
    }

    /// @notice The factory's allowlist at append time: a pair the owner allowed after the creation can be appended,
    ///         one removed after the creation cannot, and one listed before its removal stays listed and tradable
    ///         (the list is fixed at start, not by the factory's later changes). Unknown perps, pairs and dexes the
    ///         factory does not allow revert as at creation; a market listed twice is skipped.
    function test_draft_appendUsesTheAllowlistOfTheMoment() public {
        OpenVault vault = _draft(_one(HYPE_PERP).concat(_spots(0, 1)));

        // Allowed after the creation: taken.
        _allowSpot(HYPE_SPOT);
        _listGas(vault, _one(HYPE_SPOT_ASSET));
        assertTrue(vault.isMarket(HYPE_SPOT_ASSET));

        // Removed after the creation: refused; the one listed earlier stays.
        vm.startPrank(owner);
        factory.setSpotMarket(FIRST_SPOT, HYPE_PERP, false);
        factory.setSpotMarket(FIRST_SPOT + 1, HYPE_PERP, false);
        factory.setHip3Dex(2, false);
        vm.stopPrank();
        vm.startPrank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.MarketNotAllowed.selector, 10_000 + uint32(FIRST_SPOT) + 1));
        vault.listMarkets(_spots(1, 1));
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.MarketNotAllowed.selector, uint32(120_000)));
        vault.listMarkets(_one(120_000));
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.MarketNotAllowed.selector, uint32(10_999)));
        vault.listMarkets(_one(10_999));
        // A perp id HyperCore does not know reverts at the read (H-10; the simulator answers any id, so by hand).
        vm.mockCallRevert(HLConstants.PERP_ASSET_INFO_PRECOMPILE_ADDRESS, abi.encode(uint32(9999)), "invalid asset");
        vm.expectRevert();
        vault.listMarkets(_one(9999));
        // A whole batch reverts with its bad market: nothing of it is listed.
        uint256 before = _markets(vault).length;
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.MarketNotAllowed.selector, uint32(120_000)));
        vault.listMarkets(_perps(1, 3).concat(_one(120_000)));
        assertEq(_markets(vault).length, before, "all or nothing");
        // Listed twice: skipped.
        vm.expectEmit(address(vault));
        emit IOpenVault.MarketsListed(1, before + 1);
        vault.listMarkets(_one(HYPE_PERP).concat(_one(HYPE_PERP + 1)).concat(_one(HYPE_PERP + 1)));
        vm.stopPrank();

        _startVault(vault);
        assertTrue(vault.isMarket(10_000 + uint32(FIRST_SPOT)), "listed before the removal, kept");
        _deposit(vault, alice, 1000e6);
        vm.prank(leader);
        vault.placeOrder(10_000 + uint32(FIRST_SPOT), true, 25e8, 1e8, false, 3, 0);
    }

    /*//////////////////////////////////////////////////////////////
                         Start, after the start
    //////////////////////////////////////////////////////////////*/

    /// @notice `start` waits for the HyperCore account and the seed like any activation (H-9): not in the creation
    ///         block, not before the seed shows. Once started, never again, and the list is fixed.
    function test_start_waitsForTheSeed_once() public {
        VaultParams memory p = _params(TradingMode.Strict);
        vm.prank(leader);
        OpenVault vault = OpenVault(payable(factory.createVault{value: CREATION_FEE}(p, SEED)));
        // In the creation block: listing works, starting does not.
        vm.prank(leader);
        vault.listMarkets(_perps(1, 2));
        vm.prank(leader);
        vm.expectRevert(IOpenVault.CoreAccountMissing.selector);
        vault.start();
        _nextBlocks(2);
        vm.prank(leader);
        vault.start();
        vm.prank(leader);
        vm.expectRevert(IOpenVault.AlreadyActivated.selector);
        vault.start();
        vm.prank(leader);
        vm.expectRevert(IOpenVault.AlreadyStarted.selector);
        vault.listMarkets(_perps(5, 1));
        vm.expectRevert(IOpenVault.AlreadyActivated.selector);
        vault.activate();
        assertEq(_markets(vault).length, 3);
    }

    /// @notice A leader who gives up on a draft gets the seed back the way every vault pays out: `start`, then the
    ///         leader's stop and the distribution (or a withdrawal). Nothing was traded, so nearly all of it (HyperCore
    ///         keeps 1 USDC for the new account).
    function test_draft_abandon_startStopDistribute() public {
        OpenVault vault = _draft(_one(HYPE_PERP));
        uint256 before = usdc.balanceOf(leader);
        _startVault(vault);
        _stop(vault);
        _distributeAll(vault, 10);
        uint256 back = usdc.balanceOf(leader) - before;
        emit log_named_decimal_uint("seed back (USDC)", back, 6);
        assertApproxEqAbs(back, SEED - 1e6, 0.01e6, "the seed less HyperCore's account fee");
    }

    /*//////////////////////////////////////////////////////////////
                             Agent mode
    //////////////////////////////////////////////////////////////*/

    /// @notice An Agent-mode vault has no draft: anyone's first call activates it as before, and `listMarkets` and
    ///         `start` are refused (`WrongMode`).
    function test_agent_unaffected() public {
        vm.prank(leader);
        OpenVault vault = OpenVault(payable(factory.createVault{value: CREATION_FEE}(_params(TradingMode.Agent), SEED)));
        _approveVault(vault, alice);
        _nextBlocks(2);
        assertFalse(vault.draft());
        vm.startPrank(leader);
        vm.expectRevert(IOpenVault.WrongMode.selector);
        vault.listMarkets(_one(HYPE_PERP));
        vm.expectRevert(IOpenVault.WrongMode.selector);
        vault.start();
        vm.stopPrank();
        vm.prank(alice);
        vault.deposit(100e6, type(uint256).max);
        assertTrue(vault.activated(), "the first deposit activated it");
    }

    /// @notice A strict vault's events in order: MarketAdded for each new market, then MarketsListed.
    function test_listMarkets_events() public {
        OpenVault vault = _draft(_one(HYPE_PERP));
        vm.recordLogs();
        _listGas(vault, _perps(1, 2));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 3);
        assertEq(logs[0].topics[0], IOpenVault.MarketAdded.selector);
        assertEq(logs[1].topics[0], IOpenVault.MarketAdded.selector);
        assertEq(logs[2].topics[0], IOpenVault.MarketsListed.selector);
    }
}

