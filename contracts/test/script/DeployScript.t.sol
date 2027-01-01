// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {Deploy} from "../../script/Deploy.s.sol";
import {FeeRouter} from "../../src/FeeRouter.sol";
import {VaultAccount} from "../../src/VaultAccount.sol";
import {VaultAccountFactory} from "../../src/VaultAccountFactory.sol";
import {VaultFactory} from "../../src/VaultFactory.sol";
import {VaultProfileRegistry} from "../../src/VaultProfileRegistry.sol";

/// @dev A contract with code, standing in for a Safe.
contract SafeStandIn {}

/// @dev An earlier factory: what the deploy script reads of it and the call it writes for its owner.
contract OldFactoryStandIn {
    address public owner;
    bool public creationPaused;

    constructor(address owner_, bool paused) {
        (owner, creationPaused) = (owner_, paused);
    }

    function setCreationPaused(bool paused) external {
        require(msg.sender == owner, "not owner");
        creationPaused = paused;
    }
}

/// @dev An earlier factory's VaultProfiles store: the script checks which factory it is bound to.
contract LegacyStoreStandIn {
    address public factory;

    constructor(address factory_) {
        factory = factory_;
    }
}

/// @title Deploy.s.sol offline, with the mainnet env file's shape
/// @notice Runs the deploy script on the test chain calling itself 999 (so the mainnet guards apply), with no RPC and
///         nothing sent: stand-ins for the reused FeeRouter and VaultAccountFactory owned by another Safe than OWNER
///         (as on mainnet: the first platform's contracts have their own Safe), three earlier factories (one owned by
///         OWNER, one by the other Safe, one paused already) and two legacy stores. Checks what the script writes:
///         the owners it read, one owner-calls batch per owner, that a reused VaultProfileRegistry gets only the calls
///         it lacks, and that it stops on an owner without code. Output
///         goes to `deployments/rehearsal/script-test` (git-ignored) and is removed at the end.
contract DeployScriptTest is Test {
    string internal constant DIR = "deployments/rehearsal/script-test";
    address internal constant BUILDER = 0x000000000000000000000000000000000000bEEF;

    address internal safe;
    address internal otherSafe;
    FeeRouter internal feeRouter;
    VaultAccountFactory internal accounts;
    OldFactoryStandIn internal oldOurs;
    OldFactoryStandIn internal oldTheirs;
    OldFactoryStandIn internal oldPaused;
    address internal storeOurs;
    address internal storeTheirs;

    function setUp() public {
        vm.chainId(999);
        safe = address(new SafeStandIn());
        otherSafe = address(new SafeStandIn());
        feeRouter = new FeeRouter(otherSafe);
        accounts = new VaultAccountFactory(address(new VaultAccount()), otherSafe, address(feeRouter), 1);
        oldOurs = new OldFactoryStandIn(safe, false);
        oldTheirs = new OldFactoryStandIn(otherSafe, false);
        oldPaused = new OldFactoryStandIn(otherSafe, true);
        storeOurs = address(new LegacyStoreStandIn(address(oldOurs)));
        storeTheirs = address(new LegacyStoreStandIn(address(oldTheirs)));

        // The keys of deploy.env.example, with the stand-ins' addresses.
        vm.setEnv("OWNER", vm.toString(safe));
        vm.setEnv("CREATION_FEE", "1500000000000000");
        vm.setEnv("MIN_CORE_GAS", "50000000000000000");
        vm.setEnv("PLATFORM_FEE_SHARE_BPS", "500");
        vm.setEnv("PLATFORM_ENTRY_FEE_PPM", "100");
        vm.setEnv("PLATFORM_TRADE_FEE_BPS", "1");
        vm.setEnv("REFERRAL_CREATION_SHARE_BPS", "2500");
        vm.setEnv("REFERRAL_ENTRY_SHARE_BPS", "2500");
        vm.setEnv("REFERRAL_PERF_SHARE_BPS", "2500");
        vm.setEnv("REFERRAL_TRADE_SHARE_BPS", "2500");
        vm.setEnv("REFERRAL_DURATION_DAYS", "365");
        vm.setEnv("REFEREE_DISCOUNT_DAYS", "30");
        vm.setEnv("BUILDER", vm.toString(BUILDER));
        vm.setEnv("BUILDER_MAX_FEE_RATE", "50");
        vm.setEnv("FEE_ROUTER", vm.toString(address(feeRouter)));
        vm.setEnv("ACCOUNT_FACTORY", vm.toString(address(accounts)));
        vm.setEnv("ACCOUNT_ENTRY_FEE_BPS", "1");
        vm.setEnv("REFERRAL_ROUTER", vm.toString(address(0)));
        vm.setEnv("PROFILE_REGISTRY", vm.toString(address(0)));
        vm.setEnv("ALLOWLIST", "script/allowlist/mainnet.json");
        vm.setEnv(
            "OLD_FACTORY",
            string.concat(
                vm.toString(address(oldOurs)),
                ",",
                vm.toString(address(oldTheirs)),
                ",",
                vm.toString(address(oldPaused))
            )
        );
        vm.setEnv("LEGACY_PROFILES", string.concat(vm.toString(storeOurs), ",", vm.toString(storeTheirs)));
        vm.setEnv("DEPLOYMENTS_DIR", DIR);
        vm.setEnv("ALLOW_EOA_OWNER", "false");
        vm.setEnv("ALLOW_NO_BUILDER", "false");
    }

    function _root() internal view returns (string memory) {
        return string.concat(vm.projectRoot(), "/", DIR);
    }

    function _clean() internal {
        if (vm.isDir(_root())) vm.removeDir(_root(), true);
    }

    /// @dev `.transactions` entries of a Transaction Builder file.
    function _txCount(string memory json) internal view returns (uint256 n) {
        while (vm.keyExistsJson(json, string.concat(".transactions[", vm.toString(n), "]"))) {
            n++;
        }
    }

    /// @notice The whole mainnet path, offline: the reused contracts keep their owner (recorded), OWNER's batch holds
    ///         the router's and the registry's calls and the pause of the factory OWNER owns, the other Safe's batch
    ///         the pause of its open factory only, and the deploy goes through although OWNER owns neither FeeRouter
    ///         nor VaultAccountFactory.
    function test_exampleEnvShape_reusedContractsKeepTheirOwner_oneBatchPerOwner() public {
        _clean();
        Deploy script = new Deploy();
        VaultFactory factory = script.run();

        assertEq(factory.owner(), safe, "the new factory is OWNER's");
        assertEq(factory.feeRouter(), address(feeRouter), "pays the reused FeeRouter");
        assertEq(feeRouter.owner(), otherSafe, "the FeeRouter kept its owner");
        assertEq(accounts.owner(), otherSafe, "the VaultAccountFactory kept its owner");
        assertEq(factory.tunables().platformTradeFeeBps, 1);

        string memory deployment = vm.readFile(string.concat(_root(), "/999.json"));
        assertEq(vm.parseJsonAddress(deployment, ".factory"), address(factory));
        string memory detail = vm.readFile(string.concat(_root(), "/detail/999.json"));
        assertEq(vm.parseJsonAddress(detail, ".owner"), safe);
        assertEq(vm.parseJsonAddress(detail, ".feeRouterOwner"), otherSafe, "recorded");
        assertEq(vm.parseJsonAddress(detail, ".accountFactoryOwner"), otherSafe, "recorded");
        assertEq(vm.parseJsonAddress(detail, ".referralRouterOwner"), safe, "a new router: OWNER's");

        // OWNER's batch: ReferralRouter.setFactory, VaultProfileRegistry.setFactory x 4 (the new factory and the
        // three old ones), setLegacy x 2, setCreationPaused on the old factory OWNER owns.
        string memory ours = vm.readFile(string.concat(_root(), "/safe/999-owner-calls.json"));
        assertEq(vm.parseJsonAddress(ours, ".meta.createdFromSafeAddress"), safe);
        assertEq(_txCount(ours), 8, "OWNER's calls");
        string memory what = vm.parseJsonString(ours, ".meta.description");
        assertTrue(vm.contains(what, "ReferralRouter.setFactory("));
        assertTrue(vm.contains(what, string.concat("old factory ", vm.toString(address(oldOurs)))), "its pause");
        assertTrue(vm.contains(what, string.concat("setFactory(", vm.toString(address(oldTheirs)))), "the registry");
        assertFalse(
            vm.contains(what, string.concat("old factory ", vm.toString(address(oldTheirs)))),
            "the other Safe's factory is not paused from here"
        );
        assertFalse(
            vm.contains(what, string.concat("old factory ", vm.toString(address(oldPaused)))),
            "a paused factory needs no call"
        );

        // The other Safe's batch: the pause of its open factory, addressed to it; nothing for the paused one.
        string memory theirsPath = string.concat(_root(), "/safe/999-owner-calls-", vm.toString(otherSafe), ".json");
        assertTrue(vm.isFile(theirsPath), "a batch for the other owner");
        string memory theirs = vm.readFile(theirsPath);
        assertEq(vm.parseJsonAddress(theirs, ".meta.createdFromSafeAddress"), otherSafe);
        assertEq(_txCount(theirs), 1, "one call");
        assertEq(vm.parseJsonAddress(theirs, ".transactions[0].to"), address(oldTheirs));
        assertEq(vm.parseJsonString(theirs, ".transactions[0].contractMethod.name"), "setCreationPaused");
        assertTrue(vm.isFile(string.concat(_root(), "/safe/999-allowlist.json")), "the allowlist batch");
        assertFalse(vm.parseJsonBool(detail, ".profileRegistryReused"), "a new registry");
        _clean();

        // A reused VaultProfileRegistry (owned by OWNER, as on mainnet) that already allows one old factory and
        // names one store keeps its address, and OWNER's batch holds only what it lacks, each once, although
        // OLD_FACTORY names a factory twice: setFactory for the new factory and the two others, setLegacy for the
        // other store, next to the router's call and the pause.
        VaultProfileRegistry registry = new VaultProfileRegistry(safe);
        vm.startPrank(safe);
        registry.setFactory(address(oldOurs), true);
        registry.setLegacy(storeOurs, true);
        vm.stopPrank();
        vm.setEnv("PROFILE_REGISTRY", vm.toString(address(registry)));
        vm.setEnv(
            "OLD_FACTORY",
            string.concat(
                vm.toString(address(oldOurs)),
                ",",
                vm.toString(address(oldTheirs)),
                ",",
                vm.toString(address(oldPaused)),
                ",",
                vm.toString(address(oldOurs))
            )
        );
        VaultFactory second = new Deploy().run();
        deployment = vm.readFile(string.concat(_root(), "/999.json"));
        assertEq(vm.parseJsonAddress(deployment, ".profileRegistry"), address(registry), "the registry is reused");
        assertEq(vm.parseJsonAddress(deployment, ".feeRouter"), address(feeRouter), "the FeeRouter is reused");
        detail = vm.readFile(string.concat(_root(), "/detail/999.json"));
        assertTrue(vm.parseJsonBool(detail, ".profileRegistryReused"));
        assertEq(vm.parseJsonAddress(detail, ".profileRegistryOwner"), safe, "recorded");
        ours = vm.readFile(string.concat(_root(), "/safe/999-owner-calls.json"));
        assertEq(_txCount(ours), 6, "OWNER's calls on a reused registry");
        what = vm.parseJsonString(ours, ".meta.description");
        assertTrue(vm.contains(what, string.concat("VaultProfileRegistry.setFactory(", vm.toString(address(second)))));
        assertTrue(
            vm.contains(what, string.concat("VaultProfileRegistry.setFactory(", vm.toString(address(oldTheirs))))
        );
        assertTrue(
            vm.contains(what, string.concat("VaultProfileRegistry.setFactory(", vm.toString(address(oldPaused))))
        );
        assertFalse(
            vm.contains(what, string.concat("VaultProfileRegistry.setFactory(", vm.toString(address(oldOurs)))),
            "allowed already"
        );
        assertTrue(vm.contains(what, string.concat("VaultProfileRegistry.setLegacy(", vm.toString(storeTheirs))));
        assertFalse(vm.contains(what, string.concat("setLegacy(", vm.toString(storeOurs))), "named already");
        assertEq(registry.owner(), safe, "the registry kept its owner");
        assertFalse(registry.isFactory(address(second)), "nothing sent: the call is the Safe's");
        _clean();
        vm.setEnv("PROFILE_REGISTRY", vm.toString(address(0)));

        // The guard, in the same test (the environment is the process's: tests must not race on it): a reused
        // contract owned by an address without code (not a Safe) stops the script on mainnet with a message naming
        // the contract and its owner, before anything is deployed or written.
        address eoa = makeAddr("eoa");
        FeeRouter plain = new FeeRouter(eoa);
        vm.setEnv("FEE_ROUTER", vm.toString(address(plain)));
        vm.setEnv("ACCOUNT_FACTORY", vm.toString(address(0)));
        Deploy again = new Deploy();
        (bool ok, bytes memory ret) = address(again).call(abi.encodeCall(Deploy.run, ()));
        assertFalse(ok, "stopped");
        string memory reason = abi.decode(_strip(ret), (string));
        assertTrue(vm.contains(reason, "FEE_ROUTER is owned by"), reason);
        assertTrue(vm.contains(reason, vm.toString(eoa)), "names the owner");
        assertFalse(vm.isDir(_root()), "nothing written");
    }

    /// @dev The ABI-encoded string of an `Error(string)` revert.
    function _strip(bytes memory ret) internal pure returns (bytes memory out) {
        require(ret.length >= 4, "no reason");
        out = new bytes(ret.length - 4);
        for (uint256 i = 4; i < ret.length; i++) {
            out[i - 4] = ret[i];
        }
    }
}
