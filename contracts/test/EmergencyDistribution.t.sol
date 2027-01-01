// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Vm} from "forge-std/Vm.sol";

import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../src/OpenVault.sol";
import {IOpenVault} from "../src/interfaces/IOpenVault.sol";
import {PRICE_SCALE} from "../src/types/Constants.sol";
import {TradingMode, VaultParams, Withdrawal} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

/// @notice The emergency stop closes everything at once, and `distribute` pays every holder at one final price.
contract EmergencyDistributionTest is VaultTestBase {
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        VaultParams memory params = _params(TradingMode.Strict);
        params.performanceFeeBps = 0;
        vault = _createVault(params);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
    }

    /// @dev Deposits for `count` new holders, `amount` each.
    function _holders(uint256 count, uint256 amount) internal returns (address[] memory list) {
        list = new address[](count);
        for (uint256 i = 0; i < count; i++) {
            list[i] = address(uint160(0xD000 + i));
            _fund(list[i], amount);
            _approveVault(vault, list[i]);
            vm.prank(list[i]);
            vault.deposit(amount, type(uint256).max);
        }
        _nextBlocks(_creditBlocks());
    }

    function test_stop_closesEverythingInOneTransaction() public {
        _deposit(vault, alice, 1000e6);
        _openHypeLong(vault, 40e8);
        assertEq(_szi(vault, HYPE_PERP), 40e8 / 1e6);

        uint32[] memory cancelAssets = new uint32[](1);
        uint64[] memory cancelOids = new uint64[](1);
        (cancelAssets[0], cancelOids[0]) = (HYPE_PERP, 42);
        vm.recordLogs();
        vm.prank(leader);
        vault.triggerEmergency(0, new uint32[](0), cancelAssets, cancelOids);
        // The resting order is cancelled before the close, which takes all of the position.
        Vm.Log[] memory logs = vm.getRecordedLogs();
        (uint256 cancelAt, uint256 closeAt) = (type(uint256).max, type(uint256).max);
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != CORE_WRITER) continue;
            bytes memory data = abi.decode(logs[i].data, (bytes));
            uint24 kind = (uint24(uint8(data[1])) << 16) | (uint24(uint8(data[2])) << 8) | uint24(uint8(data[3]));
            if (kind == HLConstants.CANCEL_ORDER_BY_OID_ACTION && cancelAt == type(uint256).max) cancelAt = i;
            if (kind == HLConstants.LIMIT_ORDER_ACTION && closeAt == type(uint256).max) closeAt = i;
        }
        assertLt(cancelAt, closeAt, "cancel first, then close");
        _nextBlocks(1);
        assertEq(_szi(vault, HYPE_PERP), 0, "the whole position closed by the stop");
    }

    function test_stop_partialFillsReclosedByAnyone() public {
        _deposit(vault, alice, 1000e6);
        _openHypeLong(vault, 40e8);
        _stop(vault);
        // The mark drops 4% before the IOC lands: below its limit (0.5% under 25), it does not fill.
        CoreSimulatorLib.setMarkPx(HYPE_PERP, 240_000);
        _nextBlocks(1);
        assertEq(_szi(vault, HYPE_PERP), 4000, "nothing filled");

        _nextBlocks(_creditBlocks() + 1);
        vm.expectRevert(IOpenVault.PositionsOpen.selector);
        vault.distribute(10);

        // Anyone closes the rest once the step delay passed, off the oracle and mark now.
        _mockOraclePx(HYPE_PERP, 240_000);
        vm.prank(keeper);
        vm.expectRevert();
        vault.emergencyClose(new uint32[](0));
        vm.warp(block.timestamp + vault.EMERGENCY_STEP_DELAY());
        vm.prank(keeper);
        vault.emergencyClose(new uint32[](0));
        _nextBlocks(1);
        assertEq(_szi(vault, HYPE_PERP), 0, "the rest closed");
        _distributeAll(vault, 10);
    }

    function test_distribute_batchesPayEveryHolderProRata() public {
        address[] memory list = _holders(5, 1000e6);
        _openHypeLong(vault, 100e8);
        _stop(vault);
        uint256[] memory shares = new uint256[](list.length);
        uint256[] memory before = new uint256[](list.length);
        for (uint256 i = 0; i < list.length; i++) {
            (shares[i], before[i]) = (vault.balanceOf(list[i]), usdc.balanceOf(list[i]));
        }
        uint256 calls = _distributeAll(vault, 2);
        assertGe(calls, 3, "six holders, two per call");
        uint256 paidPerShare = vault.paidPerShare();
        for (uint256 i = 0; i < list.length; i++) {
            // One rounding per round.
            assertApproxEqAbs(
                usdc.balanceOf(list[i]) - before[i], shares[i] * paidPerShare / PRICE_SCALE, 3, "pro rata"
            );
            assertEq(vault.holderPaidPerShare(list[i]), paidPerShare, "paid every round");
        }
        assertLt(vault.idleAssets(), vault.DUST_USD(), "nothing worth a round left");
    }

    /// @notice The leader stops the vault at once; the positions close with slippage. Leader and depositor are paid
    ///         the same price per share, whoever calls first: each bears the closing cost pro rata, nobody more.
    function test_distribute_leaderAndDepositorsSamePrice() public {
        uint256 aliceShares = _deposit(vault, alice, 3000e6);
        _openHypeLong(vault, 120e8);
        uint256 priceBefore = vault.sharePrice();
        uint256 leaderShares = vault.balanceOf(leader);
        _stop(vault);
        // The close fills 0.3% under the mark it was priced at: a cost for the vault.
        CoreSimulatorLib.setMarkPx(HYPE_PERP, 249_250);
        _nextBlocks(1);
        assertEq(_szi(vault, HYPE_PERP), 0);

        (uint256 leaderBefore, uint256 aliceBefore) = (usdc.balanceOf(leader), usdc.balanceOf(alice));
        _distributeAll(vault, 1);
        uint256 leaderGot = usdc.balanceOf(leader) - leaderBefore;
        uint256 aliceGot = usdc.balanceOf(alice) - aliceBefore;
        assertLt(vault.paidPerShare(), priceBefore, "the closing cost is in the payout");
        assertApproxEqRel(
            leaderGot * PRICE_SCALE / leaderShares, aliceGot * PRICE_SCALE / aliceShares, 1e9, "one price for all"
        );
    }

    function test_distribute_blacklistedHolderDoesNotBlock() public {
        uint256 aliceShares = _deposit(vault, alice, 1000e6);
        uint256 bobShares = _deposit(vault, bob, 1000e6);
        _stop(vault);
        vm.mockCallRevert(address(usdc), abi.encodeWithSelector(IERC20.transfer.selector, alice), "blacklisted");
        uint256 bobBefore = usdc.balanceOf(bob);
        _distributeAll(vault, 10);
        vm.clearMockedCalls();
        uint256 price = vault.paidPerShare();
        assertApproxEqAbs(usdc.balanceOf(bob) - bobBefore, bobShares * price / PRICE_SCALE, 3, "bob paid");
        assertApproxEqAbs(vault.unclaimed(alice), aliceShares * price / PRICE_SCALE, 3, "alice's payout held for her");

        uint256 held = vault.unclaimed(alice);
        address other = makeAddr("aliceOther");
        vm.prank(alice);
        vault.claimHeld(other);
        assertEq(usdc.balanceOf(other), held);
    }

    function test_distribute_refusedWhilePositionsOpen() public {
        OpenVault agentVault = _createVault(TradingMode.Agent);
        _deposit(agentVault, alice, 1000e6);
        _openHypeLong(agentVault, 40e8);
        // An Agent-mode stop that lists no market leaves the position open.
        vm.prank(leader);
        agentVault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        _nextBlocks(_creditBlocks() + 1);
        vm.expectRevert(IOpenVault.PositionsOpen.selector);
        agentVault.distribute(10);
        assertEq(agentVault.paidPerShare(), 0);

        uint32[] memory hype = new uint32[](1);
        hype[0] = HYPE_PERP;
        agentVault.emergencyClose(hype);
        _distributeAll(agentVault, 10);
    }

    function test_distribute_cannotPayTwice() public {
        _deposit(vault, alice, 1000e6);
        _stop(vault);
        _distributeAll(vault, 10);
        uint256 aliceAfter = usdc.balanceOf(alice);
        uint256 cash = usdc.balanceOf(address(vault));
        assertEq(vault.distribute(10), 0, "nobody left to pay");
        _nextBlocks(_creditBlocks() + 1);
        assertEq(vault.distribute(10), 0);
        assertEq(usdc.balanceOf(alice), aliceAfter);
        assertEq(usdc.balanceOf(address(vault)), cash);
    }

    function test_distribute_honoursWithdrawalsRequestedBeforeTheStop() public {
        uint256 bobShares = _deposit(vault, bob, 1000e6);
        _deposit(vault, alice, 1000e6);
        _openHypeLong(vault, 60e8);
        vm.prank(bob);
        uint256 id = vault.withdraw(bobShares / 20, 0, new uint32[](0));
        assertFalse(_paid(vault, id), "waits for its USDC");
        // Bob's shares wait in the queue; the leader stops the vault before they are paid: the distribution pays
        // them with the rest of his, as any holder's (the queue pays nothing after a stop).
        _nextBlocks(2);
        _stop(vault);

        vm.prank(alice);
        vm.expectRevert(IOpenVault.EmergencyActive.selector);
        vault.withdraw(1, 0, new uint32[](0));

        uint256 bobBefore = usdc.balanceOf(bob);
        _distributeAll(vault, 10);
        Withdrawal memory w = vault.withdrawal(id);
        assertEq(w.paidShares, 0, "the queue paid nothing after the stop");
        assertEq(vault.balanceOf(bob), bobShares, "every share still his, the locked ones too");
        assertApproxEqAbs(
            usdc.balanceOf(bob) - bobBefore,
            vault.balanceOf(bob) * vault.paidPerShare() / PRICE_SCALE,
            3,
            "his shares' part of each round, the locked ones among them, like everyone's"
        );
    }

    function test_distribute_crystallisesThePerformanceFee() public {
        VaultParams memory params = _params(TradingMode.Strict);
        OpenVault feeVault = _createVault(params);
        uint256 shares = _deposit(feeVault, alice, 1000e6);
        // The account gains 50%.
        uint64 perp = hyperCore.readPerpBalance(address(feeVault), 0);
        _setPerpBalance(feeVault, perp + uint64(uint256(feeVault.netAssets()) / 2));
        _stop(feeVault);
        uint256 aliceBefore = usdc.balanceOf(alice);
        uint256 routerBefore = usdc.balanceOf(address(feeRouter));
        _distributeAll(feeVault, 10);
        uint256 price = feeVault.paidPerShare();
        uint256 entry = feeVault.entryPrice(alice);
        // The fee in USDC: performanceFeeBps of her gain above her entry price.
        uint256 fee = shares * ((price - entry) * feeVault.performanceFeeBps()) / (PRICE_SCALE * 10_000);
        assertApproxEqAbs(
            usdc.balanceOf(alice) - aliceBefore, shares * price / PRICE_SCALE - fee, 3, "her value less her fee"
        );
        uint256 platformFee = fee * feeVault.platformFeeShareBps() / 10_000;
        assertApproxEqAbs(usdc.balanceOf(address(feeRouter)) - routerBefore, platformFee, 3, "platform share");
    }

    /// @notice Gas of one `distribute` batch of 50 holders (the site sends 25 per call).
    function test_distribute_gasPerBatch() public {
        _holders(50, 100e6);
        _stop(vault);
        // Start the first round (it brings HyperCore's USDC over).
        for (uint256 i = 0; i < 4 && vault.paidPerShare() == 0; i++) {
            _nextBlocks(_creditBlocks() + 1);
            try vault.distribute(0) {} catch {}
        }
        assertGt(vault.paidPerShare(), 0);
        uint256 gas = gasleft();
        vault.distribute(50);
        gas -= gasleft();
        emit log_named_uint("gas for a batch of 50 holders", gas);
        assertEq(vault.distributeCursor(), 50);
        uint256 gas25 = gasleft();
        vault.distribute(25);
        gas25 -= gasleft();
        emit log_named_uint("gas for the last 1 holder (leader, first in the list, already paid)", gas25);
    }
}
