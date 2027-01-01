// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {OpenVault} from "../src/OpenVault.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {IOpenVault} from "../src/interfaces/IOpenVault.sol";
import {PRICE_SCALE} from "../src/types/Constants.sol";
import {FactoryLimits, ReferralShares, TradingMode, VaultParams, VaultState} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

/// @notice Guards, limits and small paths not covered by the flow tests.
contract VaultEdgeCasesTest is VaultTestBase {
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        vault = _createVault(TradingMode.Agent);
    }

    function test_zeroAmountsAndUnknownIdsRevert() public {
        vm.startPrank(alice);
        vm.expectRevert(IOpenVault.ZeroAmount.selector);
        vault.deposit(0, type(uint256).max);
        vm.expectRevert(IOpenVault.ZeroAmount.selector);
        vault.withdraw(0, 0, new uint32[](0));
        vm.stopPrank();

        vm.expectRevert(IOpenVault.UnknownWithdrawal.selector);
        vault.processWithdrawal(7, new uint32[](0));

        vm.startPrank(leader);
        vm.expectRevert(IOpenVault.ZeroAmount.selector);
        vault.deployToCore();
        vm.expectRevert(IOpenVault.ZeroAmount.selector);
        vault.withdrawFromCore(0);
        vm.expectRevert(IOpenVault.ZeroAddress.selector);
        vault.setAgent(address(0));
        vm.stopPrank();
    }

    function test_withdraw_belowMinAssets_revertsAndSharesStay() public {
        uint256 shares = _deposit(vault, alice, 1000e6);
        // The USDC on HyperEVM: the request is paid whole in its own call, so `minAssets` applies (owner decision 2a).
        _keepOnEvm(vault, 1000e6);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.Slippage.selector, 1000e6, 1001e6));
        vault.withdraw(shares, 1001e6, new uint32[](0));
        assertEq(vault.balanceOf(alice), shares);
        assertEq(vault.lockedShares(), 0);
    }

    function test_insolventVaultRefusesToPrice() public {
        _setPerpBalance(vault, 0);
        vm.prank(alice);
        vm.expectRevert(IOpenVault.VaultInsolvent.selector);
        vault.deposit(100e6, type(uint256).max);
        assertEq(vault.sharePrice(), 0);
    }

    function test_notActivatedVaultRejectsMoney() public {
        vm.prank(leader);
        OpenVault fresh = OpenVault(payable(factory.createVault{value: CREATION_FEE}(_params(TradingMode.Agent), SEED)));
        _approveVault(fresh, alice);
        vm.prank(alice);
        vm.expectRevert(IOpenVault.NotActivated.selector);
        fresh.deposit(100e6, type(uint256).max);
    }

    function test_fundCoreGas_bridgesHype() public {
        vm.expectRevert(IOpenVault.ZeroAmount.selector);
        vault.fundCoreGas();

        uint64 before = hyperCore.readSpotBalance(address(vault), 150).total;
        vm.deal(alice, 1e18);
        vm.prank(alice);
        vault.fundCoreGas{value: 1e18}();
        _nextBlocks(1);
        assertEq(hyperCore.readSpotBalance(address(vault), 150).total - before, 1e8);
    }

    function test_listLimits() public {
        // An Agent-mode vault tracks only spot pairs the platform set before it was created.
        for (uint64 i = 1; i <= vault.MAX_TRACKED_SPOTS(); i++) {
            hyperCore.registerSpotInfo(uint32(i), PrecompileLib.SpotInfo({name: "", tokens: [1000 + i, uint64(0)]}));
            _allowSpot(i);
        }
        hyperCore.registerSpotInfo(99, PrecompileLib.SpotInfo({name: "", tokens: [uint64(2000), uint64(0)]}));
        _allowSpot(99);
        _nextBlocks(1);
        vault = _createVault(TradingMode.Agent);

        vm.startPrank(leader);
        for (uint32 dex = 1; dex < vault.MAX_PERP_DEXES(); dex++) {
            vault.addPerpDex(dex);
        }
        vm.expectRevert(IOpenVault.TooMany.selector);
        vault.addPerpDex(99);

        for (uint64 i = 1; i <= vault.MAX_TRACKED_SPOTS(); i++) {
            vault.trackSpot(1000 + i, i);
        }
        vm.expectRevert(IOpenVault.TooMany.selector);
        vault.trackSpot(2000, 99);
        vault.trackSpot(1001, 1); // already tracked; ignored

        for (uint160 i = 1; i <= vault.MAX_CORE_VAULTS(); i++) {
            vault.trackCoreVault(address(i));
        }
        vm.expectRevert(IOpenVault.TooMany.selector);
        vault.trackCoreVault(address(99));
        vault.trackCoreVault(address(1)); // already tracked; ignored
        vm.stopPrank();

        assertEq(_trackedSpots(vault).length, vault.MAX_TRACKED_SPOTS());
        assertEq(_coreVaults(vault).length, vault.MAX_CORE_VAULTS());
    }

    function test_onlyLeaderManagesLists() public {
        vm.startPrank(alice);
        vm.expectRevert(IOpenVault.NotLeader.selector);
        vault.addPerpDex(1);
        vm.expectRevert(IOpenVault.NotLeader.selector);
        vault.trackSpot(150, 107);
        vm.expectRevert(IOpenVault.NotLeader.selector);
        vault.trackCoreVault(address(1));
        vm.expectRevert(IOpenVault.NotLeader.selector);
        vault.deployToCore();
        vm.stopPrank();
    }

    function test_leaderExitsBelowMinShareInEmergency() public {
        VaultParams memory params = _params(TradingMode.Agent);
        params.minLeaderShareBps = 1000;
        OpenVault capped = _createVault(params);
        _deposit(capped, alice, 5000e6);

        vm.prank(leader);
        capped.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        uint256 leaderShares = capped.balanceOf(leader);
        // After a stop nobody withdraws one by one: everyone, the leader too, is paid by `distribute` at one price.
        vm.prank(leader);
        vm.expectRevert(IOpenVault.EmergencyActive.selector);
        capped.withdraw(leaderShares, 0, new uint32[](0));
        vm.prank(leader);
        vm.expectRevert(IOpenVault.SharesNotTransferable.selector);
        capped.transfer(bob, leaderShares);

        uint256 leaderBefore = usdc.balanceOf(leader);
        _distributeAll(capped, 10);
        assertEq(capped.holderPaidPerShare(leader), capped.paidPerShare(), "the leader is paid with everyone");
        assertEq(capped.holderPaidPerShare(alice), capped.paidPerShare());
        assertApproxEqAbs(usdc.balanceOf(leader) - leaderBefore, leaderShares * capped.paidPerShare() / PRICE_SCALE, 3);
    }

    function test_stateView() public {
        uint256 shares = _deposit(vault, alice, 1000e6);
        _withdraw(vault, alice, shares / 2);

        VaultState memory s = vault.state();
        assertEq(s.leader, leader);
        assertTrue(s.activated);
        assertFalse(s.emergency);
        assertEq(s.totalSupply, vault.totalSupply());
        assertEq(s.lockedShares, vault.lockedShares());
        assertEq(s.idleAssets, vault.idleAssets());
        assertEq(s.nextWithdrawalId, 1);
        assertEq(vault.symbol(), "hvALPHA");
    }

    function test_acceptsHype() public {
        vm.deal(alice, 1e18);
        vm.prank(alice);
        (bool ok,) = address(vault).call{value: 1e18}("");
        assertTrue(ok);
    }
}

