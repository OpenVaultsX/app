// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @title H-5 regression: a leader cannot make the stop revert by registering the revocation address in advance.
/// @notice At commit 066aded every stop of an Agent-mode vault revoked the API key by registering a new agent at the
///         predictable address `keccak256(abi.encode(vault, "revoked", revocations + 1))`, and `_registerAgent`
///         refuses a used address. A leader who once registered `revoked(1)` (with `setAgent`, or as `initialAgent`
///         at creation) made `_enterEmergency` revert for good: no drawdown stop, no overdue stop, no leader stop, no
///         stop inside `recover`, and `distribute` stayed closed.
///
///         Fix: `_revokeAgent` derives the address from
///         `keccak256(abi.encode(vault, "revoked", revocations, blockhash(block.number - 1)))` and steps past any
///         used address. The PoC steps are kept; each test now checks that the stop goes through, the key is replaced
///         by a fresh address, and (where the PoC showed it blocked) the holders are paid. The strongest form of the
///         attack, registering the new-formula address inside the stop's own block, is also checked: the loop skips
///         it.
contract H5RevocationAddressPreburnTest is VaultTestBase {
    uint8 internal constant RECOVER_CORE_VAULT = 0;
    uint8 internal constant RECOVER_STAKE = 2;

    address internal leadersHlVault = makeAddr("leadersHlVault");
    address internal realKey = makeAddr("realKey");
    address internal nextKey = makeAddr("nextKey");

    /// @dev The revocation address of commit 066aded, the one the PoC registered in advance.
    function _oldRevoked(address vault, uint32 n) internal pure returns (address) {
        return address(uint160(uint256(keccak256(abi.encode(vault, "revoked", n)))));
    }

    /// @dev The revocation address `_revokeAgent` derives for counter `n` in the current block.
    function _revoked(address vault, uint32 n) internal view returns (address) {
        return address(uint160(uint256(keccak256(abi.encode(vault, "revoked", n, blockhash(block.number - 1))))));
    }

    function _none() internal pure returns (uint32[] memory) {
        return new uint32[](0);
    }

    function _noOids() internal pure returns (uint64[] memory) {
        return new uint64[](0);
    }

    /// @dev The PoC's setup: two leader transactions, at any time before a stop is needed.
    function _burnRevocationAddress(OpenVault vault) internal {
        vm.startPrank(leader);
        vault.setAgent(_oldRevoked(address(vault), 1));
        vault.setAgent(realKey);
        vm.stopPrank();
        assertEq(vault.agent(), realKey, "the leader trades on with a working key");
        assertTrue(vault.usedAgent(_oldRevoked(address(vault), 1)), "the old first revocation address is used");
    }

    /// @dev The strongest form: in the stop's own block, where the last block hash is known, the leader registers the
    ///      address the stop would derive first, then moves on to a working key (a used one cannot come back).
    function _burnInThisBlock(OpenVault vault) internal {
        address next = _revoked(address(vault), vault.revocations() + 1);
        vm.startPrank(leader);
        vault.setAgent(next);
        vault.setAgent(nextKey);
        vm.stopPrank();
        assertTrue(vault.usedAgent(next));
    }

    /// @dev The stop replaced the key with the fresh revocation address for counter `n`.
    function _assertRevoked(OpenVault vault, uint32 n) internal view {
        assertTrue(vault.emergency(), "the vault is stopped");
        assertEq(vault.revocations(), n);
        assertEq(vault.agent(), _revoked(address(vault), n), "the key is replaced by a fresh revocation address");
        assertTrue(vault.agent() != realKey && vault.agent() != nextKey, "no key the leader holds");
    }

    /// @dev Anyone reports the drawdown every PRICE_CONFIRM_DELAY / 4 for PRICE_CONFIRM_DELAY, except the last call.
    function _sightUntilTheLastCall(OpenVault vault) internal {
        vm.prank(keeper);
        vault.triggerEmergency(0, _none(), _none(), _noOids());
        uint256 confirmAt = block.timestamp + vault.PRICE_CONFIRM_DELAY();
        uint256 step = vault.PRICE_CONFIRM_DELAY() / 4;
        for (uint256 i = 0; i < 3; i++) {
            vm.warp(block.timestamp + step);
            vm.prank(keeper);
            vault.triggerEmergency(0, _none(), _none(), _noOids());
            assertFalse(vault.emergency());
        }
        vm.warp(confirmAt);
    }

    /// Steps (as in the PoC):
    /// 1. Agent-mode vault, maxDrawdownBps = 2000 (20%); alice deposits 10,000 USDC.
    /// 2. Control (state snapshot): the perp balance drops to 40%; after PRICE_CONFIRM_DELAY of sightings the keeper's
    ///    call stops the vault.
    /// 3. Same vault, but the leader first calls setAgent(old revoked(1)) then setAgent(realKey).
    /// 4. The perp balance drops to 40% (share price below 0.41). In the confirming block the leader also registers
    ///    the new-formula address for counter 1 and moves on to another working key.
    /// Checked: the confirming call stops the vault (the PoC reverted with AgentReused), the loop skips the used
    /// address so the key becomes the counter-2 address, `revokeAgent` works after the stop, and the distribution
    /// pays alice her 10,000 / 10,999 of the 4,399.6 left (about 4,000 USDC).
    function test_fixed_drawdownStopConfirmsAfterRevocationAddressUsed() public {
        OpenVault vault = _createVault(TradingMode.Agent);
        _deposit(vault, alice, 10_000e6);
        uint64 perp = hyperCore.readPerpBalance(address(vault), 0);

        // Control: an untouched vault is stopped once the drawdown is confirmed.
        uint256 snap = vm.snapshotState();
        _setPerpBalance(vault, perp * 40 / 100);
        _sightUntilTheLastCall(vault);
        vm.prank(keeper);
        vault.triggerEmergency(0, _none(), _none(), _noOids());
        _assertRevoked(vault, 1);
        vm.revertToState(snap);

        _burnRevocationAddress(vault);
        _setPerpBalance(vault, perp * 40 / 100);
        assertLt(vault.sharePrice(), 0.41e18, "the vault lost 60%, three times its 20% limit");
        _sightUntilTheLastCall(vault);

        _burnInThisBlock(vault);
        vm.prank(keeper);
        vault.triggerEmergency(0, _none(), _none(), _noOids());
        _assertRevoked(vault, 2);

        // After the stop anyone can revoke again, and the distribution pays the holders.
        vm.warp(block.timestamp + 6 hours);
        vault.revokeAgent();
        assertEq(vault.revocations(), 3);
        uint256 before = usdc.balanceOf(alice);
        _distributeAll(vault, 10);
        uint256 got = usdc.balanceOf(alice) - before;
        emit log_named_decimal_uint("alice paid by the distribution (USDC)", got, 6);
        assertApproxEqAbs(got, uint256(perp) * 40 / 100 * 10_000e6 / 10_999e6, 2e6, "alice gets her pro-rata share");
    }

    /// Steps (as in the PoC):
    /// 1. Agent-mode vault with the drawdown stop off (maxDrawdownBps = 10000); alice deposits 10,000 USDC
    ///    (perp balance about 10,999 USDC with the leader's seed).
    /// 2. Alice requests a withdrawal of all her shares. Before the queue's USDC arrives, the key moves the whole perp
    ///    balance into a Hyperliquid vault the contract does not track, locked for one day.
    /// 3. `processWithdrawal` cannot pay. After WITHDRAWAL_GRACE, once as a control and once with old revoked(1) used
    ///    in advance and the new-formula address registered in the stop's own block:
    /// Checked: the overdue stop fires and, separately, `recover(0, leadersHlVault)` stops the vault (the PoC reverted
    /// both with AgentReused); the key is replaced either way, so it cannot move the parked money again.
    function test_fixed_overdueStopAndRecoverWorkWhileMoneyParked() public {
        VaultParams memory params = _params(TradingMode.Agent);
        params.maxDrawdownBps = 10_000;
        OpenVault vault = _createVault(params);
        uint256 aliceShares = _deposit(vault, alice, 10_000e6);
        uint64 perp = hyperCore.readPerpBalance(address(vault), 0);
        assertApproxEqAbs(perp, 10_999e6, 1e6);

        uint256 snap = vm.snapshotState();
        for (uint256 run = 0; run < 2; run++) {
            bool burned = run == 1;
            if (burned) {
                vm.revertToState(snap);
                _burnRevocationAddress(vault);
            }

            vm.prank(alice);
            uint256 id = vault.withdraw(aliceShares, 0, WITHDRAW_SLIPPAGE_BPS, _none());
            assertFalse(_paid(vault, id));
            // The key's API action reaches HyperCore before the vault's CoreWriter actions: the whole perp balance
            // goes into a Hyperliquid vault, locked for a day.
            _setPerpBalance(vault, 0);
            CoreSimulatorLib.forceVaultEquity(
                address(vault), leadersHlVault, perp, uint64(block.timestamp + 1 days) * 1000
            );
            _nextBlocks(2);
            vm.prank(keeper);
            vault.processWithdrawal(id);
            assertFalse(_paid(vault, id), "nothing left to pay alice with");

            vm.warp(block.timestamp + vault.WITHDRAWAL_GRACE() + 1);
            uint32 n = burned ? 2 : 1;

            uint256 inner = vm.snapshotState();
            if (burned) _burnInThisBlock(vault);
            vm.prank(keeper);
            vault.triggerEmergency(id, _none(), _none(), _noOids());
            _assertRevoked(vault, n);
            vm.revertToState(inner);

            if (burned) _burnInThisBlock(vault);
            vm.prank(keeper);
            vault.recover(RECOVER_CORE_VAULT, abi.encode(leadersHlVault));
            _assertRevoked(vault, n);
        }
    }

    /// Steps (as in the PoC):
    /// 1. The clone address is `create(factory, nonce)`, known before the creating transaction. The leader passes
    ///    old revoked(predicted, 1) as `initialAgent`; activation registers it.
    /// 2. One ordinary key change later (setAgent(realKey)) alice deposits 10,000 USDC.
    /// Checked: the leader's own stop goes through and replaces the key (the PoC reverted with AgentReused); from the
    /// same state, `recover(STAKE)` on 5 staked HYPE stops the vault the same way.
    function test_fixed_revocationAddressUsedAsInitialAgentAtCreation() public {
        address predicted = vm.computeCreateAddress(address(factory), vm.getNonce(address(factory)));
        VaultParams memory params = _params(TradingMode.Agent);
        params.initialAgent = _oldRevoked(predicted, 1);
        OpenVault vault = _createVault(params);
        assertEq(address(vault), predicted, "the vault address was known in advance");
        assertTrue(vault.usedAgent(_oldRevoked(address(vault), 1)), "activation registered the old revocation address");

        vm.prank(leader);
        vault.setAgent(realKey);
        _deposit(vault, alice, 10_000e6);

        uint256 snap = vm.snapshotState();
        vm.prank(leader);
        vault.triggerEmergency(0, _none(), _none(), _noOids());
        _assertRevoked(vault, 1);
        vm.revertToState(snap);

        CoreSimulatorLib.forceStakingBalance(address(vault), 5e8);
        assertGt(PrecompileLib.delegatorSummary(address(vault)).undelegated, 0);
        vm.prank(keeper);
        vault.recover(RECOVER_STAKE, "");
        _assertRevoked(vault, 1);
    }
}
