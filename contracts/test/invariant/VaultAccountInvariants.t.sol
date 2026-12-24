// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Test} from "forge-std/Test.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {VAULT_TRANSFER_BLOCKS} from "../mocks/LateVaultCoreWriter.sol";
import {MockCoreDepositWallet} from "../mocks/MockCoreDepositWallet.sol";

import {VaultAccount} from "../../src/VaultAccount.sol";
import {VaultAccountFactory} from "../../src/VaultAccountFactory.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Random deposits into native Hyperliquid vaults through personal VaultAccounts, withdrawals and collects (by
///         the owner and by others, before and after Hyperliquid's lock), claims by anyone and time passing. Vault
///         transfers run late (LateVaultCoreWriter); a deposit is sometimes still on its way into the vault when the
///         next call comes.
contract VaultAccountHandler is Test {
    VaultAccountFactory public immutable accounts;
    IERC20 internal immutable usdc;
    address internal immutable feeRouter;
    address internal immutable stranger;
    address[] internal users;
    address[] internal targets;

    /// @dev Per user: USDC paid in, platform fees, HyperCore account fee (1 USDC, once) and USDC claimed back.
    mapping(address user => uint256) public deposited;
    mapping(address user => uint256) public fees;
    mapping(address user => uint256) public accountFee;
    mapping(address user => uint256) public claimed;
    uint256 public totalFees;

    /// @dev Set if anyone but the owner withdrew, a claim paid anyone but the owner, or the amount differed.
    bool public paidSomeoneElse;
    /// @dev Set if money left a Hyperliquid vault while it was still locked.
    bool public lockBroken;
    /// @dev Set if an owner's withdrawal after the lock, or an owner's collect, was refused although there was
    ///      something to take.
    bool public unlockedWithdrawalRefused;
    uint256 public withdrawals;
    uint256 public collects;
    uint256 public claims;

    constructor(VaultAccountFactory accounts_, IERC20 usdc_, address feeRouter_, address[] memory users_) {
        accounts = accounts_;
        usdc = usdc_;
        feeRouter = feeRouter_;
        users = users_;
        stranger = makeAddr("stranger");
        targets.push(makeAddr("hlp"));
        targets.push(makeAddr("otherVault"));
    }

    function userCount() external view returns (uint256) {
        return users.length;
    }

    function userAt(uint256 i) external view returns (address) {
        return users[i];
    }

    function targetCount() external view returns (uint256) {
        return targets.length;
    }

    function targetAt(uint256 i) external view returns (address) {
        return targets[i];
    }

    function deposit(uint256 userSeed, uint256 targetSeed, uint256 amount) external {
        address user = users[userSeed % users.length];
        address target = targets[targetSeed % targets.length];
        amount = bound(amount, 1e6, 5000e6);
        address account = accounts.accountOf(user);
        bool firstCredit = account == address(0) || !PrecompileLib.coreUserExists(account);

        vm.prank(user);
        try accounts.deposit(target, amount) {
            uint256 fee = amount * accounts.platformEntryFeeBps() / 10_000;
            deposited[user] += amount;
            fees[user] += fee;
            totalFees += fee;
            if (firstCredit) accountFee[user] += 1e6;
        } catch {}
        _nextBlocks(2);
        // A first deposit is put into the vault from the next block, by anyone.
        account = accounts.accountOf(user);
        if (account != address(0) && VaultAccount(payable(account)).pendingTarget() != address(0)) {
            VaultAccount(payable(account)).investPending();
            _nextBlocks(2);
        }
    }

    /// @dev The owner (or, on odd seeds, someone else) takes part or all of a vault position out to HyperCore.
    function withdraw(uint256 userSeed, uint256 targetSeed, uint256 amountSeed, uint256 callerSeed) external {
        address user = users[userSeed % users.length];
        VaultAccount account = VaultAccount(payable(accounts.accountOf(user)));
        if (address(account) == address(0)) return;
        address target = targets[targetSeed % targets.length];
        PrecompileLib.UserVaultEquity memory eq = PrecompileLib.userVaultEquity(address(account), target);
        uint64 amount = amountSeed % 3 == 0 ? 0 : uint64(bound(amountSeed, 1, uint256(eq.equity) + 1));
        address caller = callerSeed % 2 == 0 ? user : _other(user, callerSeed);
        bool locked = eq.equity > 0 && block.timestamp * 1000 <= eq.lockedUntilTimestamp;
        // A part that would leave between nothing and $5 is refused on purpose: HyperCore would drop it (knowledge V6).
        bool leavesTooLittle = amount != 0 && amount < eq.equity && eq.equity - amount < account.MIN_VAULT_BALANCE();

        vm.prank(caller);
        try account.withdraw(target, amount) {
            withdrawals++;
            if (caller != user) paidSomeoneElse = true;
            if (locked) lockBroken = true;
        } catch {
            if (caller == user && !locked && eq.equity > 0 && !leavesTooLittle) unlockedWithdrawalRefused = true;
        }
        _nextBlocks(VAULT_TRANSFER_BLOCKS);
        PrecompileLib.UserVaultEquity memory left = PrecompileLib.userVaultEquity(address(account), target);
        if (locked && left.equity < eq.equity) lockBroken = true;
    }

    /// @dev The owner (or, on odd seeds, someone else) sends the account's free USDC on HyperCore to HyperEVM.
    function collect(uint256 userSeed, uint256 callerSeed) external {
        address user = users[userSeed % users.length];
        VaultAccount account = VaultAccount(payable(accounts.accountOf(user)));
        if (address(account) == address(0)) return;
        address caller = callerSeed % 2 == 0 ? user : _other(user, callerSeed);
        bool something = _freeOnCore(address(account)) > 0;

        vm.prank(caller);
        try account.collect() {
            collects++;
            if (caller != user) paidSomeoneElse = true;
        } catch {
            if (caller == user && something) unlockedWithdrawalRefused = true;
        }
        _nextBlocks(2);
    }

    /// @dev Anyone pays out what an account holds on HyperEVM; it may only go to the owner.
    function claim(uint256 userSeed, uint256 callerSeed) external {
        address user = users[userSeed % users.length];
        VaultAccount account = VaultAccount(payable(accounts.accountOf(user)));
        if (address(account) == address(0)) return;
        address caller = _other(user, callerSeed);
        uint256 ownerBefore = usdc.balanceOf(user);
        uint256 callerBefore = usdc.balanceOf(caller);
        vm.prank(caller);
        try account.claim() returns (uint256 amount) {
            claims++;
            claimed[user] += amount;
            if (usdc.balanceOf(user) - ownerBefore != amount) paidSomeoneElse = true;
            if (caller != user && usdc.balanceOf(caller) != callerBefore) paidSomeoneElse = true;
        } catch {}
    }

    /// @dev Time passes: Hyperliquid's one-day lock runs out (or not).
    function warp(uint256 hoursSeed) external {
        vm.warp(block.timestamp + bound(hoursSeed, 1, 30) * 1 hours);
        _nextBlocks(1);
    }

    /// @dev Everything the user has in the system right now: vault equity, free USDC on HyperCore, USDC waiting on
    ///      HyperEVM.
    function holdings(address user) public view returns (uint256 total) {
        address account = accounts.accountOf(user);
        if (account == address(0)) return 0;
        for (uint256 i = 0; i < targets.length; i++) {
            total += PrecompileLib.userVaultEquity(account, targets[i]).equity;
        }
        total += _freeOnCore(account) + usdc.balanceOf(account);
    }

    function _freeOnCore(address account) internal view returns (uint256) {
        return PrecompileLib.spotBalance(account, 0).total / 100 + PrecompileLib.withdrawable(account);
    }

    function _other(address user, uint256 seed) internal view returns (address) {
        uint256 pick = seed % (users.length + 2);
        if (pick < users.length) return users[pick];
        return pick == users.length ? stranger : feeRouter;
    }

    function _nextBlocks(uint256 count) internal {
        for (uint256 i = 0; i < count; i++) {
            MockCoreDepositWallet(HLConstants.CORE_DEPOSIT_WALLET).flush();
            CoreSimulatorLib.nextBlock();
        }
    }
}

