// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {IERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Permit.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {OpenVault} from "../src/OpenVault.sol";
import {IOpenVault} from "../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

/// @notice What changes between the moment the user sees a quote and the moment their transaction lands, or while a
///         withdrawal waits for its USDC from HyperCore. Each case ends with the user's money either in the vault at
///         the price they accepted or back with them, never stuck and never at a worse price than they set.
contract BetweenStepsTest is VaultTestBase {
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        VaultParams memory params = _params(TradingMode.Agent);
        params.performanceFeeBps = 0;
        vault = _createVault(params);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
    }

    function _hype() internal pure returns (uint32[] memory markets) {
        markets = new uint32[](1);
        markets[0] = HYPE_PERP;
    }

    function _perp() internal view returns (uint64) {
        return uint64(PrecompileLib.accountMarginSummary(0, address(vault)).accountValue);
    }

    /*//////////////////////////////////////////////////////////////
                        Deposit quoted, then ...
    //////////////////////////////////////////////////////////////*/

    /// @dev ... the share price rose past the depositor's limit before the transaction landed: it reverts, nothing
    ///      moves.
    function test_deposit_pricePastLimit_reverts() public {
        _deposit(vault, alice, 1000e6);
        uint256 quoted = vault.sharePrice();
        _setPerpBalance(vault, _perp() * 105 / 100);
        uint256 before = usdc.balanceOf(bob);
        vm.prank(bob);
        vm.expectRevert();
        vault.deposit(500e6, quoted * 101 / 100);
        assertEq(usdc.balanceOf(bob), before);
    }

    /// @dev ... the price moved within the limit: shares at the live price, exactly what the page computes.
    function test_deposit_withinLimit_sharesAtLivePrice() public {
        _deposit(vault, alice, 1000e6);
        uint256 quoted = vault.sharePrice();
        _setPerpBalance(vault, _perp() * 1005 / 1000);
        uint256 live = vault.sharePrice();
        vm.prank(bob);
        uint256 shares = vault.deposit(500e6, quoted * 101 / 100);
        assertEq(shares, 500e6 * 1e30 / live);
    }

    /// @dev ... the vault was stopped: deposits are refused.
    function test_deposit_vaultStopped_refused() public {
        vm.prank(leader);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        vm.prank(bob);
        vm.expectRevert(IOpenVault.EmergencyActive.selector);
        vault.deposit(300e6, type(uint256).max);
    }

    /// @dev ... the signed permit expired before the transaction was mined: the deposit fails, nothing moves.
    function test_deposit_permitExpired_nothingMoves() public {
        (address carol, uint256 key) = makeAddrAndKey("carol");
        deal(address(usdc), carol, 500e6);
        uint256 deadline = block.timestamp + 60;
        bytes32 digest = keccak256(
            abi.encodePacked(
                "\x19\x01",
                IERC20Permit(address(usdc)).DOMAIN_SEPARATOR(),
                keccak256(
                    abi.encode(
                        keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"),
                        carol,
                        address(vault),
                        500e6,
                        0,
                        deadline
                    )
                )
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        vm.warp(deadline + 1);
        vm.prank(carol);
        vm.expectRevert();
        vault.depositWithPermit(500e6, type(uint256).max, deadline, v, r, s);
        assertEq(usdc.balanceOf(carol), 500e6);
    }

    /*//////////////////////////////////////////////////////////////
                       Withdrawal quoted, then ...
    //////////////////////////////////////////////////////////////*/

    /// @dev ... the price fell under the minimum the user accepted: the withdrawal reverts, the shares stay.
    /// @dev `minAssets` applies when the request is paid whole in its own call (owner decision 2a): with the USDC on
    ///      HyperEVM the request reverts under it; with the USDC on HyperCore the shares queue and the floor is moot.
    function test_withdraw_belowMinimum_reverts() public {
        uint256 shares = _deposit(vault, alice, 1000e6);
        uint256 quoted = shares / 20 * vault.sharePrice() / 1e30;
        _setPerpBalance(vault, _perp() * 95 / 100);
        uint256 snap = vm.snapshotState();
        _keepOnEvm(vault, 500e6);
        vm.prank(alice);
        vm.expectRevert();
        vault.withdraw(shares / 20, quoted * 995 / 1000, new uint32[](0));
        assertEq(vault.balanceOf(alice), shares);
        vm.revertToState(snap);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares / 20, quoted * 995 / 1000, new uint32[](0));
        assertEq(vault.locked(alice), shares / 20, "queued: the floor waits for the payment");
        assertEq(vault.withdrawal(id).paidShares, 0);
    }

    /// @dev ... the price rose: paid at the live price of the call that pays it (no position, no charge).
    function test_withdraw_priceRose_paidAtLivePrice() public {
        uint256 shares = _deposit(vault, alice, 1000e6);
        _setPerpBalance(vault, _perp() * 110 / 100);
        uint256 live = vault.sharePrice();
        uint256 id = _withdraw(vault, alice, shares / 20);
        assertTrue(_paid(vault, id));
        assertApproxEqAbs(_paidAssets(vault, id), shares / 20 * live / 1e30, 1);
    }

    /*//////////////////////////////////////////////////////////////
               Withdrawal made, USDC on its way, then ...
    //////////////////////////////////////////////////////////////*/

    /// @dev ... the leader tried to send the USDC brought for it back to HyperCore: owed USDC is not theirs to move.
    function test_withdraw_leaderCannotRedeployOwedUsdc() public {
        uint256 shares = _deposit(vault, alice, 1000e6);
        uint256 id = _requestWithdrawal(vault, alice, shares / 10);
        assertFalse(_paid(vault, id), "its USDC is on HyperCore");
        _nextBlocks(2);
        vm.prank(leader);
        vm.expectRevert(IOpenVault.ZeroAmount.selector);
        vault.deployToCore();
        vault.processWithdrawal(id, new uint32[](0));
        assertTrue(_paid(vault, id));
    }

    /// @dev ... the leader used the free margin before the USDC could be brought: the next call closes what is
    ///      missing, and a later one pays.
    /// @dev A withdrawal made with nothing to close closes nothing later either (one closing attempt per request, at
    ///      its making): if the leader uses the free USDC meanwhile it waits for free USDC, which the leader's own
    ///      close brings back; the overdue stop is the backstop (Model A residual, SECURITY_REVIEW).
    function test_withdraw_marginUsedMeanwhile_waitsForFreeUsdc() public {
        uint256 shares = _deposit(vault, alice, 1000e6);
        uint256 id = _requestWithdrawal(vault, alice, shares / 4);
        _openHypeLong(vault, 300e8);
        vm.mockCall(HLConstants.WITHDRAWABLE_PRECOMPILE_ADDRESS, abi.encode(address(vault)), abi.encode(uint64(0)));
        deal(address(usdc), address(vault), 0);
        _nextBlocks(1);
        assertFalse(_processUntilPaid(vault, id, _hype(), 2), "no free USDC: it waits, no round of its own");
        vm.clearMockedCalls();
        // The leader closes most of the position: free USDC again, anyone's call pays it.
        _open(vault, HYPE_PERP, HYPE_ORACLE_RAW, 24e8, 250e8, false);
        assertTrue(_processUntilPaid(vault, id, _hype(), 4), "paid once USDC is free");
    }

    /// @dev ... the leader stopped the vault: the queue pays nothing more; the distribution pays her every share she
    ///      holds, the locked ones among them, as any holder's.
    function test_withdraw_vaultStopped_distributionPaysTheLockedShares() public {
        uint256 shares = _deposit(vault, alice, 1000e6);
        uint256 id = _requestWithdrawal(vault, alice, shares / 10);
        vm.prank(leader);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        _settle(vault);
        uint256 before = usdc.balanceOf(alice);
        vault.processWithdrawal(id, new uint32[](0));
        assertFalse(_paid(vault, id), "the queue stops at the stop");
        for (uint256 i = 0; i < 12; i++) {
            _settle(vault);
            try vault.distribute(10) {} catch {}
        }
        assertApproxEqRel(usdc.balanceOf(alice) - before, 1000e6, 2e16, "paid for all her shares, the locked ones too");
    }

    /// @dev ... someone else's deposit paid it first: the user's own call, already sent, does nothing.
    function test_withdraw_paidBySomeoneElse_secondCallNoOp() public {
        uint256 shares = _deposit(vault, alice, 1000e6);
        uint256 id = _requestWithdrawal(vault, alice, shares / 10);
        vm.prank(bob);
        vault.deposit(200e6, type(uint256).max);
        assertTrue(_paid(vault, id), "the deposit's USDC paid it");
        uint256 before = usdc.balanceOf(alice);
        vm.prank(alice);
        vault.processWithdrawal(id, new uint32[](0));
        assertEq(usdc.balanceOf(alice), before, "not paid twice");
    }

    /// @dev ... others withdrew in the same block: each is paid in order once the USDC lands.
    function test_withdraw_sameBlock_allPaid() public {
        uint256 aliceShares = _deposit(vault, alice, 1000e6);
        uint256 bobShares = _deposit(vault, bob, 1000e6);
        uint256 first = _requestWithdrawal(vault, alice, aliceShares / 20);
        uint256 second = _requestWithdrawal(vault, bob, bobShares / 20);
        _settle(vault);
        vault.processWithdrawal(first, new uint32[](0));
        assertTrue(_paid(vault, first));
        _settle(vault);
        vault.processWithdrawal(second, new uint32[](0));
        assertTrue(_paid(vault, second), "the first call brought the rest");
    }

    /*//////////////////////////////////////////////////////////////
                                Lock-up
    //////////////////////////////////////////////////////////////*/

    /// @dev Shares are locked for the vault's lock-up after the holder's latest deposit: no withdrawal, no transfer
    ///      to get around it; afterwards both work.
    function test_lockup_blocksWithdrawAndTransferUntilItEnds() public {
        VaultParams memory params = _params(TradingMode.Agent);
        params.lockupSeconds = 1 days;
        OpenVault locked = _createVault(params);
        uint256 shares = _deposit(locked, alice, 500e6);
        uint256 until = locked.lockedUntil(alice);
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.SharesLocked.selector, until));
        locked.withdraw(shares, 0, new uint32[](0));
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.SharesLocked.selector, until));
        locked.transfer(bob, shares);
        vm.stopPrank();
        vm.warp(until);
        vm.prank(alice);
        locked.withdraw(shares, 0, new uint32[](0));
    }

    /// @dev A later deposit restarts the lock-up for that holder only.
    function test_lockup_restartsOnDeposit() public {
        VaultParams memory params = _params(TradingMode.Agent);
        params.lockupSeconds = 1 hours;
        OpenVault locked = _createVault(params);
        _deposit(locked, alice, 500e6);
        _deposit(locked, bob, 500e6);
        vm.warp(block.timestamp + 50 minutes);
        _deposit(locked, alice, 100e6);
        vm.warp(block.timestamp + 20 minutes);
        uint256 bobShares = locked.balanceOf(bob);
        vm.prank(bob);
        locked.withdraw(bobShares, 0, new uint32[](0));
        uint256 aliceShares = locked.balanceOf(alice);
        vm.prank(alice);
        vm.expectRevert();
        locked.withdraw(aliceShares, 0, new uint32[](0));
    }
}
