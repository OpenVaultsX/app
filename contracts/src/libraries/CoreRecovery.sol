// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {CoreWriterLib} from "@hyper-evm-lib/src/CoreWriterLib.sol";
import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {ABSTRACTION_STANDARD, USDC_TOKEN} from "../types/Constants.sol";

/// @title CoreRecovery
/// @notice Brings the vault's money back to its main perp balance from places on its own HyperCore account that the
///         NAV does not count and withdrawals cannot reach. An API key (Agent mode) can move money there without the
///         contract seeing it; anyone can call these to undo that. Each one only moves money within the vault's own
///         account (or from its own sub-account), so a wrong argument at worst sends an action HyperCore refuses.
/// @dev External library: runs via DELEGATECALL, so `address(this)` is the vault.
library CoreRecovery {
    /// @dev Equity in a Hyperliquid vault the leader does not track (args: vault address), withdrawn once its lock
    ///      ends.
    uint8 internal constant CORE_VAULT = 0;
    /// @dev Free USDC on a HIP-3 perp dex the vault does not track (args: dex index), sent to the default dex.
    uint8 internal constant PERP_DEX = 1;
    /// @dev HYPE moved into the staking balance (not delegated); HyperCore pays it to spot after its unstaking queue.
    uint8 internal constant STAKE = 2;
    /// @dev Free USDC of a sub-account of the vault, perp and spot (args: sub-account address).
    uint8 internal constant SUB_ACCOUNT = 3;
    /// @dev USDC supplied to HyperCore lending (Earn), withdrawn in full. The NAV does not count a supply (the
    ///      precompile fails for accounts that never lent), so it is brought back to spot USDC, which it does count.
    uint8 internal constant LEND = 4;
    /// @dev Account mode back to standard (separate spot, perp and dex balances), which the NAV formula assumes.
    uint8 internal constant ACCOUNT_MODE = 5;
    /// @dev Free USDC of a sub-account on a perp dex other than the main one (args: sub-account address, dex index).
    uint8 internal constant SUB_ACCOUNT_DEX = 6;

    event Recovered(uint8 indexed kind, address indexed caller, bytes args, uint64 amount);

    error NothingToRecover(uint8 kind);
    error TrackedCoreVault(address vault);
    error UnknownKind(uint8 kind);

    /// @notice Moves the money of recovery `kind` (the constants above) back to the vault's main perp or spot balance.
    ///         Reverts `UnknownKind`, `NothingToRecover` when there is none (or `kind` names a tracked dex), and
    ///         `TrackedCoreVault` for a tracked Hyperliquid vault.
    /// @param kind One of CORE_VAULT … SUB_ACCOUNT_DEX.
    /// @param args ABI-encoded arguments of the kind (see each constant).
    /// @param trackedVaults The vault's tracked HyperCore vaults: their equity is in the NAV and the leader manages it,
    ///        so it is not pulled out here.
    /// @param trackedDexes The vault's perp dexes: the leader trades on them, so their margin is not swept here.
    /// @return keyOnly True when money was found where only the vault's own API key can put it (a Hyperliquid vault,
    ///         staking, lending): nobody else can deposit there on the vault's behalf.
    function recover(uint8 kind, bytes calldata args, address[] storage trackedVaults, uint32[] storage trackedDexes)
        external
        returns (bool keyOnly)
    {
        address self = address(this);
        uint64 amount;
        if (kind == CORE_VAULT) {
            address vault = abi.decode(args, (address));
            for (uint256 i = 0; i < trackedVaults.length; i++) {
                if (trackedVaults[i] == vault) revert TrackedCoreVault(vault);
            }
            PrecompileLib.UserVaultEquity memory equity = PrecompileLib.userVaultEquity(self, vault);
            amount = equity.equity;
            keyOnly = amount > 0;
            // Still locked: reported now (so the key can be stopped), withdrawn by a later call.
            if (keyOnly && uint64(block.timestamp) * 1000 > equity.lockedUntilTimestamp) {
                CoreWriterLib.vaultTransfer(vault, false, amount);
            }
        } else if (kind == PERP_DEX) {
            uint32 dex = abi.decode(args, (uint32));
            for (uint256 i = 0; i < trackedDexes.length; i++) {
                if (trackedDexes[i] == dex) revert NothingToRecover(kind);
            }
            amount = _free(PrecompileLib.accountMarginSummary(dex, self));
            // Perp USD has 6 decimals, USDC token wei 8.
            if (amount > 0) CoreWriterLib.sendAsset(self, address(0), dex, 0, USDC_TOKEN, amount * 100);
        } else if (kind == STAKE) {
            amount = PrecompileLib.delegatorSummary(self).undelegated;
            keyOnly = amount > 0;
            if (keyOnly) CoreWriterLib.withdrawStake(amount);
        } else if (kind == SUB_ACCOUNT) {
            address sub = abi.decode(args, (address));
            // Standard mode first, as for the vault's own account: the balances below assume it. The mode change
            // lands a block later; a later call moves what it then shows.
            CoreWriterLib.setAbstraction(sub, ABSTRACTION_STANDARD);
            uint64 perp = PrecompileLib.withdrawable(sub);
            if (perp > 0) CoreWriterLib.sendAsset(self, sub, 0, 0, USDC_TOKEN, perp * 100);
            PrecompileLib.SpotBalance memory spot = PrecompileLib.spotBalance(sub, USDC_TOKEN);
            uint64 spotFree = spot.total > spot.hold ? spot.total - spot.hold : 0;
            if (spotFree > 0) CoreWriterLib.sendAsset(self, sub, HLConstants.SPOT_DEX, 0, USDC_TOKEN, spotFree);
            amount = perp + spotFree / 100;
        } else if (kind == SUB_ACCOUNT_DEX) {
            (address sub, uint32 dex) = abi.decode(args, (address, uint32));
            amount = _free(PrecompileLib.accountMarginSummary(dex, sub));
            if (amount > 0) CoreWriterLib.sendAsset(self, sub, dex, 0, USDC_TOKEN, amount * 100);
        } else if (kind == LEND) {
            // The precompile fails for an account that never used lending (seen on mainnet): nothing to recover.
            (bool ok, bytes memory result) = HLConstants.BORROW_LEND_USER_STATE_PRECOMPILE_ADDRESS
            .staticcall{gas: 30_000}(
                abi.encode(self, USDC_TOKEN)
            );
            if (ok && result.length >= 128) {
                amount = abi.decode(result, (PrecompileLib.BorrowLendUserTokenState)).supply.value;
            }
            keyOnly = amount > 0;
            // 0 withdraws the whole supply.
            if (keyOnly) CoreWriterLib.borrowLend(1, USDC_TOKEN, 0);
        } else if (kind == ACCOUNT_MODE) {
            CoreWriterLib.setAbstraction(self, ABSTRACTION_STANDARD);
            amount = 1;
        } else {
            revert UnknownKind(kind);
        }
        if (amount == 0) revert NothingToRecover(kind);
        emit Recovered(kind, msg.sender, args, amount);
    }

    /// @dev Account value above the margin its positions use (6 decimals).
    function _free(PrecompileLib.AccountMarginSummary memory summary) private pure returns (uint64) {
        return summary.accountValue > int64(summary.marginUsed) ? uint64(summary.accountValue) - summary.marginUsed : 0;
    }
}
