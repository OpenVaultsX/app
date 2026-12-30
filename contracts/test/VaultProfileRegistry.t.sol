// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

import {OpenVault} from "../src/OpenVault.sol";
import {VaultProfileRegistry} from "../src/VaultProfileRegistry.sol";
import {VaultProfiles} from "../src/VaultProfiles.sol";
import {IVaultProfileRegistry, ProfileEntry} from "../src/interfaces/IVaultProfileRegistry.sol";
import {IVaultLeader, Profile} from "../src/interfaces/IVaultProfiles.sol";
import {TradingMode} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

/// @dev A contract with the vault's `leader()` getter that no factory created.
contract FakeVault {
    address public leader;

    constructor(address leader_) {
        leader = leader_;
    }
}

/// @dev Stands in for an earlier platform's VaultFactory: only `isVault` is read.
contract MockFactory {
    mapping(address => bool) public isVault;

    function add(address vault) external {
        isVault[vault] = true;
    }
}

contract VaultProfileRegistryTest is VaultTestBase {
    VaultProfileRegistry internal registry;
    VaultProfiles internal legacy;
    OpenVault internal vault;

    bytes32 internal constant NAME = "name";
    bytes32 internal constant HEADLINE = "headline";
    bytes32 internal constant PITCH = "pitch";

    function setUp() public override {
        super.setUp();
        registry = new VaultProfileRegistry(owner);
        legacy = new VaultProfiles(address(factory));
        vm.startPrank(owner);
        registry.setFactory(address(factory), true);
        registry.setLegacy(address(legacy), true);
        vm.stopPrank();
        vault = _createVault(TradingMode.Strict);
    }

    function _entry(bytes32 key, string memory value) internal pure returns (ProfileEntry memory) {
        return ProfileEntry({key: key, value: bytes(value)});
    }

    function _one(bytes32 key, string memory value) internal pure returns (ProfileEntry[] memory list) {
        list = new ProfileEntry[](1);
        list[0] = _entry(key, value);
    }

    function _basic() internal pure returns (ProfileEntry[] memory list) {
        list = new ProfileEntry[](3);
        list[0] = _entry(NAME, "Ann Trader");
        list[1] = _entry(HEADLINE, "Swing trades on BTC and ETH");
        list[2] = _entry(PITCH, "I trade the majors.\nCome build with me.");
    }

    function _repeat(bytes1 c, uint256 n) internal pure returns (string memory) {
        bytes memory b = new bytes(n);
        for (uint256 i; i < n; ++i) {
            b[i] = c;
        }
        return string(b);
    }

    function _legacyProfile() internal pure returns (Profile memory p) {
        p.name = "Ann Trader";
        p.headline = "Swing trades on BTC and ETH";
        p.pitch = "I trade the majors.\nCome build with me.";
        p.avatar = "ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";
        p.x = "https://x.com/ann";
        p.telegram = "https://t.me/ann";
        p.website = "https://ann.example";
        p.accent = 2;
        p.metrics = 0x00ff;
    }

    /*////// Who may write //////*/

    function test_leaderSetsKeys_andAnyoneReadsThem() public {
        vm.warp(1_900_000_000);
        vm.prank(leader);
        registry.set(address(vault), _basic());

        (ProfileEntry[] memory entries, uint64 changedAt) = registry.profile(address(vault));
        assertEq(entries.length, 3);
        assertEq(entries[0].key, NAME);
        assertEq(string(entries[0].value), "Ann Trader");
        assertEq(entries[1].key, HEADLINE);
        assertEq(entries[2].key, PITCH);
        assertEq(string(entries[2].value), "I trade the majors.\nCome build with me.");
        assertEq(changedAt, 1_900_000_000, "chain time, not the caller's");
        assertEq(registry.updatedAt(address(vault)), 1_900_000_000);
        assertTrue(registry.hasProfile(address(vault)));
        assertEq(string(registry.get(address(vault), NAME)), "Ann Trader");
        assertEq(registry.get(address(vault), "avatar").length, 0, "unset key reads empty");
        assertEq(registry.factoryOf(address(vault)), address(factory));

        vm.prank(alice);
        (entries,) = registry.profile(address(vault));
        assertEq(entries.length, 3, "anyone reads");
    }

    function test_set_emitsOneEventPerKey() public {
        ProfileEntry[] memory list = _basic();
        for (uint256 i; i < list.length; ++i) {
            vm.expectEmit(address(registry));
            emit IVaultProfileRegistry.ProfileSet(address(vault), list[i].key, leader, list[i].value);
        }
        vm.prank(leader);
        registry.set(address(vault), list);
    }

    function test_set_onlyTheLeader() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(IVaultProfileRegistry.NotLeader.selector, address(vault), leader));
        registry.set(address(vault), _basic());

        vm.prank(leader);
        registry.set(address(vault), _basic());
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(IVaultProfileRegistry.NotLeader.selector, address(vault), leader));
        registry.clear(address(vault));
    }

    function test_followsTheLeaderTheVaultReports() public {
        vm.prank(leader);
        registry.set(address(vault), _basic());

        vm.mockCall(address(vault), abi.encodeWithSelector(IVaultLeader.leader.selector), abi.encode(bob));
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IVaultProfileRegistry.NotLeader.selector, address(vault), bob));
        registry.set(address(vault), _basic());

        vm.prank(bob);
        registry.set(address(vault), _one(NAME, "Bob"));
        assertEq(string(registry.get(address(vault), NAME)), "Bob");
    }

    function test_refusesContractsNoAllowedFactoryCreated() public {
        FakeVault fake = new FakeVault(alice);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(IVaultProfileRegistry.NotVault.selector, address(fake)));
        registry.set(address(fake), _basic());

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(IVaultProfileRegistry.NotVault.selector, alice));
        registry.set(alice, _basic());
        assertEq(registry.factoryOf(address(fake)), address(0));
    }

    /*////// Factory allowlist //////*/

    function test_anyAllowedFactorysVaultHasAProfile() public {
        MockFactory other = new MockFactory();
        FakeVault theirs = new FakeVault(bob);
        other.add(address(theirs));

        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(IVaultProfileRegistry.NotVault.selector, address(theirs)));
        registry.set(address(theirs), _one(NAME, "Bob"));

        vm.expectEmit(address(registry));
        emit IVaultProfileRegistry.FactorySet(address(other), true);
        vm.prank(owner);
        registry.setFactory(address(other), true);
        vm.prank(bob);
        registry.set(address(theirs), _one(NAME, "Bob"));
        assertEq(registry.factoryOf(address(theirs)), address(other));
        assertEq(registry.factoryOf(address(vault)), address(factory), "the first factory's vaults are unchanged");

        address[] memory list = registry.factories();
        assertEq(list.length, 2);
        assertEq(list[0], address(factory));
        assertEq(list[1], address(other));
    }

    function test_setFactoryFalse_stopsWrites_keepsReadsAndTheList() public {
        vm.prank(leader);
        registry.set(address(vault), _basic());

        vm.prank(owner);
        registry.setFactory(address(factory), false);
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IVaultProfileRegistry.NotVault.selector, address(vault)));
        registry.set(address(vault), _one(NAME, "Ann"));
        assertEq(string(registry.get(address(vault), NAME)), "Ann Trader", "what was written stays readable");
        assertEq(registry.factories().length, 1, "listed once, whatever the flag");

        vm.prank(owner);
        registry.setFactory(address(factory), true);
        vm.prank(leader);
        registry.set(address(vault), _one(NAME, "Ann"));
        assertEq(registry.factories().length, 1);
    }

    function test_ownerCalls_onlyTheOwner_andNeverAZeroAddress() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        registry.setFactory(address(1), true);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        registry.setLegacy(address(1), true);

        vm.startPrank(owner);
        vm.expectRevert(IVaultProfileRegistry.ZeroAddress.selector);
        registry.setFactory(address(0), true);
        vm.expectRevert(IVaultProfileRegistry.ZeroAddress.selector);
        registry.setLegacy(address(0), true);
        vm.stopPrank();
    }

    function test_ownerCannotWriteAProfile() public {
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(IVaultProfileRegistry.NotLeader.selector, address(vault), leader));
        registry.set(address(vault), _basic());
    }

    /*////// Keys and values //////*/

    function test_set_changesOnlyTheGivenKeys() public {
        vm.startPrank(leader);
        registry.set(address(vault), _basic());
        registry.set(address(vault), _one(HEADLINE, "Majors only"));
        vm.stopPrank();

        (ProfileEntry[] memory entries,) = registry.profile(address(vault));
        assertEq(entries.length, 3);
        assertEq(string(entries[0].value), "Ann Trader");
        assertEq(string(entries[1].value), "Majors only");
        assertEq(string(entries[2].value), "I trade the majors.\nCome build with me.");
    }

    function test_emptyValueRemovesTheKey_andTheLastKeyTakesItsPlace() public {
        vm.startPrank(leader);
        registry.set(address(vault), _basic());
        vm.expectEmit(address(registry));
        emit IVaultProfileRegistry.ProfileSet(address(vault), NAME, leader, "");
        registry.set(address(vault), _one(NAME, ""));
        vm.stopPrank();

        bytes32[] memory keys = registry.keys(address(vault));
        assertEq(keys.length, 2);
        assertEq(keys[0], PITCH, "the last key moved into the removed one's slot");
        assertEq(keys[1], HEADLINE);
        assertEq(registry.get(address(vault), NAME).length, 0);
        assertTrue(registry.hasProfile(address(vault)));
    }

    function test_emptyValueForAnUnsetKey_isNotAnEvent() public {
        vm.recordLogs();
        vm.prank(leader);
        registry.set(address(vault), _one("nothing", ""));
        assertEq(vm.getRecordedLogs().length, 0);
        assertFalse(registry.hasProfile(address(vault)));
    }

    function test_emptyKey_reverts() public {
        vm.prank(leader);
        vm.expectRevert(IVaultProfileRegistry.EmptyKey.selector);
        registry.set(address(vault), _one(bytes32(0), "x"));
    }

    function test_valueLimit_atTheLimitPasses_overItReverts() public {
        uint256 max = registry.MAX_VALUE();
        vm.prank(leader);
        registry.set(address(vault), _one(PITCH, _repeat("a", max)));
        assertEq(registry.get(address(vault), PITCH).length, max);

        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IVaultProfileRegistry.ValueTooLong.selector, PITCH, max + 1, max));
        registry.set(address(vault), _one(PITCH, _repeat("a", max + 1)));
    }

    function testFuzz_valueLimit(uint256 length) public {
        uint256 max = registry.MAX_VALUE();
        length = bound(length, 1, 2 * max);
        vm.prank(leader);
        if (length > max) {
            vm.expectRevert(abi.encodeWithSelector(IVaultProfileRegistry.ValueTooLong.selector, PITCH, length, max));
        }
        registry.set(address(vault), _one(PITCH, _repeat("z", length)));
        if (length <= max) assertEq(registry.get(address(vault), PITCH).length, length);
    }

    function test_keyLimit_replacingAKeyDoesNotCount_oneMoreReverts() public {
        uint256 max = registry.MAX_KEYS();
        ProfileEntry[] memory list = new ProfileEntry[](max);
        for (uint256 i; i < max; ++i) {
            list[i] = _entry(bytes32(i + 1), "v");
        }
        vm.startPrank(leader);
        registry.set(address(vault), list);
        assertEq(registry.keys(address(vault)).length, max);
        registry.set(address(vault), _one(bytes32(uint256(1)), "replaced"));
        assertEq(string(registry.get(address(vault), bytes32(uint256(1)))), "replaced");

        vm.expectRevert(abi.encodeWithSelector(IVaultProfileRegistry.TooManyKeys.selector, address(vault), max));
        registry.set(address(vault), _one(bytes32(max + 1), "one too many"));

        // Removing one makes room again.
        ProfileEntry[] memory swap = new ProfileEntry[](2);
        swap[0] = _entry(bytes32(uint256(2)), "");
        swap[1] = _entry(bytes32(max + 1), "fits now");
        registry.set(address(vault), swap);
        assertEq(registry.keys(address(vault)).length, max);
        vm.stopPrank();
    }

    function testFuzz_keyLimit(uint8 count) public {
        uint256 max = registry.MAX_KEYS();
        count = uint8(bound(count, 1, 2 * max));
        ProfileEntry[] memory list = new ProfileEntry[](count);
        for (uint256 i; i < count; ++i) {
            list[i] = _entry(keccak256(abi.encode(i)), "v");
        }
        vm.prank(leader);
        if (count > max) {
            vm.expectRevert(abi.encodeWithSelector(IVaultProfileRegistry.TooManyKeys.selector, address(vault), max));
        }
        registry.set(address(vault), list);
        if (count <= max) assertEq(registry.keys(address(vault)).length, count);
    }

    function test_clear_removesEveryKey_andEmits() public {
        vm.startPrank(leader);
        registry.set(address(vault), _basic());
        vm.warp(block.timestamp + 100);
        vm.expectEmit(address(registry));
        emit IVaultProfileRegistry.ProfileCleared(address(vault), leader);
        registry.clear(address(vault));
        vm.stopPrank();

        assertFalse(registry.hasProfile(address(vault)));
        assertEq(registry.keys(address(vault)).length, 0);
        assertEq(registry.get(address(vault), NAME).length, 0);
        assertEq(registry.updatedAt(address(vault)), block.timestamp);

        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IVaultProfileRegistry.NoProfile.selector, address(vault)));
        registry.clear(address(vault));
    }

    function test_profilesAreKeptPerVault() public {
        OpenVault second = _createVault(TradingMode.Strict);
        vm.startPrank(leader);
        registry.set(address(vault), _one(NAME, "First"));
        registry.set(address(second), _one(NAME, "Second"));
        registry.clear(address(second));
        vm.stopPrank();
        assertEq(string(registry.get(address(vault), NAME)), "First");
        assertFalse(registry.hasProfile(address(second)));
    }

    /// @dev Every legacy field at its limit in one call: ~2.98M gas (the fixed struct took ~2.55M; the key set and one
    ///      event per key are the rest), so such a save does not fit one 3M small block. The site sends only the keys
    ///      that changed, and splits a save over the small-block cap into two calls; this guards the bound it relies on.
    function test_gas_everyLegacyFieldAtItsLimit_isUnder3_1M() public {
        ProfileEntry[] memory list = new ProfileEntry[](10);
        list[0] = _entry(NAME, _repeat("n", 48));
        list[1] = _entry(HEADLINE, _repeat("h", 120));
        list[2] = _entry(PITCH, _repeat("p", 2000));
        list[3] = _entry("avatar", _repeat("a", 160));
        list[4] = _entry("link.x", _repeat("x", 160));
        list[5] = _entry("link.telegram", _repeat("t", 160));
        list[6] = _entry("link.discord", _repeat("d", 160));
        list[7] = _entry("link.website", _repeat("w", 160));
        list[8] = _entry("card.accent", "5");
        list[9] = _entry("card.metrics", "255");
        vm.prank(leader);
        uint256 before = gasleft();
        registry.set(address(vault), list);
        uint256 used = before - gasleft();
        assertLt(used, 3_100_000, "the site splits a save above the small-block cap in two; keep the bound close");
        // The pitch alone, the largest value, must fit a small block with room: it is the one key that cannot be split.
        vm.prank(leader);
        registry.clear(address(vault));
        vm.prank(leader);
        before = gasleft();
        registry.set(address(vault), _one(PITCH, _repeat("p", 2000)));
        assertLt(before - gasleft(), 2_000_000, "the pitch at its limit, alone");
    }

    /*////// Legacy import //////*/

    function test_importLegacy_mapsEveryField_anyoneMayCall() public {
        Profile memory p = _legacyProfile();
        vm.warp(1_900_000_000);
        vm.prank(leader);
        legacy.setProfile(address(vault), p);
        vm.warp(1_900_000_500);

        vm.expectEmit(address(registry));
        emit IVaultProfileRegistry.ProfileSet(address(vault), NAME, leader, bytes(p.name));
        vm.expectEmit(address(registry));
        emit IVaultProfileRegistry.ProfileImported(address(vault), address(legacy), alice);
        vm.prank(alice);
        registry.importLegacy(address(legacy), address(vault));

        (ProfileEntry[] memory entries, uint64 changedAt) = registry.profile(address(vault));
        assertEq(entries.length, 9, "the empty discord link is skipped");
        assertEq(string(registry.get(address(vault), NAME)), p.name);
        assertEq(string(registry.get(address(vault), HEADLINE)), p.headline);
        assertEq(string(registry.get(address(vault), PITCH)), p.pitch);
        assertEq(string(registry.get(address(vault), "avatar")), p.avatar);
        assertEq(string(registry.get(address(vault), "link.x")), p.x);
        assertEq(string(registry.get(address(vault), "link.telegram")), p.telegram);
        assertEq(registry.get(address(vault), "link.discord").length, 0);
        assertEq(string(registry.get(address(vault), "link.website")), p.website);
        assertEq(string(registry.get(address(vault), "card.accent")), "2");
        assertEq(string(registry.get(address(vault), "card.metrics")), "255");
        assertEq(changedAt, 1_900_000_000, "the legacy store's time, not the import's");
    }

    /// @dev Changed in review 6 (R6-4): an import is refused once the profile was ever written here, a `clear`
    ///      included, so nobody can bring a profile the leader cleared back.
    function test_importLegacy_neverOverwrites_andTheLeaderEditsAfterwards() public {
        vm.prank(leader);
        legacy.setProfile(address(vault), _legacyProfile());
        registry.importLegacy(address(legacy), address(vault));
        vm.expectRevert(abi.encodeWithSelector(IVaultProfileRegistry.AlreadyHasProfile.selector, address(vault)));
        registry.importLegacy(address(legacy), address(vault));

        vm.prank(leader);
        registry.set(address(vault), _one(HEADLINE, "Edited after the import"));
        assertEq(string(registry.get(address(vault), HEADLINE)), "Edited after the import");
        assertEq(string(registry.get(address(vault), NAME)), "Ann Trader");

        // The leader clears the imported profile: nobody can import it again.
        vm.prank(leader);
        registry.clear(address(vault));
        vm.expectRevert(abi.encodeWithSelector(IVaultProfileRegistry.AlreadyHasProfile.selector, address(vault)));
        registry.importLegacy(address(legacy), address(vault));
        (ProfileEntry[] memory entries,) = registry.profile(address(vault));
        assertEq(entries.length, 0, "stays cleared");
        vm.prank(leader);
        registry.set(address(vault), _one(NAME, "Written anew"));
        assertEq(string(registry.get(address(vault), NAME)), "Written anew");
    }

    function test_importLegacy_refusedForAVaultWrittenHereFirst_alsoAfterAClear() public {
        vm.prank(leader);
        legacy.setProfile(address(vault), _legacyProfile());
        vm.prank(leader);
        registry.set(address(vault), _one(NAME, "Written here first"));
        vm.expectRevert(abi.encodeWithSelector(IVaultProfileRegistry.AlreadyHasProfile.selector, address(vault)));
        registry.importLegacy(address(legacy), address(vault));
        assertEq(string(registry.get(address(vault), NAME)), "Written here first");

        vm.prank(leader);
        registry.clear(address(vault));
        vm.expectRevert(abi.encodeWithSelector(IVaultProfileRegistry.AlreadyHasProfile.selector, address(vault)));
        registry.importLegacy(address(legacy), address(vault));
    }

    function test_importLegacy_refusesUnknownStoresAndVaultsWithoutAProfile() public {
        VaultProfiles stranger = new VaultProfiles(address(factory));
        vm.prank(leader);
        stranger.setProfile(address(vault), _legacyProfile());
        vm.expectRevert(abi.encodeWithSelector(IVaultProfileRegistry.NotLegacy.selector, address(stranger)));
        registry.importLegacy(address(stranger), address(vault));

        vm.expectRevert(abi.encodeWithSelector(IVaultProfileRegistry.NoLegacyProfile.selector, address(vault)));
        registry.importLegacy(address(legacy), address(vault));

        vm.prank(owner);
        registry.setLegacy(address(legacy), false);
        vm.prank(leader);
        legacy.setProfile(address(vault), _legacyProfile());
        vm.expectRevert(abi.encodeWithSelector(IVaultProfileRegistry.NotLegacy.selector, address(legacy)));
        registry.importLegacy(address(legacy), address(vault));
    }

    function test_importLegacy_worksForAFactoryTheRegistryDoesNotAllow() public {
        // A legacy store vouches for its own factory's vaults; the import needs no factory flag. Editing does.
        vm.prank(leader);
        legacy.setProfile(address(vault), _legacyProfile());
        vm.prank(owner);
        registry.setFactory(address(factory), false);
        registry.importLegacy(address(legacy), address(vault));
        assertEq(string(registry.get(address(vault), NAME)), "Ann Trader");
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IVaultProfileRegistry.NotVault.selector, address(vault)));
        registry.set(address(vault), _one(NAME, "Ann"));
    }
}
