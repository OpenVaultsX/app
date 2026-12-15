// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";

/// @notice Stand-in for native USDC on HyperEVM (6 decimals, EIP-2612 permit), etched at the real USDC address in
///         tests. Like Circle's token it exposes `version()` for the permit domain.
contract MockUSDC is ERC20("USDC", "USDC"), ERC20Permit("USDC") {
    // Etched without running the constructor: name and symbol must not come from storage.
    function name() public pure override returns (string memory) {
        return "USDC";
    }

    function symbol() public pure override returns (string memory) {
        return "USDC";
    }

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function version() external pure returns (string memory) {
        return "1";
    }
}
