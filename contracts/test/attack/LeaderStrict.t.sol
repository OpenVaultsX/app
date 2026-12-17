// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Attacks by a malicious leader of a Strict ("Public") vault, kept as regression tests: each passes when the
///         attack FAILS.
contract LeaderStrictAttackTest is VaultTestBase {
    uint64 internal constant PX = 25e8;

    function _strictParams() internal pure returns (VaultParams memory p) {
        p = _params(TradingMode.Strict);
        p.closeSlippageBps = 300; // factory cap
        p.closeFeeBps = 100; // factory cap
        p.maxOrderNotionalBps = 5000; // per order: 50% of NAV
        p.maxDrawdownBps = 10_000; // site default: off
    }

    function _value(OpenVault vault, address who) internal view returns (uint256) {
        return vault.balanceOf(who) * vault.sharePrice() / 1e30;
    }

    /// @dev Leader levers the vault to ~8x through many orders, each under maxOrderNotionalBps.
    function _leverUp(OpenVault vault, uint256 orders) internal {
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 20);
        for (uint256 i = 0; i < orders; i++) {
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, true, PX, 190e8, false, 3, 0); // 4,750 USD each, under the 50% cap
            _nextBlocks(1);
        }
        _nextBlocks(1);
    }

    /// @dev Alice's share of the notional her withdrawal of `shares` closes.
    function _notional(OpenVault vault, uint256 shares) internal view returns (uint256) {
        return PrecompileLib.accountMarginSummary(0, address(vault)).ntlPos * shares / vault.totalSupply();
    }

    /// @notice F1 fixed: the leader levers the vault up, yet a withdrawer pays only the leader's close fee and what
    ///         the closes actually cost (here nothing: they fill at the mark). The worst case held back comes back.
    function test_fixed_closeCostFarming_withdrawerPaysOnlyActualCost() public {
        OpenVault vault = _createVault(_strictParams());
        _deposit(vault, alice, 9000e6);
        _leverUp(vault, 6); // 28,500 USD notional on ~10,000 NAV, under the 3x exposure cap
        // No order of the leader's within the measuring window: the cost is measured.
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);

        uint256 aliceBefore = _value(vault, alice);
        uint256 leaderBefore = _value(vault, leader);
        uint256 usdcBefore = usdc.balanceOf(alice);
        uint256 shares = vault.balanceOf(alice);
        uint256 notional = _notional(vault, shares);
        uint256 closeFee = notional * 100 / 10_000;
        // The simulator charges an exchange fee on the fills: part of the actual cost, under the 5 bps taker rate.
        uint256 takerFee = notional * vault.TAKER_FEE_BPS() / 10_000;

        uint32[] memory markets = _markets(vault);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, markets);
        assertTrue(_processUntilPaid(vault, id, markets, 6), "paid");
        uint256 refundId = vault.nextWithdrawalId() - 1;
        assertGt(refundId, id, "what the closes did not cost comes back as a refund");
        assertTrue(_processUntilPaid(vault, refundId, markets, 4), "refund paid");

        uint256 received = usdc.balanceOf(alice) - usdcBefore;
        emit log_named_uint("alice value before (USDC)", aliceBefore);
        emit log_named_uint("alice received (USDC)", received);
        assertGe(aliceBefore - received, closeFee, "alice pays the leader's 1% close fee");
        assertLe(aliceBefore - received, closeFee + takerFee, "and the exchange fee on her fills, no slippage cap");
        assertLe(_value(vault, leader), leaderBefore + closeFee, "the leader gains at most the close fee");
    }

    /// @notice The actual cost is what the closes took off the perp accounts' realised USD against the request
    ///         block's mark: a fill 40 USDC worse than the mark costs the withdrawer exactly 40 USDC of what was held.
    function test_fixed_closeCostIsTheMeasuredSlippage() public {
        OpenVault vault = _createVault(_strictParams());
        _deposit(vault, alice, 9000e6);
        _leverUp(vault, 4);
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);

        uint256 shares = vault.balanceOf(alice);
        uint256 takerFee = _notional(vault, shares) * vault.TAKER_FEE_BPS() / 10_000;
        uint32[] memory markets = _markets(vault);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, markets);
        _nextBlocks(1);
        // The closes landed at the mark in the simulator; make them 40 USDC worse in the realised USD.
        PrecompileLib.AccountMarginSummary memory summary = PrecompileLib.accountMarginSummary(0, address(vault));
        summary.rawUsd -= 40e6;
        vm.mockCall(
            HLConstants.ACCOUNT_MARGIN_SUMMARY_PRECOMPILE_ADDRESS,
            abi.encode(uint32(0), address(vault)),
            abi.encode(summary)
        );
        vm.recordLogs();
        vault.processWithdrawal(id, markets);
        vm.clearMockedCalls();
        (uint256 cost, uint256 refund) = _settled(vault);
        // 40 USDC of slippage plus the exchange fee the simulator took on the fills.
        assertGe(cost, 40e6, "charged what the closes cost");
        assertLe(cost, 40e6 + takerFee, "and nothing beyond the fills' fee");
        assertGt(refund, 0, "the rest of the worst case comes back");
    }

    /// @notice A leader order inside the measuring window could hide a loss-making round trip in the realised USD:
    ///         then a depositor's exit is charged no slippage at all (the leader's own exit pays the worst case).
    function test_fixed_leaderOrderInTheWindow_noSlippageCharged() public {
        OpenVault vault = _createVault(_strictParams());
        _deposit(vault, alice, 9000e6);
        _leverUp(vault, 4);
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);

        uint256 shares = vault.balanceOf(alice);
        uint32[] memory markets = _markets(vault);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, markets);
        _nextBlocks(1);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, 1e8, false, 3, 0);
        PrecompileLib.AccountMarginSummary memory summary = PrecompileLib.accountMarginSummary(0, address(vault));
        summary.rawUsd -= 300e6;
        vm.mockCall(
            HLConstants.ACCOUNT_MARGIN_SUMMARY_PRECOMPILE_ADDRESS,
            abi.encode(uint32(0), address(vault)),
            abi.encode(summary)
        );
        vm.recordLogs();
        vault.processWithdrawal(id, markets);
        vm.clearMockedCalls();
        (uint256 cost,) = _settled(vault);
        assertEq(cost, 0, "a window with the leader's orders is not measured");
    }

    /// @dev Cost and refund of the CloseCostSettled event among the recorded logs.
    function _settled(OpenVault) internal returns (uint256 cost, uint256 refund) {
        bytes32 topic = IOpenVault.CloseCostSettled.selector;
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics.length > 0 && logs[i].topics[0] == topic) {
                (cost, refund,) = abi.decode(logs[i].data, (uint256, uint256, uint256));
                return (cost, refund);
            }
        }
        revert("not settled");
    }

    /// @notice F1b fixed: the 10% "closes nothing" allowance is the holder's own. The leader using up theirs does not
    ///         make a small withdrawal by someone else close and pay.
    function test_fixed_leaderConsumesUnclosedQuota() public {
        OpenVault vault = _createVault(_strictParams());
        _deposit(vault, alice, 9000e6);
        _leverUp(vault, 6);

        // Leader takes ~9.9% of the NAV out (the attack step; it now closes the leader's own share).
        uint256 leaderShares = vault.balanceOf(leader) * 990 / 1000;
        vm.prank(leader);
        vault.withdraw(leaderShares, 0, new uint32[](0));

        // Alice wants 500 USDC: about 5.5% of her own position, paid from free margin, closing nothing.
        uint256 aliceShares = 500e6 * 1e30 / vault.sharePrice();
        uint32[] memory markets = _markets(vault);
        vm.prank(alice);
        uint256 id = vault.withdraw(aliceShares, 0, markets);
        uint256 owed = vault.withdrawal(id).assets;
        emit log_named_uint("alice gross 500, owed (USDC)", owed);
        assertApproxEqAbs(owed, 500e6, 1e6, "no close fee, no worst case");
        assertEq(vault.withdrawal(id).round, 0, "nothing closed for her");
    }

    /// @notice F2 fixed: a strict vault cannot count, nor move USDC to, a HIP-3 dex it has no market on.
    function test_fixed_moveUsdcToUnallowedHip3Dex() public {
        uint32 dex = 7; // never passed to factory.setHip3Dex
        assertFalse(factory.hip3Dex(dex));
        vm.mockCall(
            HLConstants.ACCOUNT_MARGIN_SUMMARY_PRECOMPILE_ADDRESS,
            abi.encode(dex),
            abi.encode(PrecompileLib.AccountMarginSummary(0, 0, 0, 0))
        );
        OpenVault vault = _createVault(_strictParams());
        _deposit(vault, alice, 9000e6);

        vm.startPrank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.MarketNotAllowed.selector, dex));
        vault.addPerpDex(dex);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.MarketNotAllowed.selector, dex));
        vault.moveDexUsdc(dex, 2000e6, true);
        vm.stopPrank();
    }

    /// @notice Info fixed: a Strict vault keeps no API key, so state().agent reads zero.
    function test_fixed_strictVaultReportsNoAgent() public {
        VaultParams memory p = _strictParams();
        p.initialAgent = agent;
        OpenVault vault = _createVault(p);
        assertEq(vault.state().agent, address(0), "no API key on a Public vault");
        vm.prank(leader);
        vm.expectRevert();
        vault.setAgent(makeAddr("agent2"));
    }
}
