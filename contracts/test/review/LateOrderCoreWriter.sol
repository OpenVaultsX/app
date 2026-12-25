// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreExecution, HyperCore} from "@hyper-evm-lib/test/simulation/HyperCore.sol";
import {Heap} from "@openzeppelin/contracts/utils/structs/Heap.sol";

import {VAULT_TRANSFER_DELAY} from "../mocks/LateVaultCoreWriter.sol";

/// @notice Review mock: the repo's LateVaultCoreWriter (same storage layout, etched over the CoreWriter) plus a
///         settable delay for limit orders (action 1). Models HyperCore running an order later than the platform's
///         `coreCreditBlocks` (knowledge W5: "delayed onchain for up to a few seconds"; V7: ~4 s observed for vault
///         transfers). The simulator advances one second per block.
contract LateOrderCoreWriter {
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
    /// @dev Appended after the simulator's own storage: seconds a limit order runs after its block.
    uint256 public orderDelay;

    function setRevertOnFailure(bool _revertOnFailure) public {
        revertOnFailure = _revertOnFailure;
    }

    function setOrderDelay(uint256 delay) external {
        orderDelay = delay;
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
        bytes memory call = abi.encodeCall(HyperCore.executeRawAction, (msg.sender, kind, data[4:]));
        uint256 delay = kind == HLConstants.VAULT_TRANSFER_ACTION
            ? VAULT_TRANSFER_DELAY
            : (kind == HLConstants.LIMIT_ORDER_ACTION ? orderDelay : 0);
        enqueueAction(block.timestamp + delay, call, 0);
        emit RawAction(msg.sender, data);
    }
}
