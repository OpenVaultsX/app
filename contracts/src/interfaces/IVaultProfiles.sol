// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice A vault's public showcase, written by its leader: who they are and how they trade. Nothing here is a
///         figure of the vault; the site reads those from the vault and HyperCore.
struct Profile {
    /// @dev The leader's display name, 1 to 48 bytes, no control characters.
    string name;
    /// @dev One line under the name, up to 120 bytes, no control characters.
    string headline;
    /// @dev The pitch, up to 2,000 bytes; line breaks allowed, no other control characters.
    string pitch;
    /// @dev Avatar image: empty, or an https:// or ipfs:// URL of up to 160 bytes.
    string avatar;
    /// @dev Links: each empty or an https:// URL of up to 160 bytes.
    string x;
    string telegram;
    string discord;
    string website;
    /// @dev Index in the site's fixed palette, below ACCENT_COUNT (0: the site theme's own accent).
    uint8 accent;
    /// @dev Bit i set: live figure i is featured (bits below METRIC_COUNT; the site keeps the list).
    uint16 metrics;
    /// @dev Block timestamp of the last change.
    uint64 updatedAt;
}

/// @notice Which field of a profile an error is about.
enum ProfileField {
    Name,
    Headline,
    Pitch,
    Avatar,
    X,
    Telegram,
    Discord,
    Website
}

/// @notice What VaultProfiles reads: the factory's list of vaults and a vault's leader.
interface IVaultRegistry {
    function isVault(address vault) external view returns (bool);
}

interface IVaultLeader {
    function leader() external view returns (address);
}

/// @notice Events and errors of VaultProfiles, and the read VaultProfileRegistry.importLegacy copies from.
interface IVaultProfiles {
    /// @notice The profile of `vault`; every field empty (name "") when it has none.
    function profile(address vault) external view returns (Profile memory);

    /// @notice `leader` set the profile of `vault`; `profile` is the whole new profile.
    event ProfileSet(address indexed vault, address indexed leader, Profile profile);
    /// @notice `leader` removed the profile of `vault`.
    event ProfileCleared(address indexed vault, address indexed leader);

    /// @notice `vault` was not created by the platform's VaultFactory.
    error NotVault(address vault);
    /// @notice Only `leader`, the vault's leader, may change its profile.
    error NotLeader(address vault, address leader);
    /// @notice `field` is `length` bytes; at most `max` are allowed.
    error TooLong(ProfileField field, uint256 length, uint256 max);
    /// @notice The display name is empty.
    error EmptyName();
    /// @notice `field` has a control character (or, in a URL, a space) at byte `index`.
    error BadCharacter(ProfileField field, uint256 index);
    /// @notice `field` is not empty and not a URL with an allowed scheme (https://, and ipfs:// for the avatar).
    error BadLink(ProfileField field);
    /// @notice `accent` is not in the palette (at most ACCENT_COUNT - 1).
    error UnknownAccent(uint8 accent);
    /// @notice `metrics` has bits at or above METRIC_COUNT.
    error UnknownMetrics(uint16 metrics);
    /// @notice `vault` has no profile to clear.
    error NoProfile(address vault);
}
