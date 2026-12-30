// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {VaultAccount} from "../src/VaultAccount.sol";
import {VaultAccountFactory} from "../src/VaultAccountFactory.sol";
import {VAULT_TRANSFER_BLOCKS} from "./mocks/LateVaultCoreWriter.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

contract VaultAccountTest is VaultTestBase {
    uint16 internal constant ENTRY_FEE_BPS = 20;

    VaultAccountFactory internal accounts;
    address internal hlp = makeAddr("hlp");

    function setUp() public override {
        super.setUp();
        accounts = new VaultAccountFactory(address(new VaultAccount()), owner, address(feeRouter), ENTRY_FEE_BPS);
        vm.deal(address(accounts), 1 ether);
        vm.prank(alice);
        usdc.approve(address(accounts), type(uint256).max);
        vm.prank(bob);
        usdc.approve(address(accounts), type(uint256).max);
    }

    /// @dev Deposits; a first deposit is put into the vault from the next block, as anyone may.
    function _deposit(address user, address target, uint256 assets) internal returns (VaultAccount account) {
        vm.prank(user);
        account = VaultAccount(payable(accounts.deposit(target, assets)));
        _nextBlocks(VAULT_TRANSFER_BLOCKS);
        if (account.pendingTarget() != address(0)) {
            vm.prank(keeper);
            account.investPending();
            _nextBlocks(VAULT_TRANSFER_BLOCKS);
        }
    }

    /// @dev The owner's exit: out of the vault, then, once that has run, on to HyperEVM. Returns what `claim` paid.
    function _exit(VaultAccount account, address target, uint64 fromVault) internal returns (uint256) {
        vm.startPrank(account.owner());
        account.withdraw(target, fromVault);
        _nextBlocks(VAULT_TRANSFER_BLOCKS);
        account.collect();
        vm.stopPrank();
        _nextBlocks(2);
        return account.claim();
    }

    function _equity(VaultAccount account) internal view returns (uint64 equity, uint64 lockedUntil) {
        (equity, lockedUntil,,) = account.position(hlp);
    }

    function test_firstDeposit_arrivesThenGoesIntoTheVaultFromTheNextBlock() public {
        vm.prank(alice);
        VaultAccount first = VaultAccount(payable(accounts.deposit(hlp, 1000e6)));
        assertEq(first.pendingTarget(), hlp, "HyperCore refuses actions from an account created this block");
        vm.expectRevert(VaultAccount.NothingPending.selector);
        first.investPending();
        _nextBlocks(1);
        (uint64 none,) = _equity(first);
        assertEq(none, 0, "arrived, not invested yet");
        vm.prank(keeper);
        first.investPending();
        _nextBlocks(VAULT_TRANSFER_BLOCKS);
        (uint64 invested,) = _equity(first);
        assertEq(invested, 998e6 - 1e6);
        assertEq(first.pendingTarget(), address(0));
        vm.expectRevert(VaultAccount.NothingPending.selector);
        first.investPending();
    }

    function test_firstDeposit_createsTheAccountAndGoesIntoTheVault() public {
        VaultAccount account = _deposit(alice, hlp, 1000e6);

        assertEq(accounts.accountOf(alice), address(account));
        assertEq(account.owner(), alice);
        assertEq(usdc.balanceOf(address(feeRouter)), 2e6, "0.2% platform fee");
        (uint64 equity, uint64 lockedUntil) = _equity(account);
        assertEq(equity, 998e6 - 1e6, "everything in the vault, less HyperCore's 1 USDC account fee");
        assertGt(lockedUntil, block.timestamp, "Hyperliquid's own lock");
        assertEq(address(accounts).balance, 0.95 ether, "0.05 HYPE of gas for the new account");

        _deposit(alice, hlp, 500e6);
        (uint64 more,) = _equity(account);
        assertEq(more, equity + 499e6, "second deposit: same account, no account fee");
    }

    function test_oneAccountForEveryVault_accountFeeOnlyOnce() public {
        address other = makeAddr("otherVault");
        VaultAccount account = _deposit(alice, hlp, 1000e6);
        VaultAccount same = _deposit(alice, other, 500e6);
        assertEq(address(same), address(account), "the same personal account");
        (uint64 inOther,,,) = account.position(other);
        assertEq(inOther, 499e6, "no second account fee");
        assertEq(accounts.accountCount(), 1);

        // Locks are per vault: a new deposit into one vault leaves the other withdrawable on its own schedule.
        vm.warp(block.timestamp + 1 days + 1);
        _deposit(alice, other, 100e6);
        assertEq(_exit(account, hlp, 0), 997e6);
    }

    function test_eachDepositorHasTheirOwnLock() public {
        VaultAccount aliceAccount = _deposit(alice, hlp, 1000e6);
        vm.warp(block.timestamp + 1 days + 1);
        _deposit(bob, hlp, 1000e6);

        // Bob's fresh deposit does not touch Alice's lock.
        uint256 before = usdc.balanceOf(alice);
        _exit(aliceAccount, hlp, 0);
        assertEq(usdc.balanceOf(alice) - before, 997e6, "everything back to Alice's wallet");
        (uint64 equity,) = _equity(aliceAccount);
        assertEq(equity, 0);
    }

    function test_withdraw_onlyOwner_afterLock_paysOnlyTheOwner() public {
        VaultAccount account = _deposit(alice, hlp, 1000e6);
        (, uint64 lockedUntil) = _equity(account);

        vm.prank(bob);
        vm.expectRevert(VaultAccount.OnlyOwner.selector);
        account.withdraw(hlp, 0);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(VaultAccount.Locked.selector, lockedUntil));
        account.withdraw(hlp, 0);

        vm.warp(block.timestamp + 1 days + 1);
        CoreSimulatorLib.setVaultMultiplier(hlp, 1.1e18);
        vm.prank(alice);
        account.withdraw(hlp, 500e6);
        _nextBlocks(VAULT_TRANSFER_BLOCKS);
        vm.prank(bob);
        vm.expectRevert(VaultAccount.OnlyOwner.selector);
        account.collect();
        vm.prank(alice);
        account.collect();
        _nextBlocks(2);

        // Anyone may trigger the payout; it only goes to Alice.
        vm.prank(bob);
        uint256 paid = account.claim();
        assertEq(paid, 500e6);
        (uint64 rest,) = _equity(account);
        assertApproxEqAbs(rest, uint256(997e6) * 11 / 10 - 500e6, 1, "the vault's profit stays hers");
    }

    /// @dev Issue #5: HyperCore runs the vault transfer seconds after the block, behind the block's other actions, so
    ///      a perp -> spot -> HyperEVM transfer sent with it found nothing and was refused. `withdraw` now sends the
    ///      vault transfer alone; `collect` moves the money once it is out.
    function test_withdraw_sendsOnlyTheVaultTransfer_collectMovesTheMoneyOnceOut() public {
        VaultAccount account = _deposit(alice, hlp, 1000e6);
        vm.warp(block.timestamp + 1 days + 1);

        vm.recordLogs();
        vm.prank(alice);
        account.withdraw(hlp, 0);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 actions;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == 0x3333333333333333333333333333333333333333) actions++;
        }
        assertEq(actions, 1, "one CoreWriter action: out of the vault");
        vm.recordLogs();

        vm.prank(alice);
        vm.expectRevert(VaultAccount.NothingToWithdraw.selector);
        account.collect();
        _nextBlocks(1);
        (uint64 equity,, uint64 onCore,) = account.position(hlp);
        assertEq(equity, 997e6, "the vault transfer has not run yet");
        assertEq(onCore, 0);

        _nextBlocks(VAULT_TRANSFER_BLOCKS);
        uint256 claimable;
        (equity,, onCore, claimable) = account.position(hlp);
        assertEq(equity, 0);
        assertEq(onCore, 997e6, "out of the vault, on HyperCore");
        assertEq(claimable, 0);
        vm.expectRevert(VaultAccount.NothingToWithdraw.selector);
        account.claim();

        vm.prank(alice);
        account.collect();
        _nextBlocks(2);
        (,, onCore, claimable) = account.position(hlp);
        assertEq(onCore, 0);
        assertEq(claimable, 997e6);
        assertEq(account.claim(), 997e6);

        vm.prank(alice);
        vm.expectRevert(VaultAccount.NothingToWithdraw.selector);
        account.withdraw(hlp, 0);
    }

    function test_partialWithdrawals_eachOnePaysOut() public {
        VaultAccount account = _deposit(alice, hlp, 1000e6);
        vm.warp(block.timestamp + 1 days + 1);
        assertEq(_exit(account, hlp, 300e6), 300e6);
        assertEq(_exit(account, hlp, 300e6), 300e6);
        assertEq(_exit(account, hlp, 0), 397e6, "the rest");
    }

    /// @dev HyperCore refuses a withdrawal that leaves between nothing and $5 in the vault (knowledge V6): the account
    ///      refuses it first and names the largest part that goes; everything still goes.
    function test_withdraw_partThatLeavesUnder5Usd_refused() public {
        VaultAccount account = _deposit(alice, hlp, 100e6);
        vm.warp(block.timestamp + 1 days + 1);
        (uint64 equity,) = _equity(account);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(VaultAccount.LeavesTooLittle.selector, equity - 5e6));
        account.withdraw(hlp, equity - 4e6);
        assertEq(_exit(account, hlp, equity - 5e6), equity - 5e6, "a part that leaves exactly $5");
        assertEq(_exit(account, hlp, 0), 5e6, "then everything");
    }

    /// @dev A later deposit under $5 would stay on HyperCore beside the vault: refused.
    function test_laterDeposit_under5Usd_refused() public {
        _deposit(alice, hlp, 100e6);
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(VaultAccountFactory.InvalidParams.selector, "assets"));
        accounts.deposit(hlp, 5e6); // 5 USDC less the platform fee
        accounts.deposit(hlp, 6e6);
        vm.stopPrank();
    }

    function test_owner_pausesDepositsButNeverWithdrawals() public {
        VaultAccount account = _deposit(alice, hlp, 1000e6);

        vm.prank(alice);
        vm.expectRevert();
        accounts.setDepositsPaused(true);

        vm.prank(owner);
        accounts.setTargetPaused(hlp, true);
        vm.prank(bob);
        vm.expectRevert(VaultAccountFactory.Paused.selector);
        accounts.deposit(hlp, 100e6);
        _deposit(bob, makeAddr("otherVault"), 100e6);

        vm.prank(owner);
        accounts.setDepositsPaused(true);
        vm.prank(bob);
        vm.expectRevert(VaultAccountFactory.Paused.selector);
        accounts.deposit(makeAddr("otherVault"), 100e6);

        vm.warp(block.timestamp + 1 days + 1);
        assertEq(_exit(account, hlp, 0), 997e6, "exits work while deposits are paused");
    }

    function test_factory_guards() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(VaultAccountFactory.InvalidParams.selector, "assets"));
        accounts.deposit(hlp, 5e6);

        vm.startPrank(owner);
        vm.expectRevert(abi.encodeWithSelector(VaultAccountFactory.InvalidParams.selector, "platformEntryFeeBps"));
        accounts.setPlatformEntryFee(101);
        accounts.setPlatformEntryFee(50);
        vm.stopPrank();

        VaultAccount account = _deposit(alice, hlp, 1000e6);
        vm.expectRevert(VaultAccount.OnlyFactory.selector);
        account.invest(hlp, 1, false);
        assertEq(accounts.accountCount(), 1);
    }

    /// @notice Issue #71: `investPending` puts in only what the first deposit queued; USDC that reaches the account
    ///         meanwhile (here a credit to its perp balance) is the owner's to collect, not swept into the vault.
    function test_investPending_movesOnlyTheQueuedAmount_laterUsdcStaysTheOwners() public {
        vm.prank(alice);
        VaultAccount account = VaultAccount(payable(accounts.deposit(hlp, 1000e6)));
        _nextBlocks(VAULT_TRANSFER_BLOCKS);
        uint64 queued = account.pendingAmount();
        uint256 net = uint256(1000e6) - uint256(1000e6) * ENTRY_FEE_BPS / 10_000;
        assertEq(queued, uint64(net), "what the deposit bridged");
        // HyperCore took its account fee from the credit; 300 USDC reach the account before anyone invests.
        uint64 before = PrecompileLib.withdrawable(address(account));
        assertEq(before, uint64(net) - account.ACCOUNT_FEE());
        CoreSimulatorLib.forcePerpBalance(address(account), before + 300e6);
        vm.prank(keeper);
        account.investPending();
        _nextBlocks(VAULT_TRANSFER_BLOCKS);
        (uint64 equity,,,) = account.position(hlp);
        assertEq(equity, queued, "the queued amount went in, no more");
        assertEq(account.pendingTarget(), address(0));
        assertEq(account.pendingAmount(), 0);
        uint64 rest = 300e6 - account.ACCOUNT_FEE();
        assertEq(PrecompileLib.withdrawable(address(account)), rest, "the rest stays free (the fee came off it)");
        vm.prank(alice);
        account.collect();
        _nextBlocks(2);
        assertEq(account.claim(), rest, "and is hers");
    }

    function test_cancelPending_ownerKeepsTheFirstDepositFree() public {
        vm.prank(alice);
        VaultAccount account = VaultAccount(payable(accounts.deposit(hlp, 1000e6)));
        _nextBlocks(VAULT_TRANSFER_BLOCKS);
        vm.prank(alice);
        account.cancelPending();
        assertEq(account.pendingTarget(), address(0));
        assertEq(account.pendingAmount(), 0);
        vm.prank(keeper);
        vm.expectRevert(VaultAccount.NothingPending.selector);
        account.investPending();
        vm.prank(alice);
        account.collect();
        _nextBlocks(2);
        uint256 net = uint256(1000e6) - uint256(1000e6) * ENTRY_FEE_BPS / 10_000 - account.ACCOUNT_FEE();
        assertEq(account.claim(), net, "all hers");
    }

    function test_cancelPending_notTheOwner_refused() public {
        vm.prank(alice);
        VaultAccount account = VaultAccount(payable(accounts.deposit(hlp, 1000e6)));
        _nextBlocks(VAULT_TRANSFER_BLOCKS);
        vm.prank(bob);
        vm.expectRevert(VaultAccount.OnlyOwner.selector);
        account.cancelPending();
        vm.prank(keeper);
        vm.expectRevert(VaultAccount.OnlyOwner.selector);
        account.cancelPending();
        assertEq(account.pendingTarget(), hlp, "still queued");
    }
}
