// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";

import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {OpenVault} from "../src/OpenVault.sol";
import {IOpenVault} from "../src/interfaces/IOpenVault.sol";
import {CoreOrders} from "../src/libraries/CoreOrders.sol";
import {TradingMode, VaultParams} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

contract StrictModeTest is VaultTestBase {
    /// @dev 25 USD in CoreWriter format (1e8 * human price).
    uint64 internal constant PX = 25e8;

    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        vault = _createVault(TradingMode.Strict);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
    }

    function test_placeOrder_forwardsCheckedOrder() public {
        bytes memory args = abi.encode(HYPE_PERP, true, PX, uint64(1e8), false, uint8(3), uint128(7));
        vm.expectEmit(true, false, false, true, CORE_WRITER);
        emit RawAction(address(vault), _action(HLConstants.LIMIT_ORDER_ACTION, args));
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, 1e8, false, 3, 7);
    }

    /// @dev The trading key places and cancels orders without the leader's wallet, gets its gas HYPE in the same
    ///      transaction, and can do nothing else; it stops at its expiry and when revoked.
    function test_traderKey_tradesOnlyUntilExpiry() public {
        address key = makeAddr("traderKey");
        uint64 expiry = uint64(block.timestamp + 7 days);
        vm.deal(leader, 1 ether);
        vm.prank(leader);
        vault.setTrader{value: 0.02 ether}(key, expiry);
        assertEq(key.balance, 0.02 ether, "gas HYPE sent along");
        assertEq(vault.trader(), key);

        vm.startPrank(key);
        vault.placeOrder(HYPE_PERP, true, PX, 1e8, false, 3, 7);
        vault.cancelOrder(HYPE_PERP, 7);
        vault.moveUsdc(1e6, false);
        // Nothing else: no settings, no keys, no other trader.
        vm.expectRevert(IOpenVault.NotLeader.selector);
        vault.setTrader(key, expiry);
        vm.expectRevert(IOpenVault.NotLeader.selector);
        vault.addPerpDex(1);
        vm.expectRevert(IOpenVault.NotLeader.selector);
        vault.deployToCore();
        vm.stopPrank();

        vm.warp(expiry);
        vm.prank(key);
        vm.expectRevert(IOpenVault.NotLeader.selector);
        vault.placeOrder(HYPE_PERP, true, PX, 1e8, false, 3, 8);

        vm.prank(leader);
        vault.setTrader(key, uint64(block.timestamp + 1 days));
        vm.prank(leader);
        vault.setTrader(address(0), 0);
        vm.prank(key);
        vm.expectRevert(IOpenVault.NotLeader.selector);
        vault.placeOrder(HYPE_PERP, true, PX, 1e8, false, 3, 9);
    }

    function test_traderKey_onlyLeaderStrictAndBoundedExpiry() public {
        address key = makeAddr("traderKey");
        vm.prank(alice);
        vm.expectRevert(IOpenVault.NotLeader.selector);
        vault.setTrader(alice, uint64(block.timestamp + 1 days));

        uint64 tooLong = uint64(block.timestamp + factory.tunables().maxTraderTtl + 1);
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.InvalidTraderExpiry.selector, tooLong));
        vault.setTrader(key, tooLong);

        OpenVault agentVault = _createVault(TradingMode.Agent);
        vm.prank(leader);
        vm.expectRevert(IOpenVault.WrongMode.selector);
        agentVault.setTrader(key, uint64(block.timestamp + 1 days));
    }

    function test_placeOrder_rejectsPriceOutsideBand() public {
        uint64 tooHigh = PX * 102 / 100;
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.PriceOutOfBand.selector, tooHigh, uint256(PX)));
        vault.placeOrder(HYPE_PERP, true, tooHigh, 1e8, false, 3, 0);
    }

    function test_placeOrder_rejectsUnlistedMarket() public {
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.MarketNotAllowed.selector, uint32(0)));
        vault.placeOrder(0, true, PX, 1e8, false, 3, 0);
    }

    function test_placeOrder_capsNotional() public {
        // NAV 999, cap 50% = 499.5 USD; 30 HYPE at 25 = 750 USD.
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.OrderTooLarge.selector, 750e6, 499.5e6));
        vault.placeOrder(HYPE_PERP, true, PX, 30e8, false, 3, 0);

        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, false, PX, 30e8, true, 3, 0);
    }

    function test_marketsAreFixedAtCreation_onlyValidatorPerps() public {
        VaultParams memory params = _params(TradingMode.Strict);
        params.markets = new uint32[](3);
        params.markets[0] = 0;
        params.markets[1] = HYPE_PERP;
        params.markets[2] = HYPE_PERP; // duplicates collapse
        OpenVault fixedList = _createVault(params);
        assertTrue(fixedList.isMarket(0));
        assertEq(_markets(fixedList).length, 2);

        // A spot pair (10000 + index) or a HIP-3 perp (100000 + ...) is refused.
        uint32[2] memory refused = [uint32(10_000 + 107), uint32(110_003)];
        for (uint256 i = 0; i < refused.length; i++) {
            params.markets[2] = refused[i];
            vm.prank(leader);
            vm.expectRevert(abi.encodeWithSelector(IOpenVault.MarketNotAllowed.selector, refused[i]));
            factory.createVault{value: CREATION_FEE}(params, SEED);
        }
    }

    function test_agentFunctionsDisabled() public {
        vm.prank(leader);
        vm.expectRevert(IOpenVault.WrongMode.selector);
        vault.setAgent(agent);
    }
}

