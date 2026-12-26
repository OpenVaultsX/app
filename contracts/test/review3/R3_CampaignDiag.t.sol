// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {console} from "forge-std/console.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";

import {CloseCost, TrackedSpot, Withdrawal} from "../../src/types/VaultTypes.sol";
import {StrictRandomHandler} from "../invariant/StrictRandomHandler.sol";
import {StrictRandomBase} from "../invariant/StrictRandomInvariants.t.sol";

/// @notice Review 3: the reviewer's liveness-hunting variant of the random strict-vault campaign (same handler, actions
///         and checks as StrictRandomInvariants). It tolerated the conservation rules (R3-2, an in-flight deposit read
///         as landed, tripped them) and the MAX_ACTIVE rule (a harness false positive), drove up to 200 pay rounds and
///         sent one more `distribute` for USDC that landed after the drive called the distribution done. After the
///         fixes nothing is tolerated: R3-2 is fixed in the contracts, and the handler sets its MAX_ACTIVE flag during
///         measurements, pays until nothing is owed (bounded, `StrictRandomHandler.PAY_ROUNDS`) and does not call the
///         distribution done while USDC asked from HyperCore is on its way. Kept as an opt-in diagnostic (it duplicates
///         the main campaign): `R3_DIAG=true forge test --mc R3CampaignDiag` with bounded `FOUNDRY_INVARIANT_RUNS` /
///         `FOUNDRY_INVARIANT_DEPTH`; it prints the state when a withdrawal stays owed. `R3_TRACE=true` logs the active
///         counts at each invariant check.
contract R3CampaignDiagTest is StrictRandomBase {
    function setUp() public override {
        super.setUp();
        vm.skip(!vm.envOr("R3_DIAG", false));
        bytes4[] memory selectors = new bytes4[](30);
        uint256 n;
        selectors[n++] = StrictRandomHandler.deposit.selector;
        selectors[n++] = StrictRandomHandler.deposit.selector;
        selectors[n++] = StrictRandomHandler.withdraw.selector;
        selectors[n++] = StrictRandomHandler.withdraw.selector;
        selectors[n++] = StrictRandomHandler.process.selector;
        selectors[n++] = StrictRandomHandler.process.selector;
        selectors[n++] = StrictRandomHandler.closeFor.selector;
        selectors[n++] = StrictRandomHandler.closeFor.selector;
        selectors[n++] = StrictRandomHandler.placeOrder.selector;
        selectors[n++] = StrictRandomHandler.placeOrder.selector;
        selectors[n++] = StrictRandomHandler.placeOrder.selector;
        selectors[n++] = StrictRandomHandler.openMany.selector;
        selectors[n++] = StrictRandomHandler.cancelOrder.selector;
        selectors[n++] = StrictRandomHandler.spotTrade.selector;
        selectors[n++] = StrictRandomHandler.pruneOrReactivate.selector;
        selectors[n++] = StrictRandomHandler.pruneOrReactivate.selector;
        selectors[n++] = StrictRandomHandler.moveOracle.selector;
        selectors[n++] = StrictRandomHandler.moveOracle.selector;
        selectors[n++] = StrictRandomHandler.advance.selector;
        selectors[n++] = StrictRandomHandler.warp.selector;
        selectors[n++] = StrictRandomHandler.donate.selector;
        selectors[n++] = StrictRandomHandler.setTunables.selector;
        selectors[n++] = StrictRandomHandler.builder.selector;
        selectors[n++] = StrictRandomHandler.stopAttempt.selector;
        selectors[n++] = StrictRandomHandler.emergencyClose.selector;
        selectors[n++] = StrictRandomHandler.distribute.selector;
        selectors[n++] = StrictRandomHandler.chaos.selector;
        selectors[n++] = StrictRandomHandler.chaos.selector;
        selectors[n++] = StrictRandomHandler.withdraw.selector;
        selectors[n++] = StrictRandomHandler.process.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
        targetContract(address(handler));
    }

    function invariant_r3_allRules() public view {
        if (vm.envOr("R3_TRACE", false)) {
            (uint32[] memory active,) = vault.activeMarkets(0);
            (,, TrackedSpot[] memory tracked,) = vault.lists();
            console.log("step", handler.step());
            console.log("  active perps / tracked tokens", active.length, tracked.length);
            console.log("  emergency / measuring", vault.emergency() ? 1 : 0, vault.measuring());
            console.log("  flag reactivatedPastMax", handler.reactivatedPastMax() ? 1 : 0);
        }
        assertEq(handler.violations(), 0, handler.firstViolation());
    }

    function afterInvariant() public {
        handler.settleAll();
        emit log_named_uint("pay rounds the drive needed", handler.payRoundsMax());
        if (vault.totalOwed() != 0) _dump("owed after the drive");
        assertEq(handler.violations(), 0, handler.firstViolation());
        assertTrue(handler.distributionDone(), "distribution done");
        assertEq(vault.totalOwed(), 0, "nothing owed");
    }

    function _dump(string memory when) internal {
        emit log(when);
        emit log_named_uint("  totalOwed", vault.totalOwed());
        emit log_named_uint("  totalHeld", vault.totalHeld());
        emit log_named_uint("  payHead", vault.payHead());
        emit log_named_uint("  nextWithdrawalId", vault.nextWithdrawalId());
        emit log_named_uint("  measuring", vault.measuring());
        emit log_named_uint("  usdc on EVM", usdc.balanceOf(address(vault)));
        PrecompileLib.SpotBalance memory s = PrecompileLib.spotBalance(address(vault), 0);
        emit log_named_uint("  spot USDC total (8 dec)", s.total);
        emit log_named_uint("  withdrawable", PrecompileLib.withdrawable(address(vault)));
        emit log_named_uint("  lastFundsRequestBlock", vault.lastFundsRequestBlock());
        emit log_named_uint("  lastCloseBlock", vault.lastCloseBlock());
        emit log_named_uint("  lastOrderBlock", vault.lastOrderBlock());
        emit log_named_uint("  block", block.number);
        emit log_named_uint("  pendingToCore", vault.pendingToCore());
        uint256 shown;
        for (uint256 id = vault.payHead(); id < vault.nextWithdrawalId() && shown < 6; id++) {
            Withdrawal memory w = vault.withdrawal(id);
            if (w.paid) continue;
            shown++;
            emit log_named_uint("  unpaid id", id);
            emit log_named_uint("    assets", w.assets);
            emit log_named_uint("    round", w.round);
            (, bool out) = vault.closedInRound(id, 0);
            emit log_named_uint("    round out", out ? 1 : 0);
            CloseCost memory c = vault.closeCost(id);
            emit log_named_uint("    held", c.held);
            emit log_named_uint("    sentBlock", c.sentBlock);
        }
    }
}
