// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {console} from "forge-std/Script.sol";

import {FeeRouter} from "../src/FeeRouter.sol";
import {OpenVault} from "../src/OpenVault.sol";
import {OpenVaultHolders} from "../src/OpenVaultHolders.sol";
import {OpenVaultOps} from "../src/OpenVaultOps.sol";
import {OpenVaultQueue} from "../src/OpenVaultQueue.sol";
import {OpenVaultStop} from "../src/OpenVaultStop.sol";
import {ReferralRouter} from "../src/ReferralRouter.sol";
import {VaultAccount} from "../src/VaultAccount.sol";
import {VaultAccountFactory} from "../src/VaultAccountFactory.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {VaultProfileRegistry} from "../src/VaultProfileRegistry.sol";
import {VaultProfiles} from "../src/VaultProfiles.sol";
import {PlatformTunables, ReferralShares} from "../src/types/VaultTypes.sol";

import {SafeBatchWriter} from "./SafeBatch.s.sol";

/// @notice Deploys the vault system: the libraries CoreValuation, CoreOrders and CoreRecovery (linked by forge, which
///         deploys them first), OpenVaultOps, OpenVaultQueue, OpenVaultStop, OpenVaultHolders, the OpenVault
///         implementation and VaultFactory; FeeRouter, ReferralRouter, VaultAccountFactory (with its VaultAccount
///         implementation) and VaultProfileRegistry are deployed or reused. Every new owned contract is created with
///         OWNER as its owner, so nothing is left to transfer; a reused one keeps its own owner, which the script reads
///         on-chain (`owner()`), records in the detail file and addresses the calls it has for that contract to.
///         Writes `deployments/<chainId>.json` for the web app (the previous file of that chain is kept in
///         `deployments/previous/`), the full record in `deployments/detail/<chainId>.json`, and Safe Transaction
///         Builder batches in `deployments/safe/`: the allowlist (ALLOWLIST) and the owner calls after the deploy, if
///         any, one batch per owner: `<chainId>-owner-calls.json` for OWNER and `<chainId>-owner-calls-<owner>.json`
///         for every other owner (an earlier factory's Safe, a reused router's or registry's), each to be loaded in
///         that Safe.
/// @dev Required (no defaults, so nothing is deployed with a value nobody chose): OWNER (the Safe), CREATION_FEE
///      (HYPE wei), MIN_CORE_GAS (HYPE wei), PLATFORM_FEE_SHARE_BPS, PLATFORM_ENTRY_FEE_PPM (millionths: 100 =
///      0.01%), BUILDER, BUILDER_MAX_FEE_RATE (tenths of a bp, at most VaultFactory.MAX_BUILDER_FEE_RATE),
///      REFERRAL_CREATION_SHARE_BPS, REFERRAL_ENTRY_SHARE_BPS, REFERRAL_PERF_SHARE_BPS, REFERRAL_TRADE_SHARE_BPS
///      (referrers' shares of the platform's part of each fee, bps, each at most VaultFactory.MAX_REFERRAL_SHARE_BPS),
///      PLATFORM_TRADE_FEE_BPS (the strict vaults' trading fee on market orders, bps, at most
///      VaultFactory.MAX_PLATFORM_TRADE_FEE_BPS; a tunable the owner changes later with setTunables); for a new
///      ReferralRouter REFERRAL_DURATION_DAYS and
///      REFEREE_DISCOUNT_DAYS (its terms, days; see ReferralRouter for the bounds).
///      FEE_ROUTER / ACCOUNT_FACTORY / REFERRAL_ROUTER / PROFILE_REGISTRY: an existing contract to reuse, or 0x0 to
///      deploy a new one; unset means new (a local chain). On mainnet (chain 999) all four must be set explicitly, and
///      ALLOWLIST too. A new VaultAccountFactory needs ACCOUNT_ENTRY_FEE_BPS. A ReferralRouter must allow the new
///      factory (`setFactory`): the script sends that call itself when the broadcaster is the router's owner (a local
///      chain), otherwise it goes into that owner's batch.
///      Mainnet guards: BUILDER 0x0 is refused unless ALLOW_NO_BUILDER=true; an OWNER, or a reused contract's owner,
///      without code (not a Safe) is refused unless ALLOW_EOA_OWNER=true. A reused contract need not be owned by
///      OWNER: the script prints its owner, and the deploy needs no call on FeeRouter or VaultAccountFactory.
///      Optional owner calls, written to the owner-calls batch (each checked here against the new factory first):
///      POST_BUILDER + POST_BUILDER_MAX_FEE_RATE (setBuilder), TUNABLE_MIN_WITHDRAWAL, TUNABLE_TAKER_FEE_BPS,
///      TUNABLE_MAX_TRADER_TTL, TUNABLE_CORE_CREDIT_BLOCKS,
///      TUNABLE_PLATFORM_TRADE_FEE_BPS (setTunables, when any differs from the default), OLD_FACTORY
///      (setCreationPaused(true) on it, in the batch of that factory's own owner, read on-chain; one already paused
///      is skipped; several separated by commas).
///      The VaultProfileRegistry must allow the new factory and every OLD_FACTORY (`setFactory(factory, true)`: their
///      vaults keep their profiles) and name every LEGACY_PROFILES store (`setLegacy(store, true)`: the earlier
///      factories' VaultProfiles, separated by commas, each bound to an OLD_FACTORY). A new registry is owned by OWNER
///      and starts empty; a reused one (PROFILE_REGISTRY) keeps its owner and what it holds: the script reads
///      `isFactory` / `isLegacy` on it and writes only the calls still missing, each once. They go to the batch of
///      the registry's owner, or are sent by the script when the broadcaster is that owner (a local chain). After the
///      batch, script/ImportProfiles.s.sol copies the existing profiles over.
///      DEPLOYMENTS_DIR (default "deployments", must stay under it: foundry.toml fs_permissions).
///      Runbook: docs/DEPLOY.md, "New factory on mainnet".
///      Every variable, with the mainnet values: deploy.env.example.
contract Deploy is SafeBatchWriter {
    uint256 internal constant MAINNET = 999;

    struct Config {
        address owner;
        uint256 creationFee;
        uint256 minCoreGas;
        uint16 platformFeeShareBps;
        uint32 platformEntryFeePpm;
        address builder;
        uint64 builderMaxFeeRate;
        address feeRouter; // 0 = deploy a new one
        address accountFactory; // 0 = deploy a new one
        address referralRouter; // 0 = deploy a new one
        address profileRegistry; // 0 = deploy a new one
        // The owners of the four above: OWNER for a new one, read on-chain for a reused one.
        address feeRouterOwner;
        address accountFactoryOwner;
        address referralRouterOwner;
        address profileRegistryOwner;
        ReferralShares referralShares;
        uint16 platformTradeFeeBps;
        uint32 referralDuration; // seconds, a new router's
        uint32 refereeDiscount; // seconds, a new router's
    }

    struct Deployed {
        FeeRouter feeRouter;
        OpenVaultOps ops;
        OpenVaultQueue queue;
        OpenVaultStop stop;
        OpenVaultHolders holders;
        OpenVault implementation;
        VaultFactory factory;
        address accountImplementation;
        VaultAccountFactory accountFactory;
        VaultProfileRegistry profileRegistry;
        ReferralRouter referralRouter;
        bool newFeeRouter;
        bool newAccountFactory;
        bool newReferralRouter;
        bool newProfileRegistry;
        uint256 startBlock;
    }

    function run() external returns (VaultFactory) {
        return _run();
    }

    function _run() internal returns (VaultFactory) {
        Config memory cfg = _config();
        _checkConfig(cfg);
        Deployed memory d = _deploy(cfg);
        _checkDeployed(cfg, d);
        string memory dir = vm.envOr("DEPLOYMENTS_DIR", string("deployments"));
        _writeDeployment(dir, cfg, d);
        _writeBatches(dir, cfg, d);
        _logVerify(d);
        return d.factory;
    }

    /*////// Config //////*/

    function _config() internal view returns (Config memory cfg) {
        cfg.owner = vm.envAddress("OWNER");
        cfg.creationFee = vm.envUint("CREATION_FEE");
        cfg.minCoreGas = vm.envUint("MIN_CORE_GAS");
        cfg.platformFeeShareBps = _u16(vm.envUint("PLATFORM_FEE_SHARE_BPS"), "PLATFORM_FEE_SHARE_BPS");
        cfg.platformEntryFeePpm = _u32(vm.envUint("PLATFORM_ENTRY_FEE_PPM"), "PLATFORM_ENTRY_FEE_PPM");
        cfg.builder = vm.envAddress("BUILDER");
        uint256 rate = vm.envUint("BUILDER_MAX_FEE_RATE");
        require(rate <= type(uint64).max, "BUILDER_MAX_FEE_RATE too large");
        cfg.builderMaxFeeRate = uint64(rate);
        cfg.feeRouter = vm.envOr("FEE_ROUTER", address(0));
        cfg.accountFactory = vm.envOr("ACCOUNT_FACTORY", address(0));
        cfg.referralRouter = vm.envOr("REFERRAL_ROUTER", address(0));
        cfg.profileRegistry = vm.envOr("PROFILE_REGISTRY", address(0));
        cfg.platformTradeFeeBps = _u16(vm.envUint("PLATFORM_TRADE_FEE_BPS"), "PLATFORM_TRADE_FEE_BPS");
        cfg.referralShares = ReferralShares({
            creationBps: _u16(vm.envUint("REFERRAL_CREATION_SHARE_BPS"), "REFERRAL_CREATION_SHARE_BPS"),
            entryBps: _u16(vm.envUint("REFERRAL_ENTRY_SHARE_BPS"), "REFERRAL_ENTRY_SHARE_BPS"),
            perfBps: _u16(vm.envUint("REFERRAL_PERF_SHARE_BPS"), "REFERRAL_PERF_SHARE_BPS"),
            tradeBps: _u16(vm.envUint("REFERRAL_TRADE_SHARE_BPS"), "REFERRAL_TRADE_SHARE_BPS")
        });
        if (cfg.referralRouter == address(0)) {
            cfg.referralDuration = _u32(vm.envUint("REFERRAL_DURATION_DAYS") * 1 days, "REFERRAL_DURATION_DAYS");
            cfg.refereeDiscount = _u32(vm.envUint("REFEREE_DISCOUNT_DAYS") * 1 days, "REFEREE_DISCOUNT_DAYS");
        }
    }

    function _checkConfig(Config memory cfg) internal view {
        require(cfg.owner != address(0), "OWNER is zero");
        require(
            cfg.builderMaxFeeRate <= 100, // VaultFactory.MAX_BUILDER_FEE_RATE
            "BUILDER_MAX_FEE_RATE above MAX_BUILDER_FEE_RATE (100 = 0.1%)"
        );
        if (cfg.builder != address(0)) require(cfg.builderMaxFeeRate > 0, "BUILDER set with BUILDER_MAX_FEE_RATE 0");
        require(cfg.platformEntryFeePpm <= 10_000, "PLATFORM_ENTRY_FEE_PPM above MAX_PLATFORM_ENTRY_FEE_PPM (1%)");
        require(cfg.platformTradeFeeBps <= 10, "PLATFORM_TRADE_FEE_BPS above MAX_PLATFORM_TRADE_FEE_BPS (10 = 0.1%)");
        require(
            cfg.referralShares.creationBps <= 10_000 && cfg.referralShares.entryBps <= 10_000
                && cfg.referralShares.perfBps <= 10_000,
            "REFERRAL_*_SHARE_BPS above MAX_REFERRAL_SHARE_BPS (10000 = 100%)"
        );
        require(
            cfg.referralShares.tradeBps <= 5000,
            "REFERRAL_TRADE_SHARE_BPS above MAX_REFERRAL_TRADE_SHARE_BPS (5000 = 50%)"
        );

        if (block.chainid == MAINNET) {
            require(
                cfg.builder != address(0) || vm.envOr("ALLOW_NO_BUILDER", false),
                "mainnet: BUILDER is 0x0 (fees off). Set the platform's builder, or ALLOW_NO_BUILDER=true on purpose"
            );
            require(
                cfg.owner.code.length > 0 || vm.envOr("ALLOW_EOA_OWNER", false),
                "mainnet: OWNER has no code (not a Safe). ALLOW_EOA_OWNER=true only for a rehearsal"
            );
            require(
                vm.envExists("FEE_ROUTER") && vm.envExists("ACCOUNT_FACTORY") && vm.envExists("REFERRAL_ROUTER")
                    && vm.envExists("PROFILE_REGISTRY"),
                "mainnet: set FEE_ROUTER, ACCOUNT_FACTORY, REFERRAL_ROUTER and PROFILE_REGISTRY (existing address to reuse, or 0x0 for new)"
            );
            require(vm.envExists("ALLOWLIST"), "mainnet: set ALLOWLIST (script/allowlist/mainnet.json)");
        }

        // A reused contract keeps its owner: read it (the first platform's contracts are owned by another Safe than
        // the one a later factory may get). It must be a contract on mainnet, as OWNER must.
        cfg.feeRouterOwner = _reusedOwner(cfg, "FEE_ROUTER", cfg.feeRouter);
        cfg.referralRouterOwner = _reusedOwner(cfg, "REFERRAL_ROUTER", cfg.referralRouter);
        cfg.accountFactoryOwner = _reusedOwner(cfg, "ACCOUNT_FACTORY", cfg.accountFactory);
        cfg.profileRegistryOwner = _reusedOwner(cfg, "PROFILE_REGISTRY", cfg.profileRegistry);
        if (cfg.accountFactory != address(0) && cfg.feeRouter != address(0)) {
            require(
                VaultAccountFactory(payable(cfg.accountFactory)).feeRouter() == cfg.feeRouter,
                "ACCOUNT_FACTORY pays another FeeRouter"
            );
        }
    }

    /// @dev The owner of the reused contract `target` named by `name` (OWNER when none is reused): read on-chain with
    ///      `owner()`, which every reusable contract has (Ownable). Stops when the contract has no code, or, on mainnet,
    ///      when its owner has none (not a Safe) unless ALLOW_EOA_OWNER=true. Prints an owner other than OWNER: the
    ///      deploy sends that contract no call, but whoever runs it should know who holds it.
    function _reusedOwner(Config memory cfg, string memory name, address target) internal view returns (address) {
        if (target == address(0)) return cfg.owner;
        require(target.code.length > 0, string.concat(name, " has no code on this chain"));
        (bool ok, bytes memory data) = target.staticcall(abi.encodeWithSignature("owner()"));
        require(ok && data.length == 32, string.concat(name, " has no owner() to read"));
        address owner = abi.decode(data, (address));
        require(owner != address(0), string.concat(name, " has no owner (renounced)"));
        if (block.chainid == MAINNET) {
            require(
                owner.code.length > 0 || vm.envOr("ALLOW_EOA_OWNER", false),
                string.concat(
                    "mainnet: ",
                    name,
                    " is owned by ",
                    vm.toString(owner),
                    ", which has no code (not a Safe). Check it with `cast call ",
                    vm.toString(target),
                    " \"owner()(address)\" --rpc-url hyperliquid`; ALLOW_EOA_OWNER=true only for a rehearsal"
                )
            );
        }
        if (owner != cfg.owner) {
            console.log(string.concat(name, " is owned by another address than OWNER (kept as is):"), owner);
        }
        return owner;
    }

    /*////// Deploy //////*/

    /// @dev Order kept from the earlier script when the optional contracts are new (local chains' addresses depend on
    ///      it): FeeRouter, OpenVaultOps, OpenVaultQueue, OpenVaultStop, OpenVaultHolders, ReferralRouter, OpenVault,
    ///      VaultFactory, VaultAccount, VaultAccountFactory, VaultProfileRegistry. Forge deploys the linked libraries
    ///      before all of them.
    function _deploy(Config memory cfg) internal returns (Deployed memory d) {
        d.newFeeRouter = cfg.feeRouter == address(0);
        d.newAccountFactory = cfg.accountFactory == address(0);
        d.newReferralRouter = cfg.referralRouter == address(0);
        d.newProfileRegistry = cfg.profileRegistry == address(0);
        uint16 accountEntryFeeBps;
        if (d.newAccountFactory) {
            accountEntryFeeBps = _u16(vm.envUint("ACCOUNT_ENTRY_FEE_BPS"), "ACCOUNT_ENTRY_FEE_BPS");
        }
        d.startBlock = block.number;

        vm.startBroadcast();
        d.feeRouter = d.newFeeRouter ? new FeeRouter(cfg.owner) : FeeRouter(payable(cfg.feeRouter));
        d.ops = new OpenVaultOps();
        d.queue = new OpenVaultQueue();
        d.stop = new OpenVaultStop();
        d.holders = new OpenVaultHolders();
        d.referralRouter = d.newReferralRouter
            ? new ReferralRouter(cfg.owner, cfg.referralDuration, cfg.refereeDiscount)
            : ReferralRouter(payable(cfg.referralRouter));
        d.implementation = new OpenVault(address(d.ops), address(d.queue), address(d.stop), address(d.holders));
        d.factory = new VaultFactory(
            address(d.implementation),
            cfg.owner,
            payable(address(d.feeRouter)),
            cfg.creationFee,
            cfg.minCoreGas,
            cfg.platformFeeShareBps,
            cfg.platformEntryFeePpm,
            cfg.builder,
            cfg.builderMaxFeeRate,
            address(d.referralRouter),
            cfg.referralShares,
            cfg.platformTradeFeeBps
        );
        if (d.newAccountFactory) {
            d.accountImplementation = address(new VaultAccount());
            d.accountFactory =
                new VaultAccountFactory(d.accountImplementation, cfg.owner, address(d.feeRouter), accountEntryFeeBps);
        } else {
            d.accountFactory = VaultAccountFactory(payable(cfg.accountFactory));
            d.accountImplementation = d.accountFactory.implementation();
        }
        d.profileRegistry =
            d.newProfileRegistry ? new VaultProfileRegistry(cfg.owner) : VaultProfileRegistry(cfg.profileRegistry);
        // The router must allow the factory before anyone creates a vault, and the registry must allow the factories
        // and name the legacy stores before a leader writes or a profile is imported. The broadcaster can do it only
        // when it is the contract's owner (a local chain); otherwise that owner's Safe does (its batch). A reused
        // registry gets only what it lacks.
        (, address broadcaster,) = vm.readCallers();
        if (broadcaster == cfg.referralRouterOwner && !d.referralRouter.isFactory(address(d.factory))) {
            d.referralRouter.setFactory(address(d.factory), true);
        }
        if (broadcaster == cfg.profileRegistryOwner) {
            (address[] memory allowed, address[] memory legacies) = _registryTargets(d);
            for (uint256 i; i < allowed.length; i++) {
                if (!d.profileRegistry.isFactory(allowed[i])) d.profileRegistry.setFactory(allowed[i], true);
            }
            for (uint256 i; i < legacies.length; i++) {
                if (!d.profileRegistry.isLegacy(legacies[i])) d.profileRegistry.setLegacy(legacies[i], true);
            }
        }
        vm.stopBroadcast();
    }

    /// @dev What the VaultProfileRegistry must allow: the new factory and every OLD_FACTORY (their vaults keep a
    ///      profile), and the LEGACY_PROFILES stores the import reads, each checked to be bound to one of those
    ///      factories (so a profile can only come from a store of this platform). Each address once: a repeated
    ///      entry of either list is left out.
    function _registryTargets(Deployed memory d)
        internal
        view
        returns (address[] memory allowed, address[] memory legacies)
    {
        address[] memory olds = _addresses("OLD_FACTORY");
        allowed = new address[](olds.length + 1);
        allowed[0] = address(d.factory);
        for (uint256 i; i < olds.length; i++) {
            allowed[i + 1] = olds[i];
        }
        allowed = _unique(allowed);
        legacies = _unique(_addresses("LEGACY_PROFILES"));
        for (uint256 i; i < legacies.length; i++) {
            require(legacies[i].code.length > 0, "LEGACY_PROFILES has no code");
            address bound = address(VaultProfiles(legacies[i]).factory());
            bool known;
            for (uint256 j; j < olds.length; j++) {
                known = known || olds[j] == bound;
            }
            require(known, "LEGACY_PROFILES store is not bound to an OLD_FACTORY");
        }
    }

    /// @dev `list` without its repeated entries, first occurrences in their order.
    function _unique(address[] memory list) internal pure returns (address[] memory out) {
        out = new address[](list.length);
        uint256 n;
        for (uint256 i; i < list.length; i++) {
            bool seen;
            for (uint256 j; j < n; j++) {
                seen = seen || out[j] == list[i];
            }
            if (!seen) out[n++] = list[i];
        }
        assembly {
            mstore(out, n)
        }
    }

    /// @dev An optional list of addresses in the environment: one, several separated by commas, or none.
    function _addresses(string memory name) internal view returns (address[] memory) {
        return vm.envOr(name, ",", new address[](0));
    }

    /// @dev Reads back what was wired; a mismatch stops the script before anything is written.
    function _checkDeployed(Config memory cfg, Deployed memory d) internal view {
        VaultFactory f = d.factory;
        require(f.owner() == cfg.owner && f.pendingOwner() == address(0), "factory owner");
        require(f.feeRouter() == address(d.feeRouter), "factory feeRouter");
        require(f.implementation() == address(d.implementation), "factory implementation");
        require(f.builder() == cfg.builder && f.builderMaxFeeRate() == cfg.builderMaxFeeRate, "factory builder");
        require(f.creationFee() == cfg.creationFee && f.minCoreGas() == cfg.minCoreGas, "factory fees");
        require(
            f.platformFeeShareBps() == cfg.platformFeeShareBps && f.platformEntryFeePpm() == cfg.platformEntryFeePpm,
            "factory platform fees"
        );
        (uint16 creationBps, uint16 entryBps, uint16 perfBps, uint16 tradeBps) = f.referralShares();
        require(
            f.referralRouter() == address(d.referralRouter) && creationBps == cfg.referralShares.creationBps
                && entryBps == cfg.referralShares.entryBps && perfBps == cfg.referralShares.perfBps
                && tradeBps == cfg.referralShares.tradeBps,
            "factory referrals"
        );
        require(d.referralRouter.owner() == cfg.referralRouterOwner, "ReferralRouter owner");
        if (d.newReferralRouter) {
            require(
                d.referralRouter.referralDuration() == cfg.referralDuration
                    && d.referralRouter.refereeDiscount() == cfg.refereeDiscount,
                "ReferralRouter terms"
            );
        }
        require(!f.creationPaused(), "factory paused");
        PlatformTunables memory t = f.tunables();
        require(
            t.minWithdrawal == 10e6 && t.takerFeeBps == 5 && t.maxTraderTtl == 180 days && t.coreCreditBlocks == 10
                && t.platformTradeFeeBps == cfg.platformTradeFeeBps && t.closeBps == 30,
            "factory tunables are not the defaults"
        );
        require(
            d.implementation.OPS() == address(d.ops) && d.implementation.QUEUE() == address(d.queue)
                && d.implementation.STOP() == address(d.stop) && d.implementation.HOLDERS() == address(d.holders),
            "implementation modules"
        );
        require(d.profileRegistry.owner() == cfg.profileRegistryOwner, "VaultProfileRegistry owner");
        if (d.newProfileRegistry) {
            require(d.profileRegistry.pendingOwner() == address(0), "VaultProfileRegistry owner");
        }
        require(d.feeRouter.owner() == cfg.feeRouterOwner, "FeeRouter owner");
        require(d.accountFactory.owner() == cfg.accountFactoryOwner, "VaultAccountFactory owner");
    }

    /*////// Outputs //////*/

    function _writeDeployment(string memory dir, Config memory cfg, Deployed memory d) internal {
        string memory root = string.concat(vm.projectRoot(), "/", dir);
        string memory chain = vm.toString(block.chainid);
        string memory path = string.concat(root, "/", chain, ".json");
        vm.createDir(root, true);

        // Keep the replaced deployment of this chain (the site's old factory stays readable from it).
        if (vm.isFile(path)) {
            string memory old = vm.readFile(path);
            if (vm.parseJsonAddress(old, ".factory") != address(d.factory)) {
                vm.createDir(string.concat(root, "/previous"), true);
                string memory kept = string.concat(
                    root, "/previous/", chain, "-", vm.toString(vm.parseJsonUint(old, ".startBlock")), ".json"
                );
                vm.copyFile(path, kept);
                console.log("Previous deployment kept in", kept);
            }
        }

        // The site's file: only the keys web/scripts/sync-contracts.mjs types (a new key breaks the web build).
        string memory key = "deployment";
        vm.serializeUint(key, "chainId", block.chainid);
        vm.serializeUint(key, "startBlock", d.startBlock);
        vm.serializeAddress(key, "feeRouter", address(d.feeRouter));
        vm.serializeAddress(key, "implementation", address(d.implementation));
        vm.serializeAddress(key, "accountFactory", address(d.accountFactory));
        vm.serializeAddress(key, "profileRegistry", address(d.profileRegistry));
        vm.serializeAddress(key, "referralRouter", address(d.referralRouter));
        string memory json = vm.serializeAddress(key, "factory", address(d.factory));
        vm.writeJson(json, path);
        console.log("Written to", path);

        // Everything else, for verification and the runbook (a sub-folder: the site does not read it).
        string memory detailKey = "detail";
        vm.serializeUint(detailKey, "chainId", block.chainid);
        vm.serializeUint(detailKey, "startBlock", d.startBlock);
        vm.serializeAddress(detailKey, "owner", cfg.owner);
        vm.serializeAddress(detailKey, "factory", address(d.factory));
        vm.serializeAddress(detailKey, "implementation", address(d.implementation));
        vm.serializeAddress(detailKey, "openVaultOps", address(d.ops));
        vm.serializeAddress(detailKey, "openVaultQueue", address(d.queue));
        vm.serializeAddress(detailKey, "openVaultStop", address(d.stop));
        vm.serializeAddress(detailKey, "openVaultHolders", address(d.holders));
        vm.serializeAddress(detailKey, "referralRouter", address(d.referralRouter));
        vm.serializeBool(detailKey, "referralRouterReused", !d.newReferralRouter);
        vm.serializeAddress(detailKey, "profileRegistry", address(d.profileRegistry));
        vm.serializeBool(detailKey, "profileRegistryReused", !d.newProfileRegistry);
        vm.serializeAddress(detailKey, "profileRegistryOwner", cfg.profileRegistryOwner);
        vm.serializeAddress(detailKey, "referralRouterOwner", cfg.referralRouterOwner);
        vm.serializeAddress(detailKey, "feeRouter", address(d.feeRouter));
        vm.serializeBool(detailKey, "feeRouterReused", !d.newFeeRouter);
        vm.serializeAddress(detailKey, "feeRouterOwner", cfg.feeRouterOwner);
        vm.serializeAddress(detailKey, "accountFactory", address(d.accountFactory));
        vm.serializeAddress(detailKey, "accountImplementation", d.accountImplementation);
        vm.serializeBool(detailKey, "accountFactoryReused", !d.newAccountFactory);
        vm.serializeAddress(detailKey, "accountFactoryOwner", cfg.accountFactoryOwner);
        vm.serializeAddress(detailKey, "builder", cfg.builder);
        vm.serializeUint(detailKey, "builderMaxFeeRate", cfg.builderMaxFeeRate);
        vm.serializeUint(detailKey, "creationFee", cfg.creationFee);
        vm.serializeUint(detailKey, "minCoreGas", cfg.minCoreGas);
        vm.serializeUint(detailKey, "platformFeeShareBps", cfg.platformFeeShareBps);
        vm.serializeUint(detailKey, "referralCreationShareBps", cfg.referralShares.creationBps);
        vm.serializeUint(detailKey, "referralEntryShareBps", cfg.referralShares.entryBps);
        vm.serializeUint(detailKey, "referralPerfShareBps", cfg.referralShares.perfBps);
        vm.serializeUint(detailKey, "referralTradeShareBps", cfg.referralShares.tradeBps);
        vm.serializeUint(detailKey, "referralDuration", d.referralRouter.referralDuration());
        vm.serializeUint(detailKey, "refereeDiscount", d.referralRouter.refereeDiscount());
        vm.serializeUint(detailKey, "platformTradeFeeBps", cfg.platformTradeFeeBps);
        string memory detail = vm.serializeUint(detailKey, "platformEntryFeePpm", cfg.platformEntryFeePpm);
        vm.createDir(string.concat(root, "/detail"), true);
        string memory detailPath = string.concat(root, "/detail/", chain, ".json");
        vm.writeJson(detail, detailPath);
        console.log("Detail (libraries: broadcast/Deploy.s.sol/<chainId>/run-latest.json) in", detailPath);
    }

    function _writeBatches(string memory dir, Config memory cfg, Deployed memory d) internal {
        string memory chain = vm.toString(block.chainid);
        if (vm.envExists("ALLOWLIST")) {
            (string memory json, uint256 spots, uint256 dexes) =
                _allowlistBatch(block.chainid, cfg.owner, vm.toString(address(d.factory)), vm.envString("ALLOWLIST"));
            console.log("Safe batch, allowlist:", _write(dir, string.concat(chain, "-allowlist.json"), json));
            console.log("  setSpotMarket calls", spots);
            console.log("  setHip3Dex calls", dexes);
        }

        if (vm.envExists("POST_BUILDER")) {
            address builder = vm.envAddress("POST_BUILDER");
            uint256 rawRate = vm.envUint("POST_BUILDER_MAX_FEE_RATE");
            require(rawRate <= 100, "POST_BUILDER_MAX_FEE_RATE above MAX_BUILDER_FEE_RATE (100)");
            uint64 rate = uint64(rawRate);
            _tryAsOwner(cfg.owner, address(d.factory), abi.encodeCall(VaultFactory.setBuilder, (builder, rate)));
            _queue(
                cfg.owner,
                _tx(
                    vm.toString(address(d.factory)),
                    "setBuilder",
                    '[{"internalType":"address","name":"builder_","type":"address"},'
                    '{"internalType":"uint64","name":"maxFeeRate","type":"uint64"}]',
                    string.concat('{"builder_":"', vm.toString(builder), '","maxFeeRate":"', vm.toString(rate), '"}')
                ),
                string.concat("setBuilder(", vm.toString(builder), ", ", vm.toString(rate), "); ")
            );
        }

        PlatformTunables memory current = d.factory.tunables();
        PlatformTunables memory t = PlatformTunables({
            minWithdrawal: _u32(
                vm.envOr("TUNABLE_MIN_WITHDRAWAL", uint256(current.minWithdrawal)), "TUNABLE_MIN_WITHDRAWAL"
            ),
            takerFeeBps: _u16(vm.envOr("TUNABLE_TAKER_FEE_BPS", uint256(current.takerFeeBps)), "TUNABLE_TAKER_FEE_BPS"),
            maxTraderTtl: _u32(
                vm.envOr("TUNABLE_MAX_TRADER_TTL", uint256(current.maxTraderTtl)), "TUNABLE_MAX_TRADER_TTL"
            ),
            coreCreditBlocks: _u16(
                vm.envOr("TUNABLE_CORE_CREDIT_BLOCKS", uint256(current.coreCreditBlocks)), "TUNABLE_CORE_CREDIT_BLOCKS"
            ),
            platformTradeFeeBps: _u16(
                vm.envOr("TUNABLE_PLATFORM_TRADE_FEE_BPS", uint256(current.platformTradeFeeBps)),
                "TUNABLE_PLATFORM_TRADE_FEE_BPS"
            ),
            closeBps: _u16(vm.envOr("TUNABLE_CLOSE_BPS", uint256(current.closeBps)), "TUNABLE_CLOSE_BPS")
        });
        if (keccak256(abi.encode(t)) != keccak256(abi.encode(current))) {
            bytes memory call = abi.encodeCall(VaultFactory.setTunables, (t));
            _tryAsOwner(cfg.owner, address(d.factory), call);
            _queue(
                cfg.owner,
                _rawTx(address(d.factory), call),
                string.concat(
                    "setTunables(",
                    string.concat(vm.toString(t.minWithdrawal), ", ", vm.toString(t.takerFeeBps), ", "),
                    string.concat(vm.toString(t.maxTraderTtl), ", ", vm.toString(t.coreCreditBlocks), ", "),
                    string.concat(vm.toString(t.platformTradeFeeBps), "); ")
                )
            );
        }

        // The router's owner allows the new factory: OWNER for a new router, a reused router's own owner.
        if (!d.referralRouter.isFactory(address(d.factory))) {
            bytes memory call = abi.encodeCall(ReferralRouter.setFactory, (address(d.factory), true));
            _tryAsOwner(cfg.referralRouterOwner, address(d.referralRouter), call);
            _queue(
                cfg.referralRouterOwner,
                _rawTx(address(d.referralRouter), call),
                string.concat("ReferralRouter.setFactory(", vm.toString(address(d.factory)), ", true); ")
            );
        }

        // The registry's factories and legacy stores, those not yet set: a reused registry holds the earlier ones
        // already, and a broadcaster that owns the registry set them at deploy. Its owner's batch gets the rest.
        (address[] memory allowed, address[] memory legacies) = _registryTargets(d);
        for (uint256 i = 0; i < allowed.length; i++) {
            if (d.profileRegistry.isFactory(allowed[i])) continue;
            bytes memory call = abi.encodeCall(VaultProfileRegistry.setFactory, (allowed[i], true));
            _tryAsOwner(cfg.profileRegistryOwner, address(d.profileRegistry), call);
            _queue(
                cfg.profileRegistryOwner,
                _rawTx(address(d.profileRegistry), call),
                string.concat("VaultProfileRegistry.setFactory(", vm.toString(allowed[i]), ", true); ")
            );
        }
        for (uint256 i = 0; i < legacies.length; i++) {
            if (d.profileRegistry.isLegacy(legacies[i])) continue;
            bytes memory call = abi.encodeCall(VaultProfileRegistry.setLegacy, (legacies[i], true));
            _tryAsOwner(cfg.profileRegistryOwner, address(d.profileRegistry), call);
            _queue(
                cfg.profileRegistryOwner,
                _rawTx(address(d.profileRegistry), call),
                string.concat("VaultProfileRegistry.setLegacy(", vm.toString(legacies[i]), ", true); ")
            );
        }

        if (vm.envExists("OLD_FACTORY")) {
            // One address, or several separated by commas: every earlier factory still open gets paused, by its own
            // owner (read on-chain: the first mainnet factory is owned by another Safe than later ones), so the call
            // goes into that owner's batch. One that is paused already is skipped.
            address[] memory olds = _unique(vm.envAddress("OLD_FACTORY", ","));
            for (uint256 i = 0; i < olds.length; i++) {
                address old = olds[i];
                require(old != address(d.factory), "OLD_FACTORY is the new factory");
                if (block.chainid == MAINNET) require(old.code.length > 0, "OLD_FACTORY has no code");
                if (_readBool(old, "creationPaused()")) {
                    console.log("OLD_FACTORY already paused, nothing to send:", old);
                    continue;
                }
                address oldOwner = _ownerOrDefault(old, cfg.owner);
                _queue(
                    oldOwner,
                    _tx(
                        vm.toString(old),
                        "setCreationPaused",
                        '[{"internalType":"bool","name":"paused","type":"bool"}]',
                        '{"paused":"true"}'
                    ),
                    string.concat("old factory ", vm.toString(old), " setCreationPaused(true); ")
                );
            }
        }

        if (_batchOwners.length == 0) {
            console.log(
                "No owner calls after the deploy (builder set at deploy, default tunables, no OLD_FACTORY, the router and the registry set by the broadcaster)."
            );
            return;
        }
        for (uint256 i = 0; i < _batchOwners.length; i++) {
            address owner = _batchOwners[i];
            string memory file = owner == cfg.owner
                ? string.concat(chain, "-owner-calls.json")
                : string.concat(chain, "-owner-calls-", vm.toString(owner), ".json");
            string memory batch = _batch(
                block.chainid,
                owner,
                owner == cfg.owner
                    ? "OpenVaults: owner calls after the deploy"
                    : string.concat("OpenVaults: calls for the owner ", vm.toString(owner), " after the deploy"),
                _batchWhat[owner],
                _batchTxs[owner]
            );
            console.log(
                owner == cfg.owner ? "Safe batch, owner calls:" : "Safe batch, calls for another owner:",
                _write(dir, file, batch)
            );
            console.log("  owner", owner);
            console.log("  calls", _batchCount[owner]);
        }
    }

    /// @dev The owner calls after the deploy, grouped by the owner that must send them (one Safe batch each).
    address[] internal _batchOwners;
    mapping(address owner => string) internal _batchTxs;
    mapping(address owner => string) internal _batchWhat;
    mapping(address owner => uint256) internal _batchCount;

    /// @dev Adds one Transaction Builder entry to `owner`'s batch.
    function _queue(address owner, string memory entry, string memory what) internal {
        if (_batchCount[owner] == 0) _batchOwners.push(owner);
        _batchTxs[owner] = _append(_batchTxs[owner], entry);
        _batchWhat[owner] = string.concat(_batchWhat[owner], what);
        _batchCount[owner]++;
    }

    /// @dev `owner()` of `target`, or `fallback_` when it cannot be read (a stand-in without code on a rehearsal
    ///      chain), which the log says.
    function _ownerOrDefault(address target, address fallback_) internal view returns (address) {
        (bool ok, bytes memory data) = target.staticcall(abi.encodeWithSignature("owner()"));
        if (ok && data.length == 32) return abi.decode(data, (address));
        console.log("owner() of", target, "cannot be read; its calls go to OWNER's batch");
        return fallback_;
    }

    /// @dev A bool view of `target` by its signature, false when it cannot be read.
    function _readBool(address target, string memory sig) internal view returns (bool) {
        (bool ok, bytes memory data) = target.staticcall(abi.encodeWithSignature(sig));
        return ok && data.length == 32 && abi.decode(data, (bool));
    }

    /// @dev Runs `call` as the owner on a copy of the state and throws the copy away: a value the factory would refuse
    ///      stops the script here instead of failing in the Safe.
    function _tryAsOwner(address owner, address target, bytes memory call) internal {
        uint256 snapshot = vm.snapshotState();
        vm.prank(owner);
        (bool ok, bytes memory reason) = target.call(call);
        vm.revertToState(snapshot);
        if (!ok) {
            assembly {
                revert(add(reason, 32), mload(reason))
            }
        }
    }

    function _logVerify(Deployed memory d) internal pure {
        console.log("");
        console.log("Deployed (in order):");
        if (d.newFeeRouter) console.log("  FeeRouter            ", address(d.feeRouter));
        console.log("  OpenVaultOps         ", address(d.ops));
        console.log("  OpenVaultQueue       ", address(d.queue));
        console.log("  OpenVaultStop        ", address(d.stop));
        console.log("  OpenVaultHolders     ", address(d.holders));
        if (d.newReferralRouter) console.log("  ReferralRouter       ", address(d.referralRouter));
        console.log("  OpenVault (impl.)    ", address(d.implementation));
        console.log("  VaultFactory         ", address(d.factory));
        if (d.newAccountFactory) {
            console.log("  VaultAccount (impl.) ", d.accountImplementation);
            console.log("  VaultAccountFactory  ", address(d.accountFactory));
        }
        if (d.newProfileRegistry) console.log("  VaultProfileRegistry ", address(d.profileRegistry));
        if (!d.newFeeRouter) console.log("Reused FeeRouter      ", address(d.feeRouter));
        if (!d.newAccountFactory) console.log("Reused AccountFactory ", address(d.accountFactory));
        if (!d.newReferralRouter) console.log("Reused ReferralRouter ", address(d.referralRouter));
        if (!d.newProfileRegistry) console.log("Reused ProfileRegistry", address(d.profileRegistry));
        console.log("Libraries (deployed first by forge): see the `libraries` list of the broadcast file.");
    }

    function _u16(uint256 value, string memory name) internal pure returns (uint16) {
        require(value <= type(uint16).max, string.concat(name, " too large"));
        return uint16(value);
    }

    function _u32(uint256 value, string memory name) internal pure returns (uint32) {
        require(value <= type(uint32).max, string.concat(name, " too large"));
        return uint32(value);
    }
}
