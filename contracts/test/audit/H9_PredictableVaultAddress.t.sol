// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @title H-9 regression: a pre-created HyperCore account at the predicted vault address cannot activate early.
/// @notice The factory creates vaults with CREATE, so the next vault's address is known in advance, and anyone can
///         make that address's HyperCore account exist beforehand (1 USDC account fee plus a cent). At commit 066aded
///         `activate()` then passed in the creation block, where the seed still counted as in flight; if the seed's
///         credit was late for the next block, the NAV was the attacker's cent and a deposit bought almost every
///         share.
///
///         Fix: `_activate` reverts `NotActivated` while `block.number <= createdBlock`, and (as before) while the
///         HyperCore account shows less than the seed minus MAX_ACTIVATION_CUT. The PoC steps are kept; each test now
///         checks that the creation-block activation reverts, that the late-credit block cannot activate either, and
///         that once the seed has landed the attacker buys at the fair price and gains nothing.
///
///         HyperCore behaviour assumed (as in the PoC):
///         - a transfer to a new address creates its HyperCore account, visible to the precompiles from the next
///           EVM block;
///         - the CoreDepositWallet credit is a CoreWriter action that can land late; a late credit is a block that
///           ends without `MockCoreDepositWallet.flush()` (see contracts/test/attack/OutsiderAttacks.t.sol).
contract H9PredictableVaultAddressTest is VaultTestBase {
    address internal attacker = makeAddr("attacker");
    uint256 internal constant DUST = 0.01e6;

    function _formDefaults() internal pure returns (VaultParams memory p) {
        // The site's create-form defaults (contracts/test/FormDefaults.t.sol): no leader floor, no lock-up, stop off.
        p = _params(TradingMode.Strict);
        p.performanceFeeBps = 2000;
        p.closeFeeBps = 0;
        p.minLeaderShareBps = 0;
        p.maxDrawdownBps = 10_000;
    }

    /// @dev The attacker sends 1.01 USDC to the next vault address on HyperCore: 1 USDC is the account fee, a cent
    ///      stays.
    function _prefundNext() internal returns (address predicted) {
        predicted = vm.computeCreateAddress(address(factory), vm.getNonce(address(factory)));
        CoreSimulatorLib.forceAccountActivation(predicted);
        CoreSimulatorLib.forceSpotBalance(predicted, 0, uint64(DUST * 100));
    }

    function _create(VaultParams memory p) internal returns (OpenVault vault) {
        vm.prank(leader);
        vault = OpenVault(payable(factory.createVault{value: CREATION_FEE}(p, SEED)));
    }

    function _fund(OpenVault vault, address who, uint256 amount) internal {
        deal(address(usdc), who, amount);
        vm.prank(who);
        usdc.approve(address(vault), type(uint256).max);
    }

    /// @dev The activation `vault` takes, expecting `err` (0: none): a strict vault is a draft only its leader starts
    ///      (`start`; the attacker's `activate` reverts `NotStarted`), an Agent-mode one anyone activates (the
    ///      attacker here). Both run the same `_activate`, so the H-9 checks hold for either.
    function _activateBy(OpenVault vault, bytes4 err) internal {
        bool strict = vault.mode() == TradingMode.Strict;
        if (strict) {
            vm.prank(attacker);
            vm.expectRevert(IOpenVault.NotStarted.selector);
            vault.activate();
        }
        vm.prank(strict ? leader : attacker);
        if (err != 0) vm.expectRevert(err);
        if (strict) vault.start();
        else vault.activate();
    }

    /// @dev What a deposit reverts with before activation: a strict draft `NotStarted`, an Agent-mode vault
    ///      `NotActivated` (its activation on the side cannot run yet).
    function _closed(OpenVault vault) internal view returns (bytes4) {
        return vault.mode() == TradingMode.Strict ? IOpenVault.NotStarted.selector : IOpenVault.NotActivated.selector;
    }

    /// @dev The PoC's attack steps up to the point the fix closes: activation in the creation block reverts, and in
    ///      the next block, with the seed's credit late, activation and a deposit revert too. Then the credit lands.
    function _attemptEarlyActivation(OpenVault vault) internal {
        _activateBy(vault, IOpenVault.NotActivated.selector);
        assertFalse(vault.activated(), "no activation in the creation block");

        // Next block; the seed's credit is late. The account holds only the attacker's cent.
        CoreSimulatorLib.nextBlock();
        _activateBy(vault, IOpenVault.NotActivated.selector);
        _fund(vault, attacker, 100e6);
        bytes4 closed = _closed(vault);
        vm.prank(attacker);
        vm.expectRevert(closed);
        vault.deposit(100e6, type(uint256).max);

        // The credit lands; from the next block the vault activates on the seed itself.
        _nextBlocks(1);
        _activateBy(vault, 0);
        assertTrue(vault.activated());
        assertApproxEqRel(vault.sharePrice(), 1e18, 0.001e18, "priced at 1 on the landed seed");
    }

    /// @dev The attacker withdraws `shares` after the credits have landed. Adapted from the PoC: shares now wait
    ///      CORE_CREDIT_BLOCKS + 1 blocks after the deposit before they can be withdrawn.
    function _exit(OpenVault vault, uint256 shares) internal {
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(attacker);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        _nextBlocks(2);
        vault.processWithdrawal(id, new uint32[](0));
        assertTrue(_paid(vault, id));
    }

    /// @notice Residual found while fixing H-9: an account pre-funded with nearly the whole seed (here seed - 3 USDC)
    ///         made the NAV look like the seed minus a few dollars, inside the old 5 USDC activation allowance, so the
    ///         vault activated in the block after creation on a seed still on its way and cut the leader's shares by
    ///         the gap. The allowance is now HyperCore's 1 USDC account fee: activation waits for the seed itself.
    function test_fixed_nearlyWholeSeedPrefundCannotActivateEarly() public {
        address predicted = vm.computeCreateAddress(address(factory), vm.getNonce(address(factory)));
        CoreSimulatorLib.forceAccountActivation(predicted);
        CoreSimulatorLib.forceSpotBalance(predicted, 0, uint64((SEED - 3e6) * 100));
        OpenVault vault = _create(_formDefaults());

        // Next block; the seed's credit is late. The account holds the attacker's seed - 3 USDC.
        CoreSimulatorLib.nextBlock();
        _activateBy(vault, IOpenVault.NotActivated.selector);

        // The credit lands: the vault activates with every leader share (the donation lifts the price).
        _nextBlocks(1);
        uint256 leaderShares = vault.balanceOf(leader);
        _activateBy(vault, 0);
        assertEq(vault.balanceOf(leader), leaderShares, "no shares cut for money still on its way");
    }

    /// @notice Main scenario with the site's form defaults. Checked: activation reverts in the creation block and
    ///         while the seed is late; the attacker's 100 buys 100 shares at 1.0 and takes out at most 100 (the PoC
    ///         took out 899.92); the leader's 1,000 seed keeps its value (the PoC left 160.09).
    function test_fixed_prefundedAddressCannotActivateInCreationBlock() public {
        address predicted = _prefundNext();
        OpenVault vault = _create(_formDefaults());
        assertEq(address(vault), predicted, "the address was known in advance");
        _attemptEarlyActivation(vault);

        _fund(vault, attacker, 100e6);
        vm.prank(attacker);
        uint256 shares = vault.deposit(100e6, type(uint256).max);
        assertApproxEqRel(shares, 100e18, 0.001e18, "the attacker buys at the fair price");

        _exit(vault, shares);
        uint256 got = usdc.balanceOf(attacker);
        uint256 leaderLeft = vault.balanceOf(leader) * vault.sharePrice() / vault.PRICE_SCALE();
        emit log_named_decimal_uint("attacker paid in (USDC)", 100e6, 6);
        emit log_named_decimal_uint("attacker took out (USDC)", got, 6);
        emit log_named_decimal_uint("leader's 1,000 seed now worth (USDC)", leaderLeft, 6);
        assertLe(got, 100e6, "no gain");
        assertApproxEqAbs(leaderLeft, SEED, 1e6, "the leader keeps the seed");
    }

    /// @notice Leader minimum share 5%, no performance fee (the PoC: 947.37 gained for 0.18 USDC; the smallest deposit
    ///         is the platform's minimum now, 10 USDC). Checked: no early activation; the attacker's 10 buys 10 worth
    ///         of shares and returns at most 10.
    function test_fixed_minShareVaultCannotBeActivatedEarly() public {
        VaultParams memory p = _formDefaults();
        p.minLeaderShareBps = 500;
        p.performanceFeeBps = 0;
        _prefundNext();
        OpenVault vault = _create(p);
        _attemptEarlyActivation(vault);

        _fund(vault, attacker, 100e6);
        vm.prank(attacker);
        uint256 shares = vault.deposit(10e6, type(uint256).max);
        _exit(vault, shares);

        uint256 got = usdc.balanceOf(attacker);
        emit log_named_decimal_uint("attacker's balance after paying in 10 (USDC)", got, 6);
        assertLe(got, 100e6, "no gain");
        assertApproxEqAbs(got, 100e6, 0.01e6);
    }

    /// @notice Agent mode with a 1-day lock-up, a 20% drawdown stop and a 5% minimum share (the PoC: the leader's
    ///         stop paid the attacker 947.55 for 0.18; the smallest deposit is 10 USDC now). Checked: no early
    ///         activation; the attacker's 10 holds a 1% share, and the stop's distribution pays the attacker at most
    ///         10.
    function test_fixed_lockupStopVaultCannotBeActivatedEarly() public {
        VaultParams memory p = _params(TradingMode.Agent);
        p.performanceFeeBps = 0;
        p.lockupSeconds = 1 days;
        p.maxDrawdownBps = 2000;
        p.minLeaderShareBps = 500;

        _prefundNext();
        OpenVault vault = _create(p);
        _attemptEarlyActivation(vault);

        _fund(vault, attacker, 10e6);
        vm.prank(attacker);
        uint256 shares = vault.deposit(10e6, type(uint256).max);
        assertLt(shares * 100, vault.totalSupply() * 2, "the attacker holds under 2% of the shares");

        // Credits land; the lock-up blocks a withdrawal for a day.
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(attacker);
        vm.expectRevert();
        vault.withdraw(shares, 0, new uint32[](0));

        // The leader stops the vault: the distribution pays pro rata.
        _stop(vault);
        uint256 before = usdc.balanceOf(attacker);
        _distributeAll(vault, 25);
        uint256 got = usdc.balanceOf(attacker) - before;
        emit log_named_decimal_uint("attacker paid in (USDC)", 10e6, 6);
        emit log_named_decimal_uint("attacker paid by the distribution (USDC)", got, 6);
        assertLe(got, 10e6, "the stop pays the attacker no more than the deposit");
    }

    /// @notice A depositor in the creation block (the PoC: Alice's 500 was left worth 0.05). Her deposit would
    ///         activate the vault in the creation block; it reverted `NotActivated`, and a strict vault is a draft now
    ///         (`NotStarted`: only the leader's `start` activates it). Checked: once the seed has
    ///         landed she deposits 500 at 1.0, the attacker's 100 gains nothing, and her 500 keeps its value.
    function test_fixed_creationBlockDepositReverts() public {
        VaultParams memory p = _params(TradingMode.Strict);
        p.performanceFeeBps = 0;
        p.maxDrawdownBps = 10_000;
        p.closeFeeBps = 0;
        _prefundNext();
        OpenVault vault = _create(p);

        _approveVault(vault, alice);
        vm.prank(alice);
        vm.expectRevert(IOpenVault.NotStarted.selector);
        vault.deposit(500e6, type(uint256).max);
        assertFalse(vault.activated());

        _attemptEarlyActivation(vault);
        vm.prank(alice);
        uint256 aliceShares = vault.deposit(500e6, type(uint256).max);
        assertApproxEqRel(aliceShares, 500e18, 0.001e18);

        _fund(vault, attacker, 100e6);
        vm.prank(attacker);
        uint256 shares = vault.deposit(100e6, type(uint256).max);
        _exit(vault, shares);

        uint256 aliceWorth = vault.balanceOf(alice) * vault.sharePrice() / vault.PRICE_SCALE();
        emit log_named_decimal_uint("attacker took out, paid in 100 (USDC)", usdc.balanceOf(attacker), 6);
        emit log_named_decimal_uint("Alice's 500 deposit now worth (USDC)", aliceWorth, 6);
        assertLe(usdc.balanceOf(attacker), 100e6, "no gain");
        assertApproxEqAbs(aliceWorth, 500e6, 0.5e6, "Alice keeps her deposit");
    }

    /// @notice Control: without the pre-created account nothing can activate in the creation block, and while the
    ///         seed's credit is late the next block cannot activate either.
    function test_noPrefundCreationBlockCannotActivate() public {
        OpenVault vault = _create(_formDefaults());
        _activateBy(vault, IOpenVault.CoreAccountMissing.selector);
        _approveVault(vault, alice);
        vm.prank(alice);
        vm.expectRevert(IOpenVault.NotStarted.selector);
        vault.deposit(500e6, type(uint256).max);

        // Next block, the seed's credit late: no account yet, so the leader cannot start either.
        CoreSimulatorLib.nextBlock();
        _activateBy(vault, IOpenVault.CoreAccountMissing.selector);
        _fund(vault, attacker, 100e6);
        vm.prank(attacker);
        vm.expectRevert(IOpenVault.NotStarted.selector);
        vault.deposit(100e6, type(uint256).max);
    }

    /// @notice Control: with the account pre-created but activation one block late, activation waits for the seed
    ///         and the attacker's deposit is priced fairly.
    function test_activationOneBlockLateWaitsForSeed() public {
        _prefundNext();
        OpenVault vault = _create(_formDefaults());

        CoreSimulatorLib.nextBlock();
        _activateBy(vault, IOpenVault.NotActivated.selector);
        _fund(vault, attacker, 100e6);
        vm.prank(attacker);
        vm.expectRevert(IOpenVault.NotStarted.selector);
        vault.deposit(100e6, type(uint256).max);

        _nextBlocks(1);
        _activateBy(vault, 0);
        vm.prank(attacker);
        uint256 shares = vault.deposit(100e6, type(uint256).max);
        assertApproxEqRel(shares, 100e18, 0.001e18, "priced at 1");
    }

    /// @notice Control: with the seed credited on time, activation in the creation block still reverts (the PoC
    ///         activated there); from the next block the vault activates at the fair price and the attacker gains
    ///         nothing.
    function test_seedCreditedOnTimeGivesNoGain() public {
        _prefundNext();
        OpenVault vault = _create(_formDefaults());
        _activateBy(vault, IOpenVault.NotActivated.selector);

        _nextBlocks(1);
        _activateBy(vault, 0);
        assertApproxEqRel(vault.sharePrice(), 1e18, 0.001e18);
        _fund(vault, attacker, 100e6);
        vm.prank(attacker);
        uint256 shares = vault.deposit(100e6, type(uint256).max);
        _exit(vault, shares);
        assertLe(usdc.balanceOf(attacker), 100e6, "no gain");
    }
}
