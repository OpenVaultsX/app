// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";

import {IProfileFactory, IVaultProfileRegistry, ProfileEntry} from "./interfaces/IVaultProfileRegistry.sol";
import {IVaultLeader, IVaultProfiles, Profile} from "./interfaces/IVaultProfiles.sol";

/// @title VaultProfileRegistry
/// @notice The public profile of every vault, from every factory the platform has had: a key–value store the
///         vault's leader writes (`name`, `headline`, `pitch`, `avatar`, `link.*`, `card.*`, …) and anyone reads.
///         New fields are new keys: nothing here changes when the site learns one. It holds text only; every figure
///         the site shows next to it comes from the vault and HyperCore. Vaults never read it.
/// @dev The owner (the platform Safe) only names the factories whose vaults may have a profile and the earlier
///      VaultProfiles stores `importLegacy` copies from; it can never read, write or remove a value. The contract
///      checks sizes only (MAX_VALUE, MAX_KEYS): what a key means and what its value may look like is the site's
///      rule (web/lib/types/profile.ts), and the site renders every value as plain text. No upgrade path, no fee.
contract VaultProfileRegistry is IVaultProfileRegistry, Ownable2Step {
    using EnumerableSet for EnumerableSet.Bytes32Set;

    /// @notice Longest value, in bytes (the pitch of the earlier VaultProfiles held 2,000).
    uint256 public constant MAX_VALUE = 2048;
    /// @notice Most keys a vault's profile may hold (bounds `clear` and `profile` to one small block).
    uint256 public constant MAX_KEYS = 32;

    /// @notice Whether the leaders of `factory`'s vaults may write profiles.
    mapping(address factory => bool) public isFactory;
    /// @dev Every factory ever allowed, so a write can find the vault's factory without the caller naming it.
    address[] internal _factories;
    /// @notice Whether `importLegacy` may read the VaultProfiles store `legacy`.
    mapping(address legacy => bool) public isLegacy;

    mapping(address vault => mapping(bytes32 key => bytes value)) internal _values;
    mapping(address vault => EnumerableSet.Bytes32Set) internal _keys;
    /// @notice Block timestamp of the last change to `vault`'s profile (the legacy store's time for an import).
    mapping(address vault => uint64) public updatedAt;

    /// @dev Only the leader of a vault of an allowed factory, as the vault reports it at the time of the call.
    modifier onlyLeader(address vault) {
        _onlyLeader(vault);
        _;
    }

    constructor(address owner_) Ownable(owner_) {}

    /*////// Leader //////*/

    /// @notice Sets the given keys of `vault`'s profile and leaves the others as they are; an empty value removes
    ///         the key. Only the vault's current leader. Each value at most MAX_VALUE bytes, at most MAX_KEYS keys.
    function set(address vault, ProfileEntry[] calldata entries) external onlyLeader(vault) {
        for (uint256 i; i < entries.length; ++i) {
            _set(vault, entries[i].key, entries[i].value, msg.sender);
        }
        updatedAt[vault] = uint64(block.timestamp);
    }

    /// @notice Removes every key of `vault`'s profile. Only the vault's current leader.
    function clear(address vault) external onlyLeader(vault) {
        bytes32[] memory keys_ = _keys[vault].values();
        if (keys_.length == 0) revert NoProfile(vault);
        for (uint256 i; i < keys_.length; ++i) {
            delete _values[vault][keys_[i]];
            _keys[vault].remove(keys_[i]);
        }
        updatedAt[vault] = uint64(block.timestamp);
        emit ProfileCleared(vault, msg.sender);
    }

    /*////// Anyone //////*/

    /// @notice Copies `vault`'s profile from the legacy VaultProfiles store `legacy` (one the owner named) into the
    ///         same keys the site writes: `name`, `headline`, `pitch`, `avatar`, `link.x`, `link.telegram`,
    ///         `link.discord`, `link.website` (empty fields are skipped), `card.accent` and `card.metrics` as decimal
    ///         text. Anyone may call it, once per vault: it refuses a vault whose profile was ever written here (a key
    ///         set, an import, or a `clear`: `updatedAt` is set by each), so it never overwrites what a leader wrote
    ///         and nobody can bring a cleared profile back. The legacy store already checked that the vault is its
    ///         factory's.
    function importLegacy(address legacy, address vault) external {
        if (!isLegacy[legacy]) revert NotLegacy(legacy);
        if (_keys[vault].length() != 0 || updatedAt[vault] != 0) revert AlreadyHasProfile(vault);
        Profile memory p = IVaultProfiles(legacy).profile(vault);
        if (bytes(p.name).length == 0) revert NoLegacyProfile(vault);
        address leader = IVaultLeader(vault).leader();
        _set(vault, "name", bytes(p.name), leader);
        _set(vault, "headline", bytes(p.headline), leader);
        _set(vault, "pitch", bytes(p.pitch), leader);
        _set(vault, "avatar", bytes(p.avatar), leader);
        _set(vault, "link.x", bytes(p.x), leader);
        _set(vault, "link.telegram", bytes(p.telegram), leader);
        _set(vault, "link.discord", bytes(p.discord), leader);
        _set(vault, "link.website", bytes(p.website), leader);
        _set(vault, "card.accent", bytes(Strings.toString(p.accent)), leader);
        _set(vault, "card.metrics", bytes(Strings.toString(p.metrics)), leader);
        updatedAt[vault] = p.updatedAt;
        emit ProfileImported(vault, legacy, msg.sender);
    }

    /*////// Owner //////*/

    /// @notice Lets the leaders of `factory`'s vaults write profiles, or stops them (what they wrote stays readable).
    function setFactory(address factory, bool allowed) external onlyOwner {
        if (factory == address(0)) revert ZeroAddress();
        if (!_known(factory)) _factories.push(factory);
        isFactory[factory] = allowed;
        emit FactorySet(factory, allowed);
    }

    /// @notice Names `legacy` as a VaultProfiles store `importLegacy` may read, or withdraws it.
    function setLegacy(address legacy, bool allowed) external onlyOwner {
        if (legacy == address(0)) revert ZeroAddress();
        isLegacy[legacy] = allowed;
        emit LegacySet(legacy, allowed);
    }

    /*////// Views //////*/

    /// @notice Every key of `vault`'s profile with its value, and the time of the last change. The order is the one
    ///         keys were first set in; removing a key moves the last one into its place. Empty when it has none.
    function profile(address vault) external view returns (ProfileEntry[] memory entries, uint64 changedAt) {
        bytes32[] memory keys_ = _keys[vault].values();
        entries = new ProfileEntry[](keys_.length);
        for (uint256 i; i < keys_.length; ++i) {
            entries[i] = ProfileEntry({key: keys_[i], value: _values[vault][keys_[i]]});
        }
        changedAt = updatedAt[vault];
    }

    /// @notice The value of `key` in `vault`'s profile; empty when the key is not set.
    function get(address vault, bytes32 key) external view returns (bytes memory) {
        return _values[vault][key];
    }

    /// @notice The keys of `vault`'s profile, in the order `profile` returns them.
    function keys(address vault) external view returns (bytes32[] memory) {
        return _keys[vault].values();
    }

    /// @notice Whether `vault` has any key set.
    function hasProfile(address vault) external view returns (bool) {
        return _keys[vault].length() != 0;
    }

    /// @notice Every factory the owner ever allowed (`isFactory` says which still are).
    function factories() external view returns (address[] memory) {
        return _factories;
    }

    /// @notice The allowed factory that created `vault`, or zero when none did.
    function factoryOf(address vault) public view returns (address) {
        for (uint256 i; i < _factories.length; ++i) {
            address factory = _factories[i];
            if (isFactory[factory] && IProfileFactory(factory).isVault(vault)) return factory;
        }
        return address(0);
    }

    /*////// Internal //////*/

    /// @dev Reverts unless `vault` is an allowed factory's and `msg.sender` is its leader.
    function _onlyLeader(address vault) internal view {
        if (factoryOf(vault) == address(0)) revert NotVault(vault);
        address leader = IVaultLeader(vault).leader();
        if (msg.sender != leader) revert NotLeader(vault, leader);
    }

    /// @dev Stores `value` under `key` (removes the key when `value` is empty) and emits the change as `leader`'s.
    function _set(address vault, bytes32 key, bytes memory value, address leader) internal {
        if (key == bytes32(0)) revert EmptyKey();
        if (value.length > MAX_VALUE) revert ValueTooLong(key, value.length, MAX_VALUE);
        if (value.length == 0) {
            if (!_keys[vault].remove(key)) return; // nothing to remove: no event for a key that was never set
            delete _values[vault][key];
        } else {
            if (_keys[vault].add(key) && _keys[vault].length() > MAX_KEYS) revert TooManyKeys(vault, MAX_KEYS);
            _values[vault][key] = value;
        }
        emit ProfileSet(vault, key, leader, value);
    }

    function _known(address factory) internal view returns (bool) {
        for (uint256 i; i < _factories.length; ++i) {
            if (_factories[i] == factory) return true;
        }
        return false;
    }
}
