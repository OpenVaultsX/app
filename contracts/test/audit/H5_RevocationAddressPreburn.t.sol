// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @title H-5. Agent mode: the leader registers the revocation address in advance, and no stop can start again.
/// @notice What the tests show
///         Every stop of an Agent-mode vault revokes the API key by registering a new agent at a fixed, predictable
///         address `keccak256(abi.encode(vault, "revoked", revocations + 1))`. `_registerAgent` refuses any address
///         used before, with no exception for revocation addresses, and `setAgent` accepts any address from the
///         leader. A leader who once registers `revoked(1)` as the agent (or passes it as `initialAgent` at creation)
///         and then switches back to a real key makes `_enterEmergency` revert with `AgentReused(revoked(1))` for
///         good: the revert also rolls back `revocations++`, so every later attempt hits the same address.
///         The drawdown stop, the overdue stop, the leader's own stop and the stop inside `recover` all revert, and
///         `distribute` stays closed. Pure HyperEVM logic: nothing here depends on how HyperCore is simulated.
///
///         Where (commit 066aded)
///         - contracts/src/OpenVaultBase.sol:405-411  `_registerAgent` reverts with `AgentReused` on a used address
///         - contracts/src/OpenVaultBase.sol:547-552  `_enterEmergency` calls `_revokeAgent` in Agent mode
///         - contracts/src/OpenVaultBase.sol:556-559  `_revokeAgent`: `revocations++`, address derived from the counter
///         - contracts/src/OpenVaultOps.sol:64-68     `setAgent` takes any non-zero address from the leader
///         - contracts/src/OpenVaultOps.sol:204-216   `triggerEmergency` (leader, overdue, drawdown)
///         - contracts/src/OpenVaultOps.sol:299-304   `recover` stops the vault when it finds money only the key could
///                                                    have moved
contract H5RevocationAddressPreburnTest is VaultTestBase {
    uint8 internal constant RECOVER_CORE_VAULT = 0;
    uint8 internal constant RECOVER_STAKE = 2;

    address internal leadersHlVault = makeAddr("leadersHlVault");
    address internal realKey = makeAddr("realKey");

    function _revoked(address vault, uint32 n) internal pure returns (address) {
        return address(uint160(uint256(keccak256(abi.encode(vault, "revoked", n)))));
    }

    function _none() internal pure returns (uint32[] memory) {
        return new uint32[](0);
    }

    function _noOids() internal pure returns (uint64[] memory) {
        return new uint64[](0);
    }

    function _reused(OpenVault vault) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(IOpenVault.AgentReused.selector, _revoked(address(vault), 1));
    }

    /// @dev The whole setup: two leader transactions, at any time before a stop is needed.
    function _burnRevocationAddress(OpenVault vault) internal {
        vm.startPrank(leader);
        vault.setAgent(_revoked(address(vault), 1));
        vault.setAgent(realKey);
        vm.stopPrank();
        assertEq(vault.agent(), realKey, "the leader trades on with a working key");
        assertTrue(vault.usedAgent(_revoked(address(vault), 1)), "the first revocation address is already used");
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

    /// Steps:
    /// 1. Agent-mode vault, maxDrawdownBps = 2000 (20%); alice deposits 10,000 USDC.
    /// 2. Control (state snapshot): the perp balance drops to 40%; after PRICE_CONFIRM_DELAY of sightings the keeper's
    ///    call stops the vault.
    /// 3. Same vault, but the leader first calls setAgent(revoked(1)) then setAgent(realKey).
    /// 4. The perp balance drops to 40% (share price below 0.41, three times the 20% limit). The confirming call
    ///    reverts with AgentReused(revoked(1)); `revocations` stays 0.
    /// 5. Six hours later the keeper's and the leader's stops revert the same way; `revokeAgent` and `distribute`
    ///    revert with NotEmergency.
    function test_drawdownStopRevertsAfterRevocationAddressUsed() public {
        OpenVault vault = _createVault(TradingMode.Agent);
        _deposit(vault, alice, 10_000e6);
        uint64 perp = hyperCore.readPerpBalance(address(vault), 0);

        // Control: an untouched vault is stopped once the drawdown is confirmed.
        uint256 snap = vm.snapshotState();
        _setPerpBalance(vault, perp * 40 / 100);
        _sightUntilTheLastCall(vault);
        vm.prank(keeper);
        vault.triggerEmergency(0, _none(), _none(), _noOids());
        assertTrue(vault.emergency(), "control: the drawdown stop fires");
        assertEq(vault.agent(), _revoked(address(vault), 1), "control: the key is revoked to revoked(1)");
        vm.revertToState(snap);

        _burnRevocationAddress(vault);
        _setPerpBalance(vault, perp * 40 / 100);
        assertLt(vault.sharePrice(), 0.41e18, "the vault lost 60%, three times its 20% limit");
        _sightUntilTheLastCall(vault);

        vm.prank(keeper);
        vm.expectRevert(_reused(vault));
        vault.triggerEmergency(0, _none(), _none(), _noOids());
        assertFalse(vault.emergency(), "the drawdown stop cannot start");
        assertEq(vault.revocations(), 0, "the counter is rolled back, so every later try hits the same address");

        vm.warp(block.timestamp + 6 hours);
        _sightUntilTheLastCall(vault);
        vm.prank(keeper);
        vm.expectRevert(_reused(vault));
        vault.triggerEmergency(0, _none(), _none(), _noOids());
        vm.prank(leader);
        vm.expectRevert(_reused(vault));
        vault.triggerEmergency(0, _none(), _none(), _noOids());

        vm.expectRevert(IOpenVault.NotEmergency.selector);
        vault.revokeAgent();
        vm.expectRevert(IOpenVault.NotEmergency.selector);
        vault.distribute(10);
    }

    /// Steps:
    /// 1. Agent-mode vault with the drawdown stop off (maxDrawdownBps = 10000); alice deposits 10,000 USDC
    ///    (perp balance about 10,999 USDC with the leader's seed).
    /// 2. Alice requests a withdrawal of all her shares. Before the queue's USDC arrives, the key moves the whole perp
    ///    balance into a Hyperliquid vault the contract does not track, locked for one day.
    /// 3. `processWithdrawal` cannot pay. After WITHDRAWAL_GRACE:
    ///    - control (no setAgent calls): the overdue stop fires, and separately `recover(0, leadersHlVault)` stops the
    ///      vault and asks for the money back;
    ///    - with revoked(1) used in advance: both calls revert with AgentReused(revoked(1)).
    /// 4. Alice's withdrawal stays unpaid, the vault is not stopped, and the full perp balance stays in the
    ///    Hyperliquid vault, where only the key can move it.
    function test_overdueStopAndRecoverRevertWhileMoneyParked() public {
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
            uint256 id = vault.withdraw(aliceShares, 0, _none());
            assertFalse(_paid(vault, id));
            // The key's API action reaches HyperCore before the vault's CoreWriter actions: the whole perp balance
            // goes into a Hyperliquid vault, locked for a day.
            _setPerpBalance(vault, 0);
            CoreSimulatorLib.forceVaultEquity(
                address(vault), leadersHlVault, perp, uint64(block.timestamp + 1 days) * 1000
            );
            _nextBlocks(2);
            vm.prank(keeper);
            vault.processWithdrawal(id, _none());
            assertFalse(_paid(vault, id), "nothing left to pay alice with");

            vm.warp(block.timestamp + vault.WITHDRAWAL_GRACE() + 1);

            if (!burned) {
                uint256 inner = vm.snapshotState();
                vm.prank(keeper);
                vault.triggerEmergency(id, _none(), _none(), _noOids());
                assertTrue(vault.emergency(), "control: the overdue stop fires");
                vm.revertToState(inner);
                vm.prank(keeper);
                vault.recover(RECOVER_CORE_VAULT, abi.encode(leadersHlVault));
                assertTrue(vault.emergency(), "control: recover stops the vault and asks for the money");
                continue;
            }

            vm.prank(keeper);
            vm.expectRevert(_reused(vault));
            vault.triggerEmergency(id, _none(), _none(), _noOids());
            vm.prank(keeper);
            vm.expectRevert(_reused(vault));
            vault.recover(RECOVER_CORE_VAULT, abi.encode(leadersHlVault));

            assertFalse(vault.emergency(), "no stop, so no distribution either");
            assertFalse(_paid(vault, id), "alice's 10,000 USDC withdrawal stays unpaid");
            assertEq(
                PrecompileLib.userVaultEquity(address(vault), leadersHlVault).equity,
                perp,
                "the money stays in the Hyperliquid vault: only the key can move it"
            );
            assertEq(usdc.balanceOf(address(vault)), 0);
        }
    }

    /// Steps:
    /// 1. The clone address is `create(factory, nonce)`, known before the creating transaction. The leader passes
    ///    revoked(predicted, 1) as `initialAgent`; activation registers it. No setAgent(revoked) call is needed.
    /// 2. One ordinary key change later (setAgent(realKey)) alice deposits 10,000 USDC.
    /// 3. The leader's own stop reverts with AgentReused(revoked(1)).
    /// 4. The key stakes 5 HYPE; `recover(STAKE)` finds it and must stop the vault, but reverts the same way.
    function test_revocationAddressUsedAsInitialAgentAtCreation() public {
        address predicted = vm.computeCreateAddress(address(factory), vm.getNonce(address(factory)));
        VaultParams memory params = _params(TradingMode.Agent);
        params.initialAgent = _revoked(predicted, 1);
        OpenVault vault = _createVault(params);
        assertEq(address(vault), predicted, "the vault address was known in advance");
        assertTrue(vault.usedAgent(_revoked(address(vault), 1)), "activation registered the first revocation address");

        vm.prank(leader);
        vault.setAgent(realKey);
        _deposit(vault, alice, 10_000e6);

        vm.prank(leader);
        vm.expectRevert(_reused(vault));
        vault.triggerEmergency(0, _none(), _none(), _noOids());

        CoreSimulatorLib.forceStakingBalance(address(vault), 5e8);
        assertGt(PrecompileLib.delegatorSummary(address(vault)).undelegated, 0);
        vm.prank(keeper);
        vm.expectRevert(_reused(vault));
        vault.recover(RECOVER_STAKE, "");

        assertFalse(vault.emergency());
        assertEq(vault.revocations(), 0);
    }
}
