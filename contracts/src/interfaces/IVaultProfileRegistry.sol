// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice One field of a vault's profile: a short key (`name`, `headline`, `pitch`, `avatar`, `link.x`,
///         `card.accent`, …; the site keeps the list in web/lib/types/profile.ts) and its value as UTF-8 text.
struct ProfileEntry {
    bytes32 key;
    bytes value;
}

/// @notice What VaultProfileRegistry reads from a factory, a vault and a legacy VaultProfiles store.
interface IProfileFactory {
    function isVault(address vault) external view returns (bool);
}

/// @notice Events and errors of VaultProfileRegistry.
interface IVaultProfileRegistry {
    /// @notice `leader` set `key` of `vault`'s profile to `value`; an empty `value` means the key was removed.
    event ProfileSet(address indexed vault, bytes32 indexed key, address leader, bytes value);
    /// @notice `leader` removed every key of `vault`'s profile.
    event ProfileCleared(address indexed vault, address leader);
    /// @notice `by` copied `vault`'s profile from the legacy store `legacy` (one `ProfileSet` per field before this).
    event ProfileImported(address indexed vault, address indexed legacy, address by);
    /// @notice The owner let (or stopped letting) the leaders of `factory`'s vaults write profiles.
    event FactorySet(address factory, bool allowed);
    /// @notice The owner named (or unnamed) `legacy` as a VaultProfiles store `importLegacy` may read.
    event LegacySet(address legacy, bool allowed);

    /// @notice `vault` was not created by any factory the registry allows.
    error NotVault(address vault);
    /// @notice Only `leader`, the vault's leader, may change its profile.
    error NotLeader(address vault, address leader);
    /// @notice A key of zero.
    error EmptyKey();
    /// @notice The value for `key` is `length` bytes; at most `max` are allowed.
    error ValueTooLong(bytes32 key, uint256 length, uint256 max);
    /// @notice `vault` already has `max` keys; remove one (set it to "") before adding another.
    error TooManyKeys(address vault, uint256 max);
    /// @notice `vault` has no key to clear.
    error NoProfile(address vault);
    /// @notice `legacy` is not a VaultProfiles store the owner named.
    error NotLegacy(address legacy);
    /// @notice The legacy store holds no profile for `vault`.
    error NoLegacyProfile(address vault);
    /// @notice `vault` already has keys here; the import never overwrites them.
    error AlreadyHasProfile(address vault);
    /// @notice The address is zero.
    error ZeroAddress();
}
