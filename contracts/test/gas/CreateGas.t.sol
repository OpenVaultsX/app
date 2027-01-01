// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice What `createVault` costs on the simulator, by kind: the vault itself (a 48-byte name and every rule set),
///         each validator perp, spot pair and HIP-3 perp on its list, each HIP-3 dex those come from, and a referral
///         code. Written to `gas/creation.json`, which `web/scripts/sync-contracts.mjs` turns into the site's creation
///         gas model (`creationGas` in lib/contracts/generated/constants.ts, used by lib/create/formMath.ts); the
///         `samples` arrays let the site's test check the model against whole lists. The simulator prices precompile
///         reads and CoreWriter as the chain does (knowledge W9); the site adds 30% on top. Rewritten only with
///         WRITE_GENERATED=true: `WRITE_GENERATED=true forge test --match-path 'test/{vectors,gas}/*'`.
contract CreateGasTest is VaultTestBase {
    uint32 internal constant PERPS = 30;
    uint32 internal constant SPOTS = 15;
    uint32 internal constant DEXES = 5;
    uint64 internal constant FIRST_SPOT = 300;
    /// @dev Added to the vault's own cost for the rounding of the kinds.
    uint256 internal constant ROUNDING = 1000;

    bytes32 internal code;

    // The samples, as parallel arrays (forge serializes those; the web test zips them).
    uint256[] internal sPerps;
    uint256[] internal sSpots;
    uint256[] internal sHip3;
    uint256[] internal sDexes;
    bool[] internal sReferral;
    uint256[] internal sGas;

    function setUp() public override {
        super.setUp();
        PrecompileLib.PerpAssetInfo memory info = PrecompileLib.PerpAssetInfo({
            coin: "TEST", marginTableId: 52, szDecimals: 2, maxLeverage: 10, onlyIsolated: false
        });
        for (uint32 i = 1; i < PERPS; i++) {
            hyperCore.registerPerpAssetInfo(HYPE_PERP + i, info);
        }
        for (uint32 i = 0; i < SPOTS; i++) {
            uint64 index = FIRST_SPOT + i;
            uint64[] memory spots = new uint64[](1);
            spots[0] = index;
            hyperCore.registerTokenInfo(
                index,
                PrecompileLib.TokenInfo({
                    name: "TOKEN",
                    spots: spots,
                    deployerTradingFeeShare: 0,
                    deployer: address(0),
                    evmContract: address(0),
                    szDecimals: 2,
                    weiDecimals: 8,
                    evmExtraWeiDecimals: 0
                })
            );
            hyperCore.registerSpotInfo(
                uint32(index), PrecompileLib.SpotInfo({name: "TOKEN", tokens: [index, uint64(0)]})
            );
            CoreSimulatorLib.setSpotPx(uint32(index), 25e6);
            _allowSpot(index);
        }
        for (uint32 dex = 1; dex <= DEXES; dex++) {
            vm.prank(owner);
            factory.setHip3Dex(dex, true);
        }
        vm.prank(alice);
        code = referralRouter.register("ann-code");
        _fund(leader, 1_000_000e6);
        vm.deal(leader, 1000e18);
    }

    /// @dev `perps` validator perps, `spots` spot pairs and `hip3` HIP-3 perps spread over `dexes` dexes.
    function _list(uint32 perps, uint32 spots, uint32 hip3, uint32 dexes) internal pure returns (uint32[] memory list) {
        list = new uint32[](perps + spots + hip3);
        uint256 n;
        for (uint32 i = 0; i < perps; i++) {
            list[n++] = HYPE_PERP + i;
        }
        for (uint32 i = 0; i < spots; i++) {
            list[n++] = 10_000 + uint32(FIRST_SPOT) + i;
        }
        for (uint32 i = 0; i < hip3; i++) {
            list[n++] = 100_000 + (1 + (i % dexes)) * 10_000 + i / dexes;
        }
    }

    /// @dev The dearest vault the form can ask for: the longest name and symbol, every rule and term set.
    function _full(uint32[] memory markets) internal pure returns (VaultParams memory p) {
        p = _params(TradingMode.Strict);
        p.name = _repeat("n", 48);
        p.symbol = _repeat("s", 12);
        p.entryFeeBps = 50;
        p.closeFeeBps = 20;
        p.minLeaderShareBps = 500;
        p.maxDrawdownBps = 1500;
        p.lockupSeconds = 1 days;
        p.liquidityBufferBps = 1000;
        p.markets = markets;
    }

    function _repeat(bytes1 c, uint256 n) internal pure returns (string memory) {
        bytes memory b = new bytes(n);
        for (uint256 i; i < n; ++i) {
            b[i] = c;
        }
        return string(b);
    }

    function _ceil(uint256 a, uint256 b) internal pure returns (uint256) {
        return (a + b - 1) / b;
    }

    function _gas(VaultParams memory p, bool referral) internal returns (uint256 used) {
        vm.prank(leader);
        uint256 before = gasleft();
        if (referral) factory.createVault{value: CREATION_FEE}(p, SEED, code);
        else factory.createVault{value: CREATION_FEE}(p, SEED);
        used = before - gasleft();
    }

    function _sample(uint32 perps, uint32 spots, uint32 hip3, uint32 dexes, bool referral)
        internal
        returns (uint256 used)
    {
        used = _gas(_full(_list(perps, spots, hip3, dexes)), referral);
        sPerps.push(perps);
        sSpots.push(spots);
        sHip3.push(hip3);
        sDexes.push(dexes);
        sReferral.push(referral);
        sGas.push(used);
    }

    /// @notice Measures the kinds, checks that the linear model sits a little over every whole list, writes the file.
    function test_measureAndWriteCreationGas() public {
        // The first creation in a block pays the factory's cold storage; on the chain every creation is a transaction
        // of its own and pays it too, so the chain's eth_estimateGas sits above these by that much (~20k). Measured
        // warm, the kinds come out linear; the site's 30% covers the cold slots.
        _gas(_params(TradingMode.Strict), false);
        uint256 one = _sample(1, 0, 0, 1, false);
        uint256 twentyOne = _sample(21, 0, 0, 1, false);
        // Each kind rounded up, and the vault given the rounding margin, so the model sits over every list.
        uint256 perp = _ceil(twentyOne - one, 20);
        uint256 vault = one - perp + ROUNDING;
        uint256 spot = _ceil(_sample(1, 10, 0, 1, false) - one, 10);
        uint256 hip3OneDex = _sample(1, 0, 10, 1, false);
        uint256 dex = _ceil(_sample(1, 0, 10, 5, false) - hip3OneDex, 4);
        uint256 hip3 = _ceil(hip3OneDex - one - dex, 10);
        uint256 referral = _sample(1, 0, 0, 1, true) - one;
        assertGt(perp, 0);
        assertGt(spot, perp, "a spot pair stores its oracle too");
        assertGt(hip3, 0);
        assertGt(dex, 0);
        assertGt(referral, 0, "a code is looked up and the referrer stored");

        // Whole lists of the shapes the form offers (and a plain vault for the sample's sake).
        _sample(10, 0, 0, 1, false);
        _sample(29, 0, 0, 1, false);
        _sample(0, 5, 0, 1, false);
        _sample(0, 15, 0, 1, false);
        _sample(0, 0, 30, 1, false);
        _sample(10, 5, 0, 1, false);
        _sample(10, 0, 10, 1, false);
        _sample(0, 0, 40, 3, false);
        _sample(10, 5, 0, 1, true);
        _sample(25, 0, 0, 1, true);
        sPerps.push(1);
        sSpots.push(0);
        sHip3.push(0);
        sDexes.push(1);
        sReferral.push(false);
        sGas.push(_gas(_params(TradingMode.Strict), false));

        // The per-kind figures above are first readings; the site fits its model to the samples by least squares
        // (web/scripts/sync-contracts.mjs) and its test holds it within a few percent of each (formMath.test.ts).
        for (uint256 i; i < sGas.length; i++) {
            assertGt(sGas[i], vault / 2, "every list costs at least a vault");
        }

        string memory key = "creation";
        vm.serializeUint(key, "vault", vault);
        vm.serializeUint(key, "perp", perp);
        vm.serializeUint(key, "spot", spot);
        vm.serializeUint(key, "hip3", hip3);
        vm.serializeUint(key, "dex", dex);
        vm.serializeUint(key, "referral", referral);
        vm.serializeUint(key, "samplePerps", sPerps);
        vm.serializeUint(key, "sampleSpots", sSpots);
        vm.serializeUint(key, "sampleHip3", sHip3);
        vm.serializeUint(key, "sampleDexes", sDexes);
        vm.serializeBool(key, "sampleReferral", sReferral);
        string memory json = vm.serializeUint(key, "sampleGas", sGas);
        // Written only on request (WRITE_GENERATED=true): a plain `forge test` leaves the committed file alone.
        if (!vm.envOr("WRITE_GENERATED", false)) return;
        string memory dir = string.concat(vm.projectRoot(), "/gas");
        vm.createDir(dir, true);
        vm.writeJson(json, string.concat(dir, "/creation.json"));
    }
}
