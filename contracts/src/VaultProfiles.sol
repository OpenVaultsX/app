// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {IVaultLeader, IVaultProfiles, IVaultRegistry, Profile, ProfileField} from "./interfaces/IVaultProfiles.sol";

/// @title VaultProfiles (legacy)
/// @notice The profile store of the first two platforms, one per factory: the leader of a vault the factory created
///         wrote one fixed struct (name, headline, pitch, links, avatar, accent, the live figures to feature) and
///         anyone read it. Not deployed any more: VaultProfileRegistry holds the profiles of every factory's vaults,
///         and `VaultProfileRegistry.importLegacy` copies a profile out of a store like this one. Kept for that read,
///         its ABI (the site reads the two mainnet stores until their profiles are imported) and the import tests.
/// @dev Text is checked for length and control characters, URLs for their scheme; the site still renders all of it
///      as plain text. A first write with every field at its limit costs ~2.55M gas in all, inside a 3M small block
///      (knowledge W9).
contract VaultProfiles is IVaultProfiles {
    /// @notice Longest display name, in bytes (the factory's limit on a vault name).
    uint256 public constant MAX_NAME = 48;
    /// @notice Longest headline, in bytes.
    uint256 public constant MAX_HEADLINE = 120;
    /// @notice Longest pitch, in bytes.
    uint256 public constant MAX_PITCH = 2000;
    /// @notice Longest link or avatar URL, in bytes.
    uint256 public constant MAX_URL = 160;
    /// @notice Colours in the site's accent palette; `accent` is an index below it.
    uint8 public constant ACCENT_COUNT = 6;
    /// @notice Live figures the site can feature; `metrics` bits at or above it are refused.
    uint16 public constant METRIC_COUNT = 8;

    /// @dev Byte masks for `_scan`: 0x01 in every byte, 0x80 in every byte, 0x7f (DEL) in every byte, "A" in every byte.
    uint256 private constant ONES = type(uint256).max / 0xff;
    uint256 private constant HIGHS = ONES * 0x80;
    uint256 private constant DELS = ONES * 0x7f;
    uint256 private constant FILL = ONES * 0x41;

    /// @notice The platform's VaultFactory: only its vaults have a profile.
    IVaultRegistry public immutable factory;

    mapping(address vault => Profile) internal _profiles;

    /// @dev Only the leader of a vault of the factory, as the vault reports it at the time of the call.
    modifier onlyLeader(address vault) {
        _onlyLeader(vault);
        _;
    }

    constructor(address factory_) {
        factory = IVaultRegistry(factory_);
    }

    /*////// Leader //////*/

    /// @notice Sets the whole profile of `vault`, replacing the previous one. Only the vault's current leader.
    /// @dev `next.updatedAt` is ignored and set to the block timestamp.
    function setProfile(address vault, Profile calldata next) external onlyLeader(vault) {
        _check(next);
        Profile storage stored = _profiles[vault];
        stored.name = next.name;
        stored.headline = next.headline;
        stored.pitch = next.pitch;
        stored.avatar = next.avatar;
        stored.x = next.x;
        stored.telegram = next.telegram;
        stored.discord = next.discord;
        stored.website = next.website;
        stored.accent = next.accent;
        stored.metrics = next.metrics;
        stored.updatedAt = uint64(block.timestamp);
        emit ProfileSet(vault, msg.sender, stored);
    }

    /// @notice Removes the profile of `vault`. Only the vault's current leader.
    function clearProfile(address vault) external onlyLeader(vault) {
        if (bytes(_profiles[vault].name).length == 0) revert NoProfile(vault);
        delete _profiles[vault];
        emit ProfileCleared(vault, msg.sender);
    }

    /*////// Views //////*/

    /// @notice The profile of `vault`; every field empty (name "") when it has none.
    function profile(address vault) external view returns (Profile memory) {
        return _profiles[vault];
    }

    /// @notice Whether `vault` has a profile.
    function hasProfile(address vault) external view returns (bool) {
        return bytes(_profiles[vault].name).length > 0;
    }

    /*////// Internal //////*/

    /// @dev Reverts unless `vault` is the factory's and `msg.sender` is its leader.
    function _onlyLeader(address vault) internal view {
        if (!factory.isVault(vault)) revert NotVault(vault);
        address leader = IVaultLeader(vault).leader();
        if (msg.sender != leader) revert NotLeader(vault, leader);
    }

    /// @dev Every rule a profile must meet; the site's form checks the same ones first (lib/types/profile.ts).
    function _check(Profile calldata p) internal pure {
        if (bytes(p.name).length == 0) revert EmptyName();
        _text(ProfileField.Name, p.name, MAX_NAME, false);
        _text(ProfileField.Headline, p.headline, MAX_HEADLINE, false);
        _text(ProfileField.Pitch, p.pitch, MAX_PITCH, true);
        _url(ProfileField.Avatar, p.avatar, true);
        _url(ProfileField.X, p.x, false);
        _url(ProfileField.Telegram, p.telegram, false);
        _url(ProfileField.Discord, p.discord, false);
        _url(ProfileField.Website, p.website, false);
        if (p.accent >= ACCENT_COUNT) revert UnknownAccent(p.accent);
        if (p.metrics >> METRIC_COUNT != 0) revert UnknownMetrics(p.metrics);
    }

    /// @dev At most `max` bytes, no byte below 0x20 or 0x7f (DEL); `lines` lets line feeds (0x0a) through.
    function _text(ProfileField field, string calldata text, uint256 max, bool lines) internal pure {
        if (bytes(text).length > max) revert TooLong(field, bytes(text).length, max);
        _scan(field, bytes(text), 0x20, lines);
    }

    /// @dev Empty, or "https://" (or "ipfs://" with `ipfs`) and something after it: at most MAX_URL bytes, no space or
    ///      control character.
    function _url(ProfileField field, string calldata url, bool ipfs) internal pure {
        bytes calldata b = bytes(url);
        if (b.length == 0) return;
        if (b.length > MAX_URL) revert TooLong(field, b.length, MAX_URL);
        if (!_startsWith(b, "https://") && !(ipfs && _startsWith(b, "ipfs://"))) revert BadLink(field);
        _scan(field, b, 0x21, false);
    }

    /// @dev Reverts at the first byte below `below` or equal to 0x7f (a line feed passes with `lines`). Reads 32 bytes
    ///      at a time and looks byte by byte only into a word that has a suspect byte: a 2,000-byte pitch would cost
    ///      ~0.5M gas checked one byte at a time. The test is exact for any `below` up to 0x80: `(w - 0x01..01 * n) &
    ///      ~w & 0x80..80` is non-zero iff some byte of `w` is below `n` (bytes of 0x80 and up, UTF-8, never match).
    function _scan(ProfileField field, bytes calldata b, uint256 below, bool lines) internal pure {
        uint256 len = b.length;
        unchecked {
            for (uint256 i; i < len; i += 32) {
                uint256 w;
                assembly ("memory-safe") {
                    w := calldataload(add(b.offset, i))
                }
                uint256 left = len - i;
                // Past the end: fill with "A" so bytes that are not the field's never match.
                if (left < 32) {
                    uint256 tail = (1 << (8 * (32 - left))) - 1;
                    w = (w & ~tail) | (FILL & tail);
                }
                uint256 del = w ^ DELS;
                if ((((w - ONES * below) & ~w) | ((del - ONES) & ~del)) & HIGHS == 0) continue;
                uint256 n = left < 32 ? left : 32;
                for (uint256 k; k < n; ++k) {
                    uint256 c = (w >> (8 * (31 - k))) & 0xff;
                    if ((c < below && !(lines && c == 0x0a)) || c == 0x7f) revert BadCharacter(field, i + k);
                }
            }
        }
    }

    /// @dev Whether `b` starts with `prefix` and has at least one byte after it.
    function _startsWith(bytes calldata b, bytes memory prefix) internal pure returns (bool) {
        if (b.length <= prefix.length) return false;
        for (uint256 i; i < prefix.length; ++i) {
            if (b[i] != prefix[i]) return false;
        }
        return true;
    }
}
