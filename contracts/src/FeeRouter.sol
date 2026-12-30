// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {IOpenVaultCore} from "./interfaces/IOpenVault.sol";

/// @title FeeRouter
/// @notice Platform treasury on HyperEVM. Holds vault creation fees (HYPE), platform entry fees (USDC), the
///         platform's share of performance fees and the trading fees of strict vaults' market orders (both vault
///         shares, see `redeemVaultShares`). Only the owner (a multisig) can move anything out.
contract FeeRouter is Ownable2Step {
    using SafeERC20 for IERC20;

    event Received(address indexed from, uint256 amount);
    event WithdrawnHype(address indexed to, uint256 amount);
    event Withdrawn(address indexed token, address indexed to, uint256 amount);

    error TransferFailed();

    constructor(address owner_) Ownable(owner_) {}

    receive() external payable {
        emit Received(msg.sender, msg.value);
    }

    /// @notice Sends HYPE held here (creation fees) to `to`.
    function withdrawHype(address payable to, uint256 amount) external onlyOwner {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit WithdrawnHype(to, amount);
    }

    /// @notice Sends an ERC-20 held here (USDC) to `to`. Vault shares cannot be transferred: redeem them with
    ///         `redeemVaultShares`.
    function withdraw(IERC20 token, address to, uint256 amount) external onlyOwner {
        token.safeTransfer(to, amount);
        emit Withdrawn(address(token), to, amount);
    }

    /// @notice Redeems vault shares the platform earned as its share of performance fees and, on a strict vault, as
    ///         the trading fee its leader paid in shares (`IOpenVault.PlatformTradeFeePaid`). The USDC lands here at
    ///         once when the vault holds it on HyperEVM, otherwise when it is paid (anyone can call the vault's
    ///         `processWithdrawal`).
    /// @param maxSlippageBps The band of the closes the withdrawal sends for its share, and the slippage part of its
    ///        fixed closing charge (see OpenVault.withdraw).
    function redeemVaultShares(
        IOpenVaultCore vault,
        uint256 shares,
        uint256 minAssets,
        uint16 maxSlippageBps,
        uint32[] calldata markets
    ) external onlyOwner returns (uint256 id) {
        return vault.withdraw(shares, minAssets, maxSlippageBps, markets);
    }
}