contract StrictCancelTest is VaultTestBase {
    function test_cancelOrder_strictOnly() public {
        OpenVault strict = _createVault(TradingMode.Strict);
        vm.expectEmit(true, false, false, true, CORE_WRITER);
        emit RawAction(
            address(strict), _action(HLConstants.CANCEL_ORDER_BY_CLOID_ACTION, abi.encode(HYPE_PERP, uint128(7)))
        );
        vm.prank(leader);
        strict.cancelOrder(HYPE_PERP, 7);

        vm.prank(alice);
        vm.expectRevert(IOpenVault.NotLeader.selector);
        strict.cancelOrder(HYPE_PERP, 7);

        OpenVault agentVault = _createVault(TradingMode.Agent);
        vm.startPrank(leader);
        vm.expectRevert(IOpenVault.WrongMode.selector);
        agentVault.cancelOrder(HYPE_PERP, 7);
        vm.expectRevert(IOpenVault.WrongMode.selector);
        agentVault.placeOrder(HYPE_PERP, true, 25e8, 1e8, false, 3, 0);
        vm.stopPrank();
    }

    /// @dev Rule since the list caps were removed (docs/history/no-list-caps-2026-12.md): a strict vault's market list has no
    ///      cap (was `TooMany` past MAX_MARKETS); listing walks nothing until the vault trades a market.
    function test_strictMarketLimit() public {
        VaultParams memory params = _params(TradingMode.Strict);
        params.markets = new uint32[](33);
        for (uint32 i = 0; i < 33; i++) {
            params.markets[i] = i;
        }
        OpenVault vault = _createVault(params);
        assertEq(_markets(vault).length, 33);
        (uint32[] memory active,) = vault.activeMarkets(0);
        assertEq(active.length, 0);
    }

    function test_emergencyCancel_onlyInEmergency() public {
        OpenVault vault = _createVault(TradingMode.Agent);
        vm.expectRevert(IOpenVault.NotEmergency.selector);
        vault.emergencyCancel(HYPE_PERP, 42);

        vm.prank(leader);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        vm.expectEmit(true, false, false, true, CORE_WRITER);
        emit RawAction(
            address(vault), _action(HLConstants.CANCEL_ORDER_BY_OID_ACTION, abi.encode(HYPE_PERP, uint64(42)))
        );
        vm.prank(keeper);
        vault.emergencyCancel(HYPE_PERP, 42);
    }
}

