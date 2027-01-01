// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreExecution, HyperCore} from "@hyper-evm-lib/test/simulation/HyperCore.sol";
import {Heap} from "@openzeppelin/contracts/utils/structs/Heap.sol";

/// @dev Seconds a vault transfer runs after its block; the simulator advances one second per block.
uint256 constant VAULT_TRANSFER_DELAY = 4;
/// @dev Blocks until a vault transfer sent this block has run.
uint256 constant VAULT_TRANSFER_BLOCKS = VAULT_TRANSFER_DELAY + 1;

/// @notice hyper-evm-lib's CoreWriterSim (same storage layout, etched over it at 0x3333…3333 by VaultTestBase), with
///         HyperCore's timing and refusals made settable. Its own state is appended after the simulator's storage, so
///         it starts at zero, which is the default timing:
///         - A vault transfer (action 2) always runs VAULT_TRANSFER_DELAY seconds after its block, behind every other
///           action of that block. On mainnet HyperCore ran an action-2 vault withdrawal 3.7 s after the action-7
///           class transfer sent with it in the same transaction (issue #5; tx 0xbeb4ff74…4afa, 1 Dec 2026). The stock
///           simulator runs actions in order, so a contract that relies on that order would pass its tests.
///         - `setActionDelay(kind, seconds)`: an action kind runs that many seconds after its block, e.g. limit orders
///           later than the platform's `coreCreditBlocks` (knowledge W5: "delayed onchain for up to a few seconds").
///         - `setDefaultDelay(seconds)`: every other kind without its own delay, for one late batch.
///         - `setRefuseKind(kind)`: HyperCore refuses that kind: the action is emitted (`RawAction`, as on chain) but
///           never runs (knowledge W6: "a failed action is silent to the EVM"). 0 refuses nothing.
///         The simulator advances one second per block.
contract LateCoreWriter {
    using Heap for Heap.Uint256Heap;

    uint128 private _sequence;
    Heap.Uint256Heap private _actionQueue;

    struct Action {
        uint256 timestamp;
        bytes data;
        uint256 value;
    }

    mapping(uint256 id => Action) _actions;

    event RawAction(address indexed user, bytes data);

    HyperCore constant _hyperCore = HyperCore(payable(0x9999999999999999999999999999999999999999));

    bool public revertOnFailure;

    /// @dev Appended after the simulator's own storage (see the notice).
    mapping(uint24 kind => uint256 seconds_) public actionDelay;
    uint256 public defaultDelay;
    uint24 public refuseKind;

    function setRevertOnFailure(bool _revertOnFailure) public {
        revertOnFailure = _revertOnFailure;
    }

    function setActionDelay(uint24 kind, uint256 seconds_) external {
        actionDelay[kind] = seconds_;
    }

    function setDefaultDelay(uint256 seconds_) external {
        defaultDelay = seconds_;
    }

    function setRefuseKind(uint24 kind) external {
        refuseKind = kind;
    }

    /// @dev Seconds after its block an action of `kind` runs.
    function delayOf(uint24 kind) public view returns (uint256) {
        if (kind == HLConstants.VAULT_TRANSFER_ACTION) return VAULT_TRANSFER_DELAY;
        uint256 own = actionDelay[kind];
        return own != 0 ? own : defaultDelay;
    }

    function enqueueAction(bytes memory data, uint256 value) public {
        enqueueAction(block.timestamp, data, value);
    }

    function enqueueAction(uint256 timestamp, bytes memory data, uint256 value) public {
        uint256 uniqueId = (uint256(timestamp) << 128) | uint256(_sequence++);
        _actions[uniqueId] = Action(timestamp, data, value);
        _actionQueue.insert(uniqueId);
    }

    function executeQueuedActions(bool expectRevert) external {
        bool atLeastOneFail;
        while (_actionQueue.length() > 0) {
            Action memory action = _actions[_actionQueue.peek()];
            if (action.timestamp > block.timestamp) break;
            (bool success,) = address(_hyperCore).call{value: action.value}(action.data);
            if (!success) atLeastOneFail = true;
            if (revertOnFailure && !success && !expectRevert) {
                revert("CoreWriter action failed: Reverting due to revertOnFailure flag");
            }
            _actionQueue.pop();
        }
        if (expectRevert && !atLeastOneFail) revert("Expected revert, but action succeeded");
        _hyperCore.processStakingWithdrawals();
    }

    function tokenTransferCallback(uint64 token, address from, uint256 value) public {
        tokenTransferCallback(msg.sender, token, from, value);
    }

    function tokenTransferCallback(address sender, uint64 token, address from, uint256 value) public {
        enqueueAction(abi.encodeCall(CoreExecution.executeTokenTransfer, (sender, token, from, value)), 0);
    }

    function nativeTransferCallback(address sender, address from, uint256 value) public payable {
        enqueueAction(abi.encodeCall(CoreExecution.executeNativeTransfer, (sender, from, value)), value);
    }

    function sendRawAction(bytes calldata data) external {
        require(uint8(data[0]) == 1);
        uint24 kind = (uint24(uint8(data[1])) << 16) | (uint24(uint8(data[2])) << 8) | (uint24(uint8(data[3])));
        emit RawAction(msg.sender, data);
        if (kind != 0 && kind == refuseKind) return;
        bytes memory call = abi.encodeCall(HyperCore.executeRawAction, (msg.sender, kind, data[4:]));
        enqueueAction(block.timestamp + delayOf(kind), call, 0);
    }
}