contract VaultAccountInvariantTest is VaultTestBase {
    uint16 internal constant ENTRY_FEE_BPS = 20;

    VaultAccountFactory internal accounts;
    VaultAccountHandler internal handler;
    address[] internal users;

    function setUp() public override {
        super.setUp();
        accounts = new VaultAccountFactory(address(new VaultAccount()), owner, address(feeRouter), ENTRY_FEE_BPS);
        vm.deal(address(accounts), 1 ether);
        users.push(alice);
        users.push(bob);
        users.push(makeAddr("carol"));
        _fund(users[2], 100_000e6);
        for (uint256 i = 0; i < users.length; i++) {
            vm.prank(users[i]);
            usdc.approve(address(accounts), type(uint256).max);
        }
        handler = new VaultAccountHandler(accounts, usdc, address(feeRouter), users);

        bytes4[] memory selectors = new bytes4[](5);
        selectors[0] = VaultAccountHandler.deposit.selector;
        selectors[1] = VaultAccountHandler.withdraw.selector;
        selectors[2] = VaultAccountHandler.collect.selector;
        selectors[3] = VaultAccountHandler.claim.selector;
        selectors[4] = VaultAccountHandler.warp.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
        targetContract(address(handler));
    }

    /// @notice The handler path the invariants depend on: deposit, wait out the lock, withdraw, collect, claim.
    function test_handlerRoundTrip() public {
        handler.deposit(0, 0, 1000e6);
        handler.warp(1);
        handler.withdraw(0, 0, 0, 0);
        assertEq(handler.withdrawals(), 0, "locked");
        handler.warp(25);
        handler.withdraw(0, 0, 0, 0);
        handler.collect(0, 0);
        handler.claim(0, 1);
        assertEq(handler.claimed(alice), 1000e6 - 2e6 - 1e6);
        assertFalse(handler.lockBroken());
        assertFalse(handler.paidSomeoneElse());
        assertFalse(handler.unlockedWithdrawalRefused());
    }

    /// @notice No USDC is created or lost: for every user, paid in − platform fee − HyperCore's 1 USDC account fee
    ///         == vault equity + free USDC on HyperCore + USDC waiting on HyperEVM + USDC already claimed; and the
    ///         FeeRouter holds exactly the platform fees.
    function invariant_accountMoneyIsConserved() public view {
        for (uint256 i = 0; i < handler.userCount(); i++) {
            address user = handler.userAt(i);
            uint256 netIn = handler.deposited(user) - handler.fees(user) - handler.accountFee(user);
            assertEq(handler.holdings(user) + handler.claimed(user), netIn, "user money appeared or vanished");
        }
        assertEq(usdc.balanceOf(address(feeRouter)), handler.totalFees(), "FeeRouter != platform fees");
        assertEq(usdc.balanceOf(address(accounts)), 0, "the factory keeps no USDC");
    }

    /// @notice Only the owner can withdraw or collect, and claimed USDC only ever goes to the owner.
    function invariant_onlyOwnerGetsPaid() public view {
        assertFalse(handler.paidSomeoneElse(), "money went to or was moved by someone other than the owner");
    }

    /// @notice Money never leaves a Hyperliquid vault while Hyperliquid's lock on the owner's deposit is running, and
    ///         an owner's withdrawal after the lock, or collect of free USDC, always goes through.
    function invariant_lockIsRespected() public view {
        assertFalse(handler.lockBroken(), "money left a vault while locked");
        assertFalse(handler.unlockedWithdrawalRefused(), "an unlocked withdrawal was refused");
    }
}
