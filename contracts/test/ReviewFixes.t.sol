// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../src/OpenVault.sol";
import {VaultAccount} from "../src/VaultAccount.sol";
import {VaultAccountFactory} from "../src/VaultAccountFactory.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {IOpenVault} from "../src/interfaces/IOpenVault.sol";
import {CoreRecovery} from "../src/libraries/CoreRecovery.sol";
import {TradingMode, VaultParams} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

/// @notice One test per finding of the review of the rewritten vault: each reproduces the attack and shows it fails.
contract ReviewFixesTest is VaultTestBase {
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        VaultParams memory params = _params(TradingMode.Agent);
        params.performanceFeeBps = 0;
        vault = _createVault(params);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
    }

    function _hype() internal view returns (uint32[] memory markets) {
        markets = new uint32[](1);
        markets[0] = HYPE_PERP;
    }

    /// @dev H1. Was: USDC moved to HyperCore in the same block still counts as free, so pushing idle cash across just
    ///      before a settlement cannot make a small withdrawal pay for closing positions. Rule changed 2026-12-25 (no
    ///      unclosed allowance): every withdrawal closes its share whatever free USDC there is, so pushing cash
    ///      across changes nothing about closing; the withdrawal closes and pays the same either way.
    function test_inFlightUsdc_withdrawalClosesItsShareEitherWay() public {
        uint256 shares = _deposit(vault, alice, 1000e6);
        _openHypeLong(vault, 300e8); // most margin in use
        vm.mockCall(HLConstants.WITHDRAWABLE_PRECOMPILE_ADDRESS, abi.encode(address(vault)), abi.encode(uint64(0)));
        deal(address(usdc), address(vault), 300e6); // idle on HyperEVM, e.g. brought back by the leader
        // Same block: a deposit sends all idle USDC to HyperCore, then a withdrawal is made.
        vm.prank(bob);
        vault.deposit(10e6, type(uint256).max);
        assertGt(vault.pendingToCore(), 0);
        uint256 id = _requestWithdrawal(vault, alice, shares / 10); // ~100 USDC, ~5% of the vault
        assertTrue(_closes(vault, id), "closes its share although the in-flight USDC covers it");
    }

    /// @dev H2. A tiny withdrawal behind a large shortfall closes only its own part, not the whole shortfall.
    function test_tinyWithdrawalClosesOnlyItsOwnPart() public {
        uint256 shares = _deposit(vault, alice, 1000e6);
        uint256 bobShares = _deposit(vault, bob, 30e6);
        _openHypeLong(vault, 300e8);
        vm.mockCall(HLConstants.WITHDRAWABLE_PRECOMPILE_ADDRESS, abi.encode(address(vault)), abi.encode(uint64(0)));
        uint256 big = _requestWithdrawal(vault, alice, shares);
        // Closes go out in request order: Bob's round waits for Alice's to be read, then goes out with the next
        // processing and cuts his own share of what is left, not the shortfall of the big one in front of him.
        uint256 small = _requestWithdrawal(vault, bob, bobShares / 2, _hype());
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(keeper);
        vault.processWithdrawal(big);
        assertTrue(vault.withdrawal(big).resolved, "Alice's round read");
        int64 before = PrecompileLib.position(address(vault), HYPE_PERP).szi;
        vm.prank(keeper);
        vault.processWithdrawal(small);
        assertTrue(vault.withdrawal(small).sentBlock != 0, "Bob's round out");
        _nextBlocks(2);
        int64 cut = before - PrecompileLib.position(address(vault), HYPE_PERP).szi;
        assertGt(uint64(cut), 0, "his own share");
        assertLt(uint64(cut), uint64(before) * 2 / 100, "its own share, not the whole shortfall");
        assertGt(_owed(vault, big), 0);
    }

    /// @dev H3. Listing a market twice cannot close it twice in one step, and an empty call cannot use up the step.
    function test_emergencyClose_noRepeatsAndPerMarketTimer() public {
        _deposit(vault, alice, 1000e6);
        _openHypeLong(vault, 40e8);
        vm.prank(leader);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        uint32[] memory twice = new uint32[](2);
        (twice[0], twice[1]) = (HYPE_PERP, HYPE_PERP);
        vm.expectRevert(IOpenVault.MarketsNotSorted.selector);
        vault.emergencyClose(twice);

        // The stop already closed the spot and vault balances: with no market listed nothing is due yet.
        vm.expectRevert();
        vault.emergencyClose(new uint32[](0));
        vault.emergencyClose(_hype()); // the market still has its own step
        vm.expectRevert();
        vault.emergencyClose(_hype());
    }

    /// @dev M1. A payout the USDC contract refuses (a blacklisted owner) is held for the owner; the queue goes on.
    function test_refusedPayoutIsHeld_queueContinues() public {
        uint256 aliceShares = _deposit(vault, alice, 500e6);
        uint256 bobShares = _deposit(vault, bob, 500e6);
        // Alice's address is refused by the USDC contract.
        vm.mockCallRevert(address(usdc), abi.encodeWithSelector(IERC20.transfer.selector, alice), "blacklisted");
        uint256 first = _requestWithdrawal(vault, alice, aliceShares / 10);
        _nextBlocks(1);
        uint256 second = _requestWithdrawal(vault, bob, bobShares / 10);
        _settle(vault);
        vault.processWithdrawal(second);
        vm.clearMockedCalls();
        assertTrue(_paid(vault, first) && _paid(vault, second), "Bob is not held up by Alice");
        assertEq(vault.unclaimed(alice), _owed(vault, first));
        assertEq(vault.idleAssets(), 0, "held USDC is not the vault's");

        address other = makeAddr("aliceOther");
        vm.prank(alice);
        vault.claimHeld(other);
        assertEq(usdc.balanceOf(other), _owed(vault, first));
    }

    /// @dev M2. A drawdown seen once is forgotten when a later sync finds the price back above the limit.
    function test_drawdownForgottenAfterRecovery() public {
        _deposit(vault, alice, 1000e6);
        uint64 perp = hyperCore.readPerpBalance(address(vault), 0);
        _setPerpBalance(vault, perp / 2);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        assertGt(vault.drawdownSeenAt(), 0);
        _setPerpBalance(vault, perp);
        // A sync above the limit no longer forgets it (audit C-1: a lift for a moment must not reset the stop).
        vault.checkpoint();
        assertGt(vault.drawdownSeenAt(), 0, "one reading is not a recovery");
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        assertGt(vault.drawdownSeenAt(), 0, "first reading above the limit");
        _nextBlocks(_creditBlocks());
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        assertEq(vault.drawdownSeenAt(), 0, "the recovery was seen twice, CORE_CREDIT_BLOCKS apart");
        _setPerpBalance(vault, perp / 2);
        vm.warp(block.timestamp + vault.PRICE_CONFIRM_DELAY());
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        assertFalse(vault.emergency(), "a second dip starts a new confirmation");
    }

    /// @dev M3. A depositor's maximum price: above it (a jump, or a donation just before) the deposit reverts.
    function test_depositAboveMaxPriceReverts() public {
        uint256 p0 = vault.sharePrice();
        deal(address(usdc), address(vault), usdc.balanceOf(address(vault)) + 500e6); // a donation
        vm.prank(alice);
        vm.expectRevert();
        vault.deposit(1000e6, p0);
        assertEq(vault.balanceOf(alice), 0);
    }

    /// @dev M4. Splitting a large withdrawal into pieces does not avoid closing. Was: the first pieces under 10% of the
    ///      holder's position in a day closed nothing and the window added them up. Rule changed 2026-12-25 (no
    ///      unclosed allowance): every piece closes its own share.
    function test_splitWithdrawalsStillClose() public {
        uint256 shares = _deposit(vault, alice, 1000e6);
        _openHypeLong(vault, 40e8); // a position, but plenty of free margin
        uint256[] memory ids = new uint256[](4);
        for (uint256 i = 0; i < 4; i++) {
            ids[i] = _requestWithdrawal(vault, alice, shares * 3 / 100); // 3% of her own position each
        }
        _settle(vault);
        vault.processWithdrawal(ids[3]);
        for (uint256 i = 0; i < 4; i++) {
            assertTrue(_closes(vault, ids[i]), "every piece closes its share");
            assertGt(vault.withdrawal(ids[i]).closeNum, 0);
        }
    }

    /// @dev L1. A long queue of unpaid withdrawals is paid in batches: each call keeps its progress.
    function test_longQueuePaidInBatches() public {
        uint256 shares = _deposit(vault, alice, 2000e6);
        uint256 last;
        for (uint256 i = 0; i < 35; i++) {
            last = _requestWithdrawal(vault, alice, shares / 100);
        }
        deal(address(usdc), address(vault), 2000e6);
        // MAX_PER_CALL per call (10 since the review fixes of 2026-12-25, was 30): four calls for 35.
        uint256 n = vault.MAX_PER_CALL();
        assertEq(n, 10);
        for (uint256 i = 1; i <= 3; i++) {
            vault.processWithdrawal(last);
            assertEq(vault.payHead(), i * n);
        }
        vault.processWithdrawal(last);
        assertTrue(_paid(vault, last));
    }

    /// @dev L3. A drawdown limit under 3% is refused (the account fee alone would trip it).
    function test_factoryRefusesTinyDrawdownLimit() public {
        VaultParams memory params = _params(TradingMode.Agent);
        params.maxDrawdownBps = 50;
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "maxDrawdownBps"));
        factory.createVault{value: CREATION_FEE}(params, SEED);
    }

    /// @dev L4. Margin on a dex the leader tracks and trades is not swept by recover().
    function test_recoverLeavesTrackedDexAlone() public {
        vm.prank(leader);
        vault.addPerpDex(1);
        CoreSimulatorLib.forcePerpBalance(address(vault), 1, 400e6);
        vm.expectRevert(abi.encodeWithSelector(CoreRecovery.NothingToRecover.selector, uint8(1)));
        vault.recover(1, abi.encode(uint32(1)));
    }

    /// @dev L5. A second first-deposit to another vault in the same block cannot redirect the first one.
    function test_accountFirstDepositTargetCannotBeOverwritten() public {
        VaultAccountFactory accounts =
            new VaultAccountFactory(address(new VaultAccount()), owner, address(feeRouter), 0);
        vm.startPrank(alice);
        usdc.approve(address(accounts), type(uint256).max);
        accounts.deposit(makeAddr("hlp"), 100e6);
        vm.expectRevert(abi.encodeWithSelector(VaultAccountFactory.InvalidParams.selector, "target"));
        accounts.deposit(makeAddr("other"), 100e6);
        vm.stopPrank();
    }
}
