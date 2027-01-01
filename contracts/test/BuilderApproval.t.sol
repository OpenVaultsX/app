// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";

import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {OpenVault} from "../src/OpenVault.sol";
import {IOpenVault} from "../src/interfaces/IOpenVault.sol";
import {TradingMode} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

/// @notice `approveBuilder`: a vault approves the builder fee at activation only; a later `setBuilder` on the factory
///         reaches vaults created before it through this anyone-callable re-approval.
contract BuilderApprovalTest is VaultTestBase {
    address internal newBuilder = makeAddr("newBuilder");

    function _approval(uint64 rate, address to) internal pure returns (bytes memory) {
        return _action(HLConstants.APPROVE_BUILDER_FEE_ACTION, abi.encode(rate, to));
    }

    /// @dev Number of builder-fee approvals `vault` sent in the recorded logs.
    function _approvalsSent(Vm.Log[] memory logs, address vault) internal pure returns (uint256 n) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] != RawAction.selector || address(uint160(uint256(logs[i].topics[1]))) != vault) {
                continue;
            }
            bytes memory data = abi.decode(logs[i].data, (bytes));
            if (uint8(data[3]) == uint8(HLConstants.APPROVE_BUILDER_FEE_ACTION)) n++;
        }
    }

    /// @notice A builder set after creation reaches an existing vault: anyone sends the approval with the factory's
    ///         current builder and a rate no higher than the vault's, and the vault's `builder` / `builderMaxFeeRate`
    ///         follow. (Since review 2 a raise needs the leader: `test_fixed_*` in
    ///         test/regressions/fees/BuilderRate.t.sol.)
    function test_approveBuilder_anyoneSendsTheFactorysNewBuilder() public {
        OpenVault vault = _createVault(TradingMode.Agent);
        assertEq(vault.builder(), builder);
        vm.prank(owner);
        factory.setBuilder(newBuilder, BUILDER_MAX_FEE);

        vm.expectEmit(true, false, false, true, CORE_WRITER);
        emit RawAction(address(vault), _approval(BUILDER_MAX_FEE, newBuilder));
        vm.expectEmit(true, false, false, true, address(vault));
        emit IOpenVault.BuilderApproved(newBuilder, BUILDER_MAX_FEE);
        vm.prank(keeper);
        vault.approveBuilder();
        assertEq(vault.builder(), newBuilder);
        assertEq(vault.builderMaxFeeRate(), BUILDER_MAX_FEE);

        // A rate change alone is a change too.
        vm.prank(owner);
        factory.setBuilder(newBuilder, 40);
        vm.expectEmit(true, false, false, true, CORE_WRITER);
        emit RawAction(address(vault), _approval(40, newBuilder));
        vm.prank(keeper);
        vault.approveBuilder();
        assertEq(vault.builderMaxFeeRate(), 40);
    }

    /// @notice Nothing changed: an outsider's call sends nothing (no spam of actions from the vault's account); the
    ///         leader may resend the same approval, since a failed HyperCore action is silent.
    function test_approveBuilder_unchanged_outsiderNoOp_leaderResends() public {
        OpenVault vault = _createVault(TradingMode.Strict);
        vm.recordLogs();
        vm.prank(keeper);
        vault.approveBuilder();
        assertEq(_approvalsSent(vm.getRecordedLogs(), address(vault)), 0, "outsider, unchanged: nothing sent");

        vm.expectEmit(true, false, false, true, CORE_WRITER);
        emit RawAction(address(vault), _approval(BUILDER_MAX_FEE, builder));
        vm.prank(leader);
        vault.approveBuilder();
    }

    /// @notice The factory has no builder: a no-op for everyone, and the vault keeps what it approved.
    function test_approveBuilder_zeroBuilder_noOp() public {
        OpenVault vault = _createVault(TradingMode.Agent);
        vm.prank(owner);
        factory.setBuilder(address(0), 0);
        vm.recordLogs();
        vm.prank(keeper);
        vault.approveBuilder();
        vm.prank(leader);
        vault.approveBuilder();
        assertEq(_approvalsSent(vm.getRecordedLogs(), address(vault)), 0, "nothing sent");
        assertEq(vault.builder(), builder);
    }

    /// @notice Before activation the call activates the vault first (which approves the builder of its creation) and
    ///         then approves the factory's current one; in the creation block it reverts like every other call.
    function test_approveBuilder_beforeActivation_activatesThenApproves() public {
        vm.prank(leader);
        OpenVault vault = OpenVault(payable(factory.createVault{value: CREATION_FEE}(_params(TradingMode.Agent), SEED)));
        vm.prank(owner);
        factory.setBuilder(newBuilder, 30);
        vm.expectRevert(IOpenVault.NotActivated.selector);
        vault.approveBuilder();
        _nextBlocks(1);
        vm.expectEmit(true, false, false, true, CORE_WRITER);
        emit RawAction(address(vault), _approval(BUILDER_MAX_FEE, builder));
        vm.expectEmit(true, false, false, true, CORE_WRITER);
        emit RawAction(address(vault), _approval(30, newBuilder));
        vm.prank(keeper);
        vault.approveBuilder();
        assertTrue(vault.activated());
        assertEq(vault.builder(), newBuilder);
    }
}
