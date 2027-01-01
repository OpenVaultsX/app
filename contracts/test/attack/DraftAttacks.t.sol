// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 18, attacks that held: the draft entry points that do not run `_whenActivated` change no share,
///         and the list cannot grow after the start by any path.
contract DraftAttacksTest is VaultTestBase {
    address internal outsider = makeAddr("outsider");

    function setUp() public override {
        super.setUp();
        vm.prank(owner);
        factory.setHip3Dex(1, true);
        _allowSpot(HYPE_SPOT);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), 25e6);
    }

    function _draft() internal returns (OpenVault vault) {
        VaultParams memory p = _params(TradingMode.Strict);
        p.markets = new uint32[](1);
        p.markets[0] = HYPE_PERP;
        vm.prank(leader);
        vault = OpenVault(payable(factory.createVault{value: CREATION_FEE}(p, SEED)));
        _nextBlocks(2);
    }

    function _one(uint32 a) internal pure returns (uint32[] memory l) {
        l = new uint32[](1);
        l[0] = a;
    }

    /// @notice Every non-activating entry point on a draft (anyone's and the leader's) leaves the supply and the
    ///         holders as created; start then does not cut the leader.
    function test_R18_held_unguardedEntriesOnDraft() public {
        OpenVault vault = _draft();
        uint256 supply = vault.totalSupply();
        uint256 lead = vault.balanceOf(leader);
        vm.startPrank(leader);
        vault.listMarkets(_one(HYPE_SPOT_ASSET));
        vault.listMarkets(_one(110_000));
        vault.addPerpDex(1);
        vault.trackSpot(HYPE_TOKEN, HYPE_SPOT);
        vault.setTrader(outsider, uint64(block.timestamp + 1 hours));
        vm.stopPrank();
        vm.deal(outsider, 1 ether);
        vm.startPrank(outsider);
        vault.fundCoreGas{value: 0.1 ether}();
        vm.expectRevert();
        vault.sellUntrackedSpot(HYPE_TOKEN, HYPE_SPOT);
        vm.expectRevert(IOpenVault.ZeroAmount.selector);
        vault.claimHeld(outsider);
        vm.expectRevert(IOpenVault.NotEmergency.selector);
        vault.emergencyClose(new uint32[](0));
        vm.expectRevert(IOpenVault.NotEmergency.selector);
        vault.emergencyCancel(HYPE_PERP, 1);
        // The trading key cannot list nor start.
        vm.expectRevert(IOpenVault.NotLeader.selector);
        vault.listMarkets(_one(HYPE_PERP + 1));
        vm.stopPrank();
        _nextBlocks(1);
        vm.prank(outsider);
        try vault.prune(HYPE_SPOT_ASSET) {} catch {}
        assertEq(vault.totalSupply(), supply);
        assertEq(vault.balanceOf(outsider), 0);
        assertEq(vault.holderCount(), 1);

        vm.prank(leader);
        vault.start();
        assertEq(vault.balanceOf(leader), lead, "no cut");
        // After the start nothing appends: listMarkets, addPerpDex of an unlisted dex, trackSpot of an unlisted pair,
        // reactivate of an unlisted market.
        vm.prank(owner);
        factory.setHip3Dex(2, true);
        vm.startPrank(leader);
        vm.expectRevert(IOpenVault.AlreadyStarted.selector);
        vault.listMarkets(_one(HYPE_PERP + 1));
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.MarketNotAllowed.selector, uint32(2)));
        vault.addPerpDex(2);
        vm.stopPrank();
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.MarketNotAllowed.selector, uint32(120_000)));
        vault.reactivate(120_000);
        assertEq(_markets(vault).length, 3);
    }

    /// @notice A vault whose traded perp was appended in the draft: deposit, trade it, withdraw (the closing round
    ///         reaches it), stop and distribute.
    function test_R18_held_appendedMarket_queueAndStop() public {
        VaultParams memory p = _params(TradingMode.Strict);
        p.markets = new uint32[](1);
        p.markets[0] = HYPE_SPOT_ASSET;
        vm.prank(leader);
        OpenVault vault = OpenVault(payable(factory.createVault{value: CREATION_FEE}(p, SEED)));
        _approveVault(vault, alice);
        _nextBlocks(2);
        vm.prank(leader);
        vault.listMarkets(_one(HYPE_PERP));
        vm.prank(leader);
        vault.start();
        uint256 shares = _deposit(vault, alice, 1000e6);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 5);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, 25.25e8, 10e8, false, 3, 0);
        _nextBlocks(3);
        assertTrue(
            PrecompileLib.position(address(vault), uint16(HYPE_PERP)).szi != 0, "a position on the appended perp"
        );
        _withdraw(vault, alice, shares / 2);
        _stop(vault);
        _distributeAll(vault, 10);
        assertTrue(vault.emergency(), "stopped and distributed");
    }
}
