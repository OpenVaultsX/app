// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {OpenVault} from "../src/OpenVault.sol";
import {VaultProfiles} from "../src/VaultProfiles.sol";
import {IVaultLeader, IVaultProfiles, Profile, ProfileField} from "../src/interfaces/IVaultProfiles.sol";
import {TradingMode} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

/// @dev A contract with the vault's `leader()` getter that the factory never created.
contract FakeVault {
    address public leader;

    constructor(address leader_) {
        leader = leader_;
    }
}

contract VaultProfilesTest is VaultTestBase {
    VaultProfiles internal profiles;
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        profiles = new VaultProfiles(address(factory));
        vault = _createVault(TradingMode.Strict);
    }

    function _profile() internal pure returns (Profile memory p) {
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

    function _repeat(bytes1 c, uint256 n) internal pure returns (string memory) {
        bytes memory b = new bytes(n);
        for (uint256 i; i < n; ++i) {
            b[i] = c;
        }
        return string(b);
    }

    /*////// Who may write //////*/

    function test_leaderSetsProfile_andAnyoneReadsIt() public {
        Profile memory p = _profile();
        vm.warp(1_900_000_000);
        vm.prank(leader);
        profiles.setProfile(address(vault), p);

        Profile memory stored = profiles.profile(address(vault));
        assertTrue(profiles.hasProfile(address(vault)));
        assertEq(stored.name, p.name);
        assertEq(stored.headline, p.headline);
        assertEq(stored.pitch, p.pitch);
        assertEq(stored.avatar, p.avatar);
        assertEq(stored.x, p.x);
        assertEq(stored.telegram, p.telegram);
        assertEq(stored.discord, "");
        assertEq(stored.website, p.website);
        assertEq(stored.accent, p.accent);
        assertEq(stored.metrics, p.metrics);
        assertEq(stored.updatedAt, 1_900_000_000, "chain time, not the caller's");
    }

    function test_setProfile_emitsTheWholeProfile() public {
        Profile memory p = _profile();
        Profile memory expected = _profile();
        expected.updatedAt = uint64(block.timestamp);
        vm.expectEmit(address(profiles));
        emit IVaultProfiles.ProfileSet(address(vault), leader, expected);
        vm.prank(leader);
        profiles.setProfile(address(vault), p);
    }

    function test_setProfile_onlyTheLeader() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(IVaultProfiles.NotLeader.selector, address(vault), leader));
        profiles.setProfile(address(vault), _profile());
    }

    function test_setProfile_refusesContractsTheFactoryDidNotCreate() public {
        FakeVault fake = new FakeVault(alice);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(IVaultProfiles.NotVault.selector, address(fake)));
        profiles.setProfile(address(fake), _profile());

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(IVaultProfiles.NotVault.selector, alice));
        profiles.setProfile(alice, _profile());
    }

    function test_clearProfile_onlyTheLeader_andEmits() public {
        vm.prank(leader);
        profiles.setProfile(address(vault), _profile());

        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(IVaultProfiles.NotLeader.selector, address(vault), leader));
        profiles.clearProfile(address(vault));

        vm.expectEmit(address(profiles));
        emit IVaultProfiles.ProfileCleared(address(vault), leader);
        vm.prank(leader);
        profiles.clearProfile(address(vault));

        assertFalse(profiles.hasProfile(address(vault)));
        Profile memory stored = profiles.profile(address(vault));
        assertEq(stored.name, "");
        assertEq(stored.pitch, "");
        assertEq(stored.metrics, 0);
        assertEq(stored.updatedAt, 0);
    }

    function test_clearProfile_withoutOne_reverts() public {
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IVaultProfiles.NoProfile.selector, address(vault)));
        profiles.clearProfile(address(vault));
    }

    function test_clearProfile_refusesContractsTheFactoryDidNotCreate() public {
        FakeVault fake = new FakeVault(alice);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(IVaultProfiles.NotVault.selector, address(fake)));
        profiles.clearProfile(address(fake));
    }

    /// @dev An OpenVault's leader is fixed at creation; the registry still asks the vault on every write, so whoever
    ///      `leader()` names controls the profile, and nobody else.
    function test_followsTheLeaderTheVaultReports() public {
        vm.prank(leader);
        profiles.setProfile(address(vault), _profile());

        vm.mockCall(address(vault), abi.encodeWithSelector(IVaultLeader.leader.selector), abi.encode(bob));
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IVaultProfiles.NotLeader.selector, address(vault), bob));
        profiles.setProfile(address(vault), _profile());

        Profile memory p = _profile();
        p.name = "Bob";
        vm.prank(bob);
        profiles.setProfile(address(vault), p);
        assertEq(profiles.profile(address(vault)).name, "Bob");

        vm.prank(bob);
        profiles.clearProfile(address(vault));
        assertFalse(profiles.hasProfile(address(vault)));
    }

    function test_profilesAreKeptPerVault() public {
        OpenVault other = _createVault(TradingMode.Agent);
        vm.prank(leader);
        profiles.setProfile(address(vault), _profile());
        assertFalse(profiles.hasProfile(address(other)));
    }

    /*////// Length caps //////*/

    function test_lengthCaps_atTheLimitPass() public {
        Profile memory p = _profile();
        p.name = _repeat("a", profiles.MAX_NAME());
        p.headline = _repeat("b", profiles.MAX_HEADLINE());
        p.pitch = _repeat("c", profiles.MAX_PITCH());
        string memory url = string.concat("https://", _repeat("d", profiles.MAX_URL() - 8));
        p.avatar = url;
        p.x = url;
        p.telegram = url;
        p.discord = url;
        p.website = url;
        vm.prank(leader);
        uint256 gasBefore = gasleft();
        profiles.setProfile(address(vault), p);
        uint256 used = gasBefore - gasleft();
        // The whole first write (execution, 21k base, 16 gas per calldata byte) fits a HyperEVM small block of 3M gas
        // (knowledge W9) with room to spare, so it never needs big blocks.
        uint256 calldataGas = 16 * abi.encodeCall(VaultProfiles.setProfile, (address(vault), p)).length;
        emit log_named_uint("full profile, transaction gas", used + 21_000 + calldataGas);
        assertLt(used + 21_000 + calldataGas, 2_800_000, "full profile gas");
        assertEq(bytes(profiles.profile(address(vault)).pitch).length, profiles.MAX_PITCH());
    }

    function test_lengthCaps_overTheLimitRevert() public {
        Profile memory p = _profile();
        p.name = _repeat("a", 49);
        _expectSetRevert(p, abi.encodeWithSelector(IVaultProfiles.TooLong.selector, ProfileField.Name, 49, 48));

        p = _profile();
        p.headline = _repeat("b", 121);
        _expectSetRevert(p, abi.encodeWithSelector(IVaultProfiles.TooLong.selector, ProfileField.Headline, 121, 120));

        p = _profile();
        p.pitch = _repeat("c", 2001);
        _expectSetRevert(p, abi.encodeWithSelector(IVaultProfiles.TooLong.selector, ProfileField.Pitch, 2001, 2000));

        p = _profile();
        p.discord = string.concat("https://", _repeat("d", 153));
        _expectSetRevert(p, abi.encodeWithSelector(IVaultProfiles.TooLong.selector, ProfileField.Discord, 161, 160));
    }

    function test_emptyName_reverts() public {
        Profile memory p = _profile();
        p.name = "";
        _expectSetRevert(p, abi.encodeWithSelector(IVaultProfiles.EmptyName.selector));
    }

    /*////// Characters and links //////*/

    function test_controlCharacters_revert() public {
        Profile memory p = _profile();
        p.name = "Ann\nTrader";
        _expectSetRevert(p, abi.encodeWithSelector(IVaultProfiles.BadCharacter.selector, ProfileField.Name, 3));

        p = _profile();
        p.headline = "tab\there";
        _expectSetRevert(p, abi.encodeWithSelector(IVaultProfiles.BadCharacter.selector, ProfileField.Headline, 3));

        p = _profile();
        p.pitch = "ok\x7f";
        _expectSetRevert(p, abi.encodeWithSelector(IVaultProfiles.BadCharacter.selector, ProfileField.Pitch, 2));

        p = _profile();
        p.pitch = "line\r\n";
        _expectSetRevert(p, abi.encodeWithSelector(IVaultProfiles.BadCharacter.selector, ProfileField.Pitch, 4));
    }

    /// @dev The scan reads 32 bytes at a time: a bad byte at a word edge, deep in a long field and in the last partial
    ///      word is still found at its exact index.
    function test_controlCharacters_foundInAnyWord() public {
        uint256[4] memory at = [uint256(31), 32, 1000, 1999];
        for (uint256 i; i < at.length; ++i) {
            bytes memory pitch = bytes(_repeat("x", 2000));
            pitch[at[i]] = 0x01;
            Profile memory p = _profile();
            p.pitch = string(pitch);
            _expectSetRevert(p, abi.encodeWithSelector(IVaultProfiles.BadCharacter.selector, ProfileField.Pitch, at[i]));
        }
    }

    /// @dev The word-at-a-time scan agrees with a plain byte-by-byte check on any input.
    function testFuzz_scanMatchesByteByByte(bytes memory raw) public {
        vm.assume(raw.length <= 2000);
        uint256 bad = type(uint256).max;
        for (uint256 i; i < raw.length; ++i) {
            uint8 c = uint8(raw[i]);
            if ((c < 0x20 && c != 0x0a) || c == 0x7f) {
                bad = i;
                break;
            }
        }
        Profile memory p = _profile();
        p.pitch = string(raw);
        if (bad == type(uint256).max) {
            vm.prank(leader);
            profiles.setProfile(address(vault), p);
            assertEq(profiles.profile(address(vault)).pitch, p.pitch);
        } else {
            _expectSetRevert(p, abi.encodeWithSelector(IVaultProfiles.BadCharacter.selector, ProfileField.Pitch, bad));
        }
    }

    function test_unicodeText_passes() public {
        Profile memory p = _profile();
        p.name = unicode"Ана Трейдер";
        p.pitch = unicode"Δ-neutral — 📈";
        vm.prank(leader);
        profiles.setProfile(address(vault), p);
        assertEq(profiles.profile(address(vault)).name, p.name);
    }

    function test_links_mustBeHttps() public {
        Profile memory p = _profile();
        p.x = "http://x.com/ann";
        _expectSetRevert(p, abi.encodeWithSelector(IVaultProfiles.BadLink.selector, ProfileField.X));

        p = _profile();
        p.telegram = "javascript:alert(1)";
        _expectSetRevert(p, abi.encodeWithSelector(IVaultProfiles.BadLink.selector, ProfileField.Telegram));

        p = _profile();
        p.website = "https://";
        _expectSetRevert(p, abi.encodeWithSelector(IVaultProfiles.BadLink.selector, ProfileField.Website));

        p = _profile();
        p.discord = "ipfs://bafy";
        _expectSetRevert(p, abi.encodeWithSelector(IVaultProfiles.BadLink.selector, ProfileField.Discord));

        p = _profile();
        p.website = "https://a.example/a b";
        _expectSetRevert(p, abi.encodeWithSelector(IVaultProfiles.BadCharacter.selector, ProfileField.Website, 19));

        p = _profile();
        p.x = "https://x.com/\x7fann";
        _expectSetRevert(p, abi.encodeWithSelector(IVaultProfiles.BadCharacter.selector, ProfileField.X, 14));
    }

    function test_avatar_httpsOrIpfs() public {
        Profile memory p = _profile();
        p.avatar = "https://ann.example/a.png";
        vm.prank(leader);
        profiles.setProfile(address(vault), p);

        p.avatar = "data:image/png;base64,AAAA";
        _expectSetRevert(p, abi.encodeWithSelector(IVaultProfiles.BadLink.selector, ProfileField.Avatar));
    }

    /*////// Palette and metrics //////*/

    function test_accent_mustBeInThePalette() public {
        Profile memory p = _profile();
        p.accent = profiles.ACCENT_COUNT() - 1;
        vm.prank(leader);
        profiles.setProfile(address(vault), p);

        p.accent = profiles.ACCENT_COUNT();
        _expectSetRevert(p, abi.encodeWithSelector(IVaultProfiles.UnknownAccent.selector, p.accent));
    }

    function test_metrics_onlyKnownBits() public {
        Profile memory p = _profile();
        p.metrics = uint16((1 << profiles.METRIC_COUNT()) - 1);
        vm.prank(leader);
        profiles.setProfile(address(vault), p);

        p.metrics = uint16(1 << profiles.METRIC_COUNT());
        _expectSetRevert(p, abi.encodeWithSelector(IVaultProfiles.UnknownMetrics.selector, p.metrics));
    }

    function testFuzz_metrics(uint16 metrics) public {
        Profile memory p = _profile();
        p.metrics = metrics;
        if (metrics >> profiles.METRIC_COUNT() != 0) {
            _expectSetRevert(p, abi.encodeWithSelector(IVaultProfiles.UnknownMetrics.selector, metrics));
        } else {
            vm.prank(leader);
            profiles.setProfile(address(vault), p);
            assertEq(profiles.profile(address(vault)).metrics, metrics);
        }
    }

    function test_setProfile_replacesEveryField() public {
        vm.prank(leader);
        profiles.setProfile(address(vault), _profile());

        Profile memory p;
        p.name = "Only a name";
        vm.prank(leader);
        profiles.setProfile(address(vault), p);

        Profile memory stored = profiles.profile(address(vault));
        assertEq(stored.name, "Only a name");
        assertEq(stored.pitch, "");
        assertEq(stored.x, "");
        assertEq(stored.accent, 0);
        assertEq(stored.metrics, 0);
    }

    function _expectSetRevert(Profile memory p, bytes memory reason) internal {
        vm.prank(leader);
        vm.expectRevert(reason);
        profiles.setProfile(address(vault), p);
    }
}
