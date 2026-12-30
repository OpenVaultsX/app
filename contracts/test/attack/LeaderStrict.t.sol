// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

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

    /// @notice F1b: the leader's withdrawals cannot change what someone else's withdrawal pays. Was: the 10% "closes
    ///         nothing" allowance was each holder's own, so the leader using up theirs left Alice's 500 USDC closing
    ///         nothing and paying nothing. Rule changed 2026-12-25 (no unclosed allowance): every withdrawal closes its
    ///         own share and pays the close fee and the worst case on exactly that share, whatever the leader did first.
    function test_fixed_leaderConsumesUnclosedQuota() public {
        VaultParams memory p = _strictParams();
        // No performance fee: the leader's close fee lifts the price over Alice's entry, and her fee would blur the
        // charge measured below.
        p.performanceFeeBps = 0;
        OpenVault vault = _createVault(p);
        _deposit(vault, alice, 9000e6);
        _leverUp(vault, 6);

        // Leader takes ~9.9% of their stake out first (it closes the leader's own share).
        uint256 leaderShares = vault.balanceOf(leader) * 990 / 1000;
        vm.prank(leader);
        vault.withdraw(leaderShares, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));

        // Alice wants 500 USDC: she closes her own share and pays for exactly that.
        uint256 aliceShares = 500e6 * 1e30 / vault.sharePrice();
        uint256 gross = aliceShares * vault.sharePrice() / 1e30;
        uint256 notional = _notional(vault, aliceShares);
        // The fixed closing charge: her 2% band + 5 bps taker + the 1% close fee on her share, at most her gross.
        uint256 charge =
            Math.min(notional * (WITHDRAW_SLIPPAGE_BPS + factory.tunables().takerFeeBps + 100) / 10_000, gross);
        uint32[] memory markets = _markets(vault);
        vm.prank(alice);
        uint256 id = vault.withdraw(aliceShares, 0, WITHDRAW_SLIPPAGE_BPS, markets);
        uint256 owed = vault.withdrawal(id).assets;
        emit log_named_uint("alice gross 500, owed (USDC)", owed);
        // (Tolerance 0.01 USDC: the charge is on the slices the closes send, whole size units at the close's price; was
        // 0.001 while the 5% cap hid most of the rounding of the 3.05% worst case.)
        assertApproxEqAbs(owed, gross - charge, 10_000, "her own share's closing charge, nothing more");
        assertTrue(_closes(vault, id), "her share is closed");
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
