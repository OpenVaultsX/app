// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";

import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {OpenVault} from "../src/OpenVault.sol";
import {IOpenVault} from "../src/interfaces/IOpenVault.sol";
import {TradingMode} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

/// @notice The leader referrer as a second builder: a vault created with a leader code (or by a leader whose referrer
///         the router keeps) approves the referrer's builder fee next to the platform's at activation, at the
///         platform's rate of that moment, for good. `approveBuilder` moves the platform's approval only; the leader's
///         call resends both.
contract ReferrerBuilderTest is VaultTestBase {
    bytes32 internal constant LEADER_CODE = bytes32("leader-friend");

    address internal leaderRef = makeAddr("leaderRef");
    address internal newBuilder = makeAddr("newBuilder");

    function setUp() public override {
        super.setUp();
        vm.prank(leaderRef);
        referralRouter.register("leader-friend");
    }

    function _approval(uint64 rate, address to) internal pure returns (bytes memory) {
        return _action(HLConstants.APPROVE_BUILDER_FEE_ACTION, abi.encode(rate, to));
    }

    /// @dev Builder-fee approvals `vault` sent in the recorded logs, and how many of them went to `to`.
    function _approvalsSent(Vm.Log[] memory logs, address vault, address to)
        internal
        pure
        returns (uint256 all, uint256 toBuilder)
    {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] != RawAction.selector || address(uint160(uint256(logs[i].topics[1]))) != vault) {
                continue;
            }
            bytes memory data = abi.decode(logs[i].data, (bytes));
            if (uint8(data[3]) != uint8(HLConstants.APPROVE_BUILDER_FEE_ACTION)) continue;
            all++;
            if (keccak256(data) == keccak256(_approval(BUILDER_MAX_FEE, to))) toBuilder++;
        }
    }

    /// @dev A vault created with the leader code, not yet activated.
    function _referredVault() internal returns (OpenVault vault) {
        vm.prank(leader);
        vault =
            OpenVault(payable(factory.createVault{value: CREATION_FEE}(_params(TradingMode.Agent), SEED, LEADER_CODE)));
        _nextBlocks(1);
    }

    function test_activation_approvesThePlatformAndTheReferrer() public {
        OpenVault vault = _referredVault();
        assertEq(vault.referrerBuilder(), leaderRef, "the leader referrer is the second builder");
        assertEq(vault.referrerBuilderMaxFeeRate(), BUILDER_MAX_FEE, "at the platform's rate of creation");
        assertEq(vault.builder(), builder, "the platform's builder stays");

        vm.recordLogs();
        vm.expectEmit(true, false, false, true, address(vault));
        emit IOpenVault.ReferrerBuilderApproved(leaderRef, BUILDER_MAX_FEE);
        vault.activate();
        (uint256 all, uint256 toReferrer) = _approvalsSent(vm.getRecordedLogs(), address(vault), leaderRef);
        assertEq(all, 2, "two approvals: the platform's builder and the referrer");
        assertEq(toReferrer, 1);
    }

    function test_activation_noReferrer_onlyThePlatform() public {
        vm.prank(leader);
        OpenVault vault = OpenVault(payable(factory.createVault{value: CREATION_FEE}(_params(TradingMode.Agent), SEED)));
        _nextBlocks(1);
        assertEq(vault.referrerBuilder(), address(0));
        vm.recordLogs();
        vault.activate();
        (uint256 all,) = _approvalsSent(vm.getRecordedLogs(), address(vault), leaderRef);
        assertEq(all, 1);
    }

    /// @notice With no platform builder fee at creation an approval would earn nothing: none is kept.
    function test_creation_zeroRate_noReferrerBuilder() public {
        vm.prank(owner);
        factory.setBuilder(address(0), 0);
        OpenVault vault = _referredVault();
        assertEq(vault.leaderReferrer(), leaderRef, "the referrer still gets the fee shares");
        assertEq(vault.referrerBuilder(), address(0));
        vm.recordLogs();
        vault.activate();
        (uint256 all,) = _approvalsSent(vm.getRecordedLogs(), address(vault), leaderRef);
        assertEq(all, 0);
    }

    /// @notice A leader who has a referrer (set with a deposit or on the router) creates a vault without a code: that
    ///         referrer is the vault's leader referrer, with the creation fee share and the builder approval.
    function test_creation_noCode_takesTheLeadersOwnReferrer() public {
        vm.prank(leader);
        referralRouter.setReferrer(LEADER_CODE);
        uint256 treasuryBefore = address(feeRouter).balance;
        vm.prank(leader);
        OpenVault vault = OpenVault(payable(factory.createVault{value: CREATION_FEE}(_params(TradingMode.Agent), SEED)));
        assertEq(vault.leaderReferrer(), leaderRef);
        assertEq(vault.referrerBuilder(), leaderRef);
        uint256 part = CREATION_FEE * REFERRAL_CREATION_SHARE_BPS / 10_000;
        assertEq(referralRouter.hypeBalance(leaderRef), part);
        assertEq(address(feeRouter).balance - treasuryBefore, CREATION_FEE - part);
    }

    /// @notice A new platform builder reaches the vault through anyone's `approveBuilder`, as before; the referrer's
    ///         approval is neither sent again nor touched.
    function test_approveBuilder_outsiderMovesThePlatformsOnly() public {
        OpenVault vault = _referredVault();
        vault.activate();
        vm.prank(owner);
        factory.setBuilder(newBuilder, 40);
        vm.recordLogs();
        vm.prank(keeper);
        vault.approveBuilder();
        (uint256 all, uint256 toReferrer) = _approvalsSent(vm.getRecordedLogs(), address(vault), leaderRef);
        assertEq(all, 1, "the platform's new approval only");
        assertEq(toReferrer, 0);
        assertEq(vault.builder(), newBuilder);
        assertEq(vault.builderMaxFeeRate(), 40);
        assertEq(vault.referrerBuilder(), leaderRef, "unchanged");
        assertEq(vault.referrerBuilderMaxFeeRate(), BUILDER_MAX_FEE, "unchanged");
    }

    /// @notice The leader's call resends both approvals (a failed HyperCore action is silent), the referrer's with the
    ///         same address and rate as at activation, even after the platform's builder changed or went away.
    function test_approveBuilder_leaderResendsBoth_referrerFixed() public {
        OpenVault vault = _referredVault();
        vault.activate();

        vm.recordLogs();
        vm.prank(leader);
        vault.approveBuilder();
        (uint256 all, uint256 toReferrer) = _approvalsSent(vm.getRecordedLogs(), address(vault), leaderRef);
        assertEq(all, 2, "unchanged platform builder: both resent");
        assertEq(toReferrer, 1);

        // The platform raises its rate and later drops its builder: the referrer's approval stays as it was.
        vm.prank(owner);
        factory.setBuilder(newBuilder, 80);
        vm.prank(leader);
        vault.approveBuilder();
        assertEq(vault.builderMaxFeeRate(), 80);
        assertEq(vault.referrerBuilderMaxFeeRate(), BUILDER_MAX_FEE);

        vm.prank(owner);
        factory.setBuilder(address(0), 0);
        vm.recordLogs();
        vm.prank(leader);
        vault.approveBuilder();
        (all, toReferrer) = _approvalsSent(vm.getRecordedLogs(), address(vault), leaderRef);
        assertEq(all, 1, "no platform builder: the referrer's approval alone");
        assertEq(toReferrer, 1);
        assertEq(vault.referrerBuilder(), leaderRef);

        // An outsider sends nothing while the factory has no builder.
        vm.recordLogs();
        vm.prank(keeper);
        vault.approveBuilder();
        (all,) = _approvalsSent(vm.getRecordedLogs(), address(vault), leaderRef);
        assertEq(all, 0);
    }
}
