// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";

import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {OpenVault} from "../../../src/OpenVault.sol";
import {VaultFactory} from "../../../src/VaultFactory.sol";
import {TradingMode} from "../../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../../utils/VaultTestBase.sol";

/// @notice Second review, LOW: before `approveBuilder` a vault approved the builder and max fee rate the factory had
///         when the vault was created. With it anyone pushed the factory's current values to every existing vault,
///         and `VaultFactory.setBuilder` put no bound on `maxFeeRate` (the PoC raised 50 to 50,000 tenths of a bp,
///         5%). Fixed: the factory caps the rate in code (MAX_BUILDER_FEE_RATE = 100, 0.1%), and an outsider passes
///         on only a rate no higher than the vault's own; a raise needs the vault's leader.
contract BuilderRateRegressionTest is VaultTestBase {
    function _approval(uint64 rate, address to) internal pure returns (bytes memory) {
        return _action(HLConstants.APPROVE_BUILDER_FEE_ACTION, abi.encode(rate, to));
    }

    function _approvalsSent(Vm.Log[] memory logs, address vault) internal pure returns (uint256 n) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] != RawAction.selector || address(uint160(uint256(logs[i].topics[1]))) != vault) {
                continue;
            }
            bytes memory data = abi.decode(logs[i].data, (bytes));
            if (uint8(data[3]) == uint8(HLConstants.APPROVE_BUILDER_FEE_ACTION)) n++;
        }
    }

    /// @notice Was: the owner set 50,000 and every vault could be made to approve it. Fixed: above 100 (0.1%) the
    ///         factory refuses, in `setBuilder` and in its constructor.
    function test_fixed_setBuilder_rateCappedInCode() public {
        assertEq(factory.MAX_BUILDER_FEE_RATE(), 100);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "builderMaxFeeRate"));
        factory.setBuilder(builder, 50_000);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "builderMaxFeeRate"));
        factory.setBuilder(builder, 101);
        vm.prank(owner);
        factory.setBuilder(builder, 100);
        assertEq(factory.builderMaxFeeRate(), 100);

        address impl = factory.implementation();
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "builderMaxFeeRate"));
        new VaultFactory(
            impl,
            owner,
            payable(address(feeRouter)),
            CREATION_FEE,
            0,
            0,
            0,
            builder,
            101,
            address(referralRouter),
            _referralShares(),
            0
        );
    }

    /// @notice A raise (50 -> 80, within the cap) reaches an existing vault only through its leader: an outsider's
    ///         call sends nothing and the vault keeps approving 50.
    function test_fixed_outsiderCannotRaiseTheRate_leaderCan() public {
        OpenVault vault = _createVault(TradingMode.Agent);
        assertEq(vault.builderMaxFeeRate(), BUILDER_MAX_FEE);
        vm.prank(owner);
        factory.setBuilder(builder, 80);

        vm.recordLogs();
        vm.prank(makeAddr("anyone"));
        vault.approveBuilder();
        assertEq(_approvalsSent(vm.getRecordedLogs(), address(vault)), 0, "an outsider cannot raise it");
        assertEq(vault.builderMaxFeeRate(), BUILDER_MAX_FEE);

        vm.expectEmit(true, false, false, true, CORE_WRITER);
        emit RawAction(address(vault), _approval(80, builder));
        vm.prank(leader);
        vault.approveBuilder();
        assertEq(vault.builderMaxFeeRate(), 80, "the leader accepted the raise");
    }

    /// @notice A lower rate, or a new builder at no higher rate, anyone passes on.
    function test_fixed_outsiderPassesOnALowerRateOrANewBuilder() public {
        OpenVault vault = _createVault(TradingMode.Agent);
        address other = makeAddr("otherBuilder");
        vm.prank(owner);
        factory.setBuilder(other, BUILDER_MAX_FEE);
        vm.expectEmit(true, false, false, true, CORE_WRITER);
        emit RawAction(address(vault), _approval(BUILDER_MAX_FEE, other));
        vm.prank(makeAddr("anyone"));
        vault.approveBuilder();
        assertEq(vault.builder(), other);

        vm.prank(owner);
        factory.setBuilder(other, 10);
        vm.expectEmit(true, false, false, true, CORE_WRITER);
        emit RawAction(address(vault), _approval(10, other));
        vm.prank(makeAddr("anyone"));
        vault.approveBuilder();
        assertEq(vault.builderMaxFeeRate(), 10);

        // Back up to 50: lower than before for nobody, a raise for this vault: the leader's call only.
        vm.prank(owner);
        factory.setBuilder(other, BUILDER_MAX_FEE);
        vm.recordLogs();
        vm.prank(makeAddr("anyone"));
        vault.approveBuilder();
        assertEq(_approvalsSent(vm.getRecordedLogs(), address(vault)), 0);
        assertEq(vault.builderMaxFeeRate(), 10);
    }
}
