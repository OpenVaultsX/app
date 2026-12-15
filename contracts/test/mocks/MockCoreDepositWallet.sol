// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {HyperCore} from "@hyper-evm-lib/test/simulation/HyperCore.sol";

/// @notice Stand-in for Circle's CoreDepositWallet. Takes USDC on HyperEVM and credits the recipient's HyperCore
///         balance in the simulator. The first credit creates the account and costs 1 USDC, as on HyperCore.
/// @dev As on HyperCore, a credit lands right after the EVM block it was sent in (before that block's CoreWriter
///      actions): within the block the USDC is on neither side. Tests call `flush` as they end a block.
contract MockCoreDepositWallet {
    HyperCore internal constant CORE = HyperCore(payable(0x9999999999999999999999999999999999999999));
    uint64 internal constant ACCOUNT_FEE = 1e6;

    struct Credit {
        address recipient;
        uint256 amount;
        uint32 destinationDex;
    }

    Credit[] internal _queue;

    function deposit(uint256 amount, uint32 destinationDex) external {
        _deposit(msg.sender, amount, destinationDex);
    }

    function depositFor(address recipient, uint256 amount, uint32 destinationDex) external {
        _deposit(recipient, amount, destinationDex);
    }

    function _deposit(address recipient, uint256 amount, uint32 destinationDex) internal {
        IERC20(HLConstants.usdc()).transferFrom(msg.sender, address(this), amount);
        _queue.push(Credit(recipient, amount, destinationDex));
    }

    /// @notice Ends the block: applies every queued credit.
    function flush() external {
        for (uint256 i = 0; i < _queue.length; i++) {
            _credit(_queue[i].recipient, _queue[i].amount, _queue[i].destinationDex);
        }
        delete _queue;
    }

    function _credit(address recipient, uint256 amount, uint32 destinationDex) internal {
        uint64 usd = uint64(amount);
        if (!CORE.coreUserExists(recipient)) {
            CORE.forceAccountActivation(recipient);
            usd -= ACCOUNT_FEE;
        }

        if (destinationDex == HLConstants.SPOT_DEX) {
            uint64 current = CORE.readSpotBalance(recipient, 0).total;
            CORE.forceSpotBalance(recipient, 0, current + usd * 100);
        } else {
            uint64 current = CORE.readPerpBalance(recipient, destinationDex);
            CORE.forcePerpBalance(recipient, destinationDex, current + usd);
        }
    }
}