contract CoreOrdersTest is VaultTestBase {
    function test_roundPrice_validTicks() public pure {
        // 5 significant figures.
        assertEq(CoreOrders.roundPrice(25.123456e8, 4, false), 25.123e8);
        assertEq(CoreOrders.roundPrice(25.123456e8, 4, true), 25.124e8);
        // Integer prices above 5 digits.
        assertEq(CoreOrders.roundPrice(97_123.456e8, 1, false), 97_123e8);
        // Decimal limit beats significant figures for small szDecimals headroom.
        assertEq(CoreOrders.roundPrice(1.23456e8, 1, false), 1.2e8);
        // Already valid stays.
        assertEq(CoreOrders.roundPrice(24.5e8, 4, false), 24.5e8);
    }
}

contract EmergencyTest is VaultTestBase {
    OpenVault internal vault;
    uint256 internal aliceShares;

    function setUp() public override {
        super.setUp();
        vault = _createVault(TradingMode.Agent);
        aliceShares = _deposit(vault, alice, 1000e6);
        // ~1500 USDC margin on Core, the rest back on HyperEVM.
        _keepOnEvm(vault, 498e6);
    }

    function test_trigger_requiresACondition() public {
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.EmergencyConditionNotMet.selector);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
    }

    function test_trigger_onDrawdown_needsItToHold() public {
        // Core account loses 900 of ~1501: NAV ~1999 -> ~1099, a 45% drop.
        _setPerpBalance(vault, 601e6);
        vm.prank(keeper);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        assertFalse(vault.emergency(), "first sighting only");
        assertGt(vault.drawdownSeenAt(), 0);

        // Too early: a one-block dip cannot stop the vault; the call only records another sighting.
        vm.prank(keeper);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        assertFalse(vault.emergency(), "too early");

        // Sightings no more than PRICE_CONFIRM_DELAY / 4 apart, spanning PRICE_CONFIRM_DELAY.
        _sightUntil(vault, vault.drawdownSeenAt() + vault.PRICE_CONFIRM_DELAY() - vault.PRICE_CONFIRM_DELAY() / 4);
        assertFalse(vault.emergency(), "still too early");
        vm.warp(vault.drawdownSeenAt() + vault.PRICE_CONFIRM_DELAY());
        vm.expectEmit(true, false, false, true, CORE_WRITER);
        emit RawAction(address(vault), _action(HLConstants.ADD_API_WALLET_ACTION, abi.encode(_revoked(1), "leader")));
        vm.prank(keeper);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        assertTrue(vault.emergency());
        assertEq(vault.agent(), _revoked(1));

        vm.prank(bob);
        vm.expectRevert(IOpenVault.EmergencyActive.selector);
        vault.deposit(100e6, type(uint256).max);
        vm.prank(leader);
        vm.expectRevert(IOpenVault.EmergencyActive.selector);
        vault.setAgent(agent);
    }

    function test_trigger_drawdownOff_neverStops() public {
        VaultParams memory params = _params(TradingMode.Agent);
        params.maxDrawdownBps = 10_000;
        OpenVault off = _createVault(params);
        _deposit(off, alice, 1000e6);
        // The account loses almost everything: no drawdown stop, only the leader or an unpaid withdrawal can stop it.
        _setPerpBalance(off, 50e6);
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.EmergencyConditionNotMet.selector);
        off.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        vm.warp(block.timestamp + 2 days);
        off.checkpoint();
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.EmergencyConditionNotMet.selector);
        off.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        assertEq(off.drawdownSeenAt(), 0);
    }

    function test_trigger_drawdownThatRecovers_resets() public {
        _setPerpBalance(vault, 601e6);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        _setPerpBalance(vault, 1501e6);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        assertGt(vault.drawdownSeenAt(), 0, "one reading above the limit is not enough");
        _nextBlocks(_creditBlocks());
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        assertEq(vault.drawdownSeenAt(), 0, "the dip is forgotten");
        vm.warp(block.timestamp + vault.PRICE_CONFIRM_DELAY());
        vm.expectRevert(IOpenVault.EmergencyConditionNotMet.selector);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
    }

    function test_trigger_slowBleedUnderTheDailyLimit_isCaughtFromThePeak() public {
        // 15% a day stays under the 20% daily limit, but 40% below the highest daily checkpoint trips the stop.
        uint256 nav = uint256(vault.netAssets());
        for (uint256 day = 0; day < 3; day++) {
            vm.warp(block.timestamp + vault.DRAWDOWN_WINDOW());
            vault.checkpoint();
            nav = nav * 85 / 100;
            _setPerpBalance(vault, uint64(nav - 498e6));
            vm.expectRevert();
            vm.prank(keeper);
            this.tryTrigger();
        }
        // Day four: 0.85^4 = 52% of the peak, more than twice the 20% limit below it.
        vm.warp(block.timestamp + vault.DRAWDOWN_WINDOW());
        vault.checkpoint();
        _setPerpBalance(vault, uint64(nav * 85 / 100 - 498e6));
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        _sightUntil(vault, block.timestamp + vault.PRICE_CONFIRM_DELAY());
        assertTrue(vault.emergency());
    }

    /// @dev Triggers and confirms with sightings PRICE_CONFIRM_DELAY / 4 apart (reverts if the condition is not met).
    function tryTrigger() external {
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        _sightUntil(vault, block.timestamp + vault.PRICE_CONFIRM_DELAY());
        if (!vault.emergency()) revert("not stopped");
    }

    function test_trigger_twoSightingsTooFarApart_restart() public {
        _setPerpBalance(vault, 601e6);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        uint256 first = vault.drawdownSeenAt();
        vm.warp(block.timestamp + vault.PRICE_CONFIRM_DELAY());
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        assertFalse(vault.emergency(), "a gap means nobody saw the price stay down");
        assertGt(vault.drawdownSeenAt(), first, "the confirmation starts again");
    }

    function test_trigger_onOverdueWithdrawal() public {
        // All margin on HyperCore is in use: nothing free to send back for Alice.
        _openHypeLong(vault, 300e8);
        vm.mockCall(HLConstants.WITHDRAWABLE_PRECOMPILE_ADDRESS, abi.encode(address(vault)), abi.encode(uint64(0)));
        uint256 id = _withdraw(vault, alice, aliceShares);
        _nextBlocks(2);
        assertFalse(_paid(vault, id));
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.EmergencyConditionNotMet.selector);
        vault.triggerEmergency(id, new uint32[](0), new uint32[](0), new uint64[](0));

        vm.warp(block.timestamp + vault.WITHDRAWAL_GRACE());
        vm.prank(keeper);
        vault.triggerEmergency(id, new uint32[](0), new uint32[](0), new uint64[](0));
        assertTrue(vault.emergency());
    }

    function test_unclaimedPayout_isNotOverdue() public {
        // The USDC is there; nobody calls processWithdrawal for a day. That must not stop the vault.
        uint256 id = _requestWithdrawal(vault, alice, aliceShares / 4);
        _settle(vault);
        vault.processWithdrawal(id, new uint32[](0));
        if (!_paid(vault, id)) {
            _nextBlocks(2);
            deal(address(usdc), address(vault), usdc.balanceOf(address(vault)) + _paidAssets(vault, id));
        }
        vm.warp(block.timestamp + vault.WITHDRAWAL_GRACE() + 1);
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.EmergencyConditionNotMet.selector);
        vault.triggerEmergency(id, new uint32[](0), new uint32[](0), new uint64[](0));
    }

    function test_emergency_everyoneExitsWithoutLeader() public {
        vm.prank(leader);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));

        // No withdrawal one by one after a stop: anyone runs the distribution, which pays everyone at one price.
        vm.prank(alice);
        vm.expectRevert(IOpenVault.EmergencyActive.selector);
        vault.withdraw(aliceShares, 0, new uint32[](0));
        uint256 before = usdc.balanceOf(alice);
        _distributeAll(vault, 10);
        assertApproxEqAbs(usdc.balanceOf(alice) - before, 1000e6, 2);
    }

    function test_withdrawFromCore_onlyLeaderOutsideEmergency() public {
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.NotLeader.selector);
        vault.withdrawFromCore(10e6);
    }

    function test_emergencyClose_contractSizesAndPricesTheSteps() public {
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        _openHypeLong(vault, 20e8);
        uint32[] memory hype = new uint32[](1);
        hype[0] = HYPE_PERP;
        vm.expectRevert(IOpenVault.NotEmergency.selector);
        vault.emergencyClose(hype);

        vm.prank(leader);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));

        // All of the 20 HYPE long, no lower than 0.5% under the 25 USD oracle and mark.
        bytes memory args = abi.encode(HYPE_PERP, false, uint64(24.875e8), uint64(20e8), true, uint8(3), uint128(0));
        vm.expectEmit(true, false, false, true, CORE_WRITER);
        emit RawAction(address(vault), _action(HLConstants.LIMIT_ORDER_ACTION, args));
        vm.prank(keeper);
        vault.emergencyClose(hype);

        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.NotReady.selector, block.timestamp + 1 minutes));
        vault.emergencyClose(hype);

        // The band widens with time, capped at 5%.
        vm.warp(block.timestamp + 100 hours);
        _nextBlocks(2);
        uint256 band;
        vm.recordLogs();
        vault.emergencyClose(hype);
        (,, band) = _lastCloseStep();
        assertEq(band, vault.EMERGENCY_PRICE_BAND_BPS());
    }

    function _lastCloseStep() internal returns (address caller, uint256 closed, uint256 band) {
        bytes32 topic = IOpenVault.EmergencyCloseStep.selector;
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i = logs.length; i > 0; i--) {
            if (logs[i - 1].topics[0] == topic) {
                caller = address(uint160(uint256(logs[i - 1].topics[1])));
                (closed, band) = abi.decode(logs[i - 1].data, (uint256, uint256));
                return (caller, closed, band);
            }
        }
    }

    function test_revokeAgent_anyoneCanResendInAStop() public {
        vm.expectRevert(IOpenVault.NotEmergency.selector);
        vault.revokeAgent();
        vm.prank(leader);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        vm.expectEmit(true, false, false, true, CORE_WRITER);
        emit RawAction(address(vault), _action(HLConstants.ADD_API_WALLET_ACTION, abi.encode(_revoked(2), "leader")));
        vm.prank(keeper);
        vault.revokeAgent();
    }

    /// @dev The fresh address the `n`-th revocation registers in this block (OpenVaultBase._revokeAgent).
    function _revoked(uint32 n) internal view returns (address) {
        return
            address(uint160(uint256(keccak256(abi.encode(address(vault), "revoked", n, blockhash(block.number - 1))))));
    }
}