contract FactoryEdgeCasesTest is VaultTestBase {
    function _expectInvalid(VaultParams memory params, string memory field) internal {
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, field));
        factory.createVault{value: CREATION_FEE}(params, SEED);
    }

    function test_rejectsEveryBadParam() public {
        VaultParams memory p = _params(TradingMode.Agent);
        p.name = "";
        _expectInvalid(p, "name");

        p = _params(TradingMode.Agent);
        p.name = "0123456789012345678901234567890123456789012345678";
        _expectInvalid(p, "name");

        p = _params(TradingMode.Agent);
        p.symbol = "";
        _expectInvalid(p, "symbol");

        p = _params(TradingMode.Agent);
        p.symbol = "TOOLONGSYMBOL";
        _expectInvalid(p, "symbol");

        p = _params(TradingMode.Agent);
        p.closeFeeBps = 101;
        _expectInvalid(p, "closeFeeBps");

        p = _params(TradingMode.Agent);
        p.minLeaderShareBps = 10_001;
        _expectInvalid(p, "minLeaderShareBps");

        p = _params(TradingMode.Agent);
        p.maxDrawdownBps = 0;
        _expectInvalid(p, "maxDrawdownBps");

        p = _params(TradingMode.Agent);
        p.maxDrawdownBps = 10_001;
        _expectInvalid(p, "maxDrawdownBps");

        p = _params(TradingMode.Strict);
        p.priceBandBps = 0;
        _expectInvalid(p, "priceBandBps");

        p = _params(TradingMode.Strict);
        p.priceBandBps = 1001;
        _expectInvalid(p, "priceBandBps");

        p = _params(TradingMode.Strict);
        p.maxOrderNotionalBps = 0;
        _expectInvalid(p, "maxOrderNotionalBps");
    }

    function test_agentModeIgnoresStrictOnlyParams() public {
        VaultParams memory p = _params(TradingMode.Agent);
        p.priceBandBps = 0;
        p.maxOrderNotionalBps = 0;
        p.markets = new uint32[](0);
        vm.prank(leader);
        factory.createVault{value: CREATION_FEE}(p, SEED);
    }

    function test_registryAndFeeRouterSetter() public {
        OpenVault a = _createVault(TradingMode.Agent);
        OpenVault b = _createVault(TradingMode.Strict);
        assertEq(factory.vaultCount(), 2);
        address[] memory all = factory.vaults();
        assertEq(all[0], address(a));
        assertEq(all[1], address(b));

        address payable newRouter = payable(makeAddr("newRouter"));
        vm.prank(alice);
        vm.expectRevert();
        factory.setFeeRouter(newRouter);

        vm.startPrank(owner);
        vm.expectRevert(VaultFactory.ZeroAddress.selector);
        factory.setFeeRouter(payable(address(0)));
        factory.setFeeRouter(newRouter);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "platformFeeShareBps"));
        factory.setPlatformFeeShare(5001);
        vm.stopPrank();

        _createVault(TradingMode.Agent);
        assertEq(newRouter.balance, CREATION_FEE, "new vaults pay the new router");
    }

    function test_ownerPausesCreationAndModes() public {
        vm.startPrank(owner);
        factory.setCreationPaused(true);
        vm.stopPrank();
        vm.prank(leader);
        vm.expectRevert(VaultFactory.CreationPaused.selector);
        factory.createVault{value: CREATION_FEE}(_params(TradingMode.Agent), SEED);

        vm.startPrank(owner);
        factory.setCreationPaused(false);
        factory.setModeEnabled(TradingMode.Strict, false);
        vm.stopPrank();
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.ModeDisabled.selector, TradingMode.Strict));
        factory.createVault{value: CREATION_FEE}(_params(TradingMode.Strict), SEED);
        _createVault(TradingMode.Agent);

        vm.prank(alice);
        vm.expectRevert();
        factory.setCreationPaused(true);
    }

    function test_ownerTightensLimitsWithinHardCaps() public {
        FactoryLimits memory limits = factory.limits();
        limits.maxPerformanceFeeBps = 3000;
        limits.minLeaderShareBps = 500;
        vm.prank(owner);
        factory.setLimits(limits);

        VaultParams memory p = _params(TradingMode.Agent);
        p.minLeaderShareBps = 500;
        p.performanceFeeBps = 3500;
        _expectInvalid(p, "performanceFeeBps");
        p.performanceFeeBps = 3000;
        p.minLeaderShareBps = 100;
        _expectInvalid(p, "minLeaderShareBps");

        limits.minSeed = 2000e6;
        vm.prank(owner);
        factory.setLimits(limits);
        p.minLeaderShareBps = 500;
        _expectInvalid(p, "seed");

        limits.maxPerformanceFeeBps = 6000;
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "maxPerformanceFeeBps"));
        factory.setLimits(limits);
    }

    function test_constructorGuards() public {
        address implementation = factory.implementation();
        vm.expectRevert(VaultFactory.ZeroAddress.selector);
        new VaultFactory(
            address(0),
            owner,
            payable(address(feeRouter)),
            0,
            0,
            0,
            0,
            address(0),
            0,
            address(referralRouter),
            _referralShares(),
            0
        );
        vm.expectRevert(VaultFactory.ZeroAddress.selector);
        new VaultFactory(
            implementation,
            owner,
            payable(address(0)),
            0,
            0,
            0,
            0,
            address(0),
            0,
            address(referralRouter),
            _referralShares(),
            0
        );
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "platformFeeShareBps"));
        new VaultFactory(
            implementation,
            owner,
            payable(address(feeRouter)),
            0,
            0,
            5001,
            0,
            address(0),
            0,
            address(referralRouter),
            _referralShares(),
            0
        );
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "platformEntryFeePpm"));
        new VaultFactory(
            implementation,
            owner,
            payable(address(feeRouter)),
            0,
            0,
            0,
            10_001,
            address(0),
            0,
            address(referralRouter),
            _referralShares(),
            0
        );
        VaultFactory withEntryFee = new VaultFactory(
            implementation,
            owner,
            payable(address(feeRouter)),
            0,
            0,
            0,
            5,
            address(0),
            0,
            address(referralRouter),
            _referralShares(),
            0
        );
        assertEq(withEntryFee.platformEntryFeePpm(), 5);
        vm.expectRevert(VaultFactory.ZeroAddress.selector);
        new VaultFactory(
            implementation,
            owner,
            payable(address(feeRouter)),
            0,
            0,
            0,
            0,
            address(0),
            0,
            address(0),
            _referralShares(),
            0
        );
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "referralPerfShareBps"));
        new VaultFactory(
            implementation,
            owner,
            payable(address(feeRouter)),
            0,
            0,
            0,
            0,
            address(0),
            0,
            address(referralRouter),
            ReferralShares({creationBps: 0, entryBps: 0, perfBps: 10_001, tradeBps: 0}),
            0
        );
    }

    function test_platformEntryFee_goesToFeeRouterForNewVaultsOnly() public {
        OpenVault before = _createVault(TradingMode.Agent);

        vm.prank(alice);
        vm.expectRevert();
        factory.setPlatformEntryFee(3000);
        vm.startPrank(owner);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "platformEntryFeePpm"));
        factory.setPlatformEntryFee(10_001);
        factory.setPlatformEntryFee(3000);
        vm.stopPrank();

        OpenVault vault = _createVault(TradingMode.Agent);
        uint256 price = vault.sharePrice();
        uint256 shares = _deposit(vault, alice, 1000e6);
        assertEq(usdc.balanceOf(address(feeRouter)), 3e6, "0.3% of the deposit to the platform");
        assertEq(shares, 997e6 * PRICE_SCALE / price, "shares for what stays in the vault");
        assertEq(vault.netAssets(), int256(SEED - 1e6 + 997e6));
        assertEq(vault.sharePrice(), price, "the fee leaves the vault, holders are not diluted");

        _deposit(before, alice, 1000e6);
        assertEq(usdc.balanceOf(address(feeRouter)), 3e6, "a vault created earlier keeps no platform fee");
    }

    function test_feeRouterRedeemsEarnedShares() public {
        OpenVault vault = _createVault(TradingMode.Agent);
        uint256 shares = _deposit(vault, alice, 1000e6);
        _setPerpBalance(vault, hyperCore.readPerpBalance(address(vault), 0) + 500e6);
        _withdraw(vault, alice, shares); // pays the performance fee on her gain
        uint256 platformShares = vault.balanceOf(address(feeRouter));
        assertGt(platformShares, 0);

        vm.prank(alice);
        vm.expectRevert();
        feeRouter.redeemVaultShares(vault, platformShares, 0, new uint32[](0));

        vm.prank(owner);
        uint256 id = feeRouter.redeemVaultShares(vault, platformShares, 0, new uint32[](0));
        assertTrue(_processUntilPaid(vault, id, new uint32[](0), 3), "free margin on Core covers it");
        assertEq(vault.withdrawal(id).owner, address(feeRouter));
        assertEq(usdc.balanceOf(address(feeRouter)), _paidAssets(vault, id));
    }
}
