// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {VmSafe} from "forge-std/Vm.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 9 check of R7-3's growth rotation (strict mode), the mirror image of R7-3's scenario: the FIRST
///         asset is the one whose grown slice fills, the two behind it never fill. Before R7-3 the shortfall was paid
///         in round 3 (growth always from the top); with the rotation rounds 3 and 4 start past the fillable asset and
///         grow only unfillable slices, so payment comes in round 5 (n + 2). Bounded by n rounds, not a stall; the
///         test records the cost of the rotation so it is a known trade-off, not a surprise.
contract R9_RotationMirrorTest is VaultTestBase {
    uint32 internal constant PERPS = 3;
    uint64 internal constant ORACLE_RAW = 250_000;
    uint64 internal constant MARK_RAW = 240_000;

    OpenVault internal vault;
    uint32[] internal perps;

    function setUp() public override {
        super.setUp();
        PrecompileLib.PerpAssetInfo memory info = PrecompileLib.PerpAssetInfo({
            coin: "TEST", marginTableId: 52, szDecimals: 2, maxLeverage: 10, onlyIsolated: false
        });
        for (uint32 i = 0; i < PERPS; i++) {
            uint32 perp = HYPE_PERP + i;
            if (i > 0) hyperCore.registerPerpAssetInfo(perp, info);
            perps.push(perp);
        }
        VaultParams memory params = _params(TradingMode.Strict);
        params.markets = perps;
        params.performanceFeeBps = 0;
        vault = _createVault(params);
        _deposit(vault, alice, 1000e6);
        for (uint32 i = 0; i < PERPS; i++) {
            _openLong(vault, perps[i], ORACLE_RAW, 26e8, 40e8);
        }
        for (uint32 i = 0; i < PERPS; i++) {
            CoreSimulatorLib.setMarkPx(perps[i], MARK_RAW);
        }
        CoreSimulatorLib.forcePerpBalance(address(vault), 900e6);
        _nextBlocks(_creditBlocks() + 1);
    }

    event PositionsReduced(uint256 indexed id, address indexed caller, uint256 closedNotional, uint32 round);

    function _rounds(uint256 id, uint256 most) internal returns (uint256) {
        for (uint256 i = 1; i <= most; i++) {
            vm.recordLogs();
            vm.prank(keeper);
            try vault.processWithdrawal(id, new uint32[](0)) {} catch {}
            VmSafe.Log[] memory logs = vm.getRecordedLogs();
            for (uint256 j = 0; j < logs.length; j++) {
                if (logs[j].topics[0] != PositionsReduced.selector) continue;
                (uint256 notional, uint32 r) = abi.decode(logs[j].data, (uint256, uint32));
                emit log_named_uint(string.concat("round ", vm.toString(r), " sent"), notional);
            }
            emit log_named_int("perps[0] szi", PrecompileLib.position(address(vault), perps[0]).szi);
            _nextBlocks(_creditBlocks() + 1);
            vm.warp(block.timestamp + _retryDelay());
            if (_paid(vault, id)) return i;
        }
        return 0;
    }

    function test_fillableFirstAsset_unfillableBehind_paidAfterTheRotationComesRound() public {
        uint64 free = PrecompileLib.withdrawable(address(vault));
        (, uint256 price) = vault.quotePrices();
        // A shortfall of about one and a half minimums (the strict hold-back for the closes is taken off what is
        // owed, so the amount over the free USDC is found by trial): round 2 grows two slices from the top.
        uint256 id;
        uint256 shortfall;
        uint256 snapshot = vm.snapshotState();
        for (uint256 over = 5e6; over < 120e6; over += 0.5e6) {
            uint256 shares = Math.mulDiv(uint256(free) + over, vault.PRICE_SCALE(), price);
            vm.prank(alice);
            id = vault.withdraw(shares, 0, new uint32[](0));
            uint256 owed = _owed(vault, id);
            if (owed > free && owed - free >= 13e6 && owed - free <= 16e6) {
                shortfall = owed - free;
                break;
            }
            vm.revertToState(snapshot);
        }
        require(shortfall != 0, "no fitting shortfall");
        _nextBlocks(2);
        emit log_named_uint("shortfall (6 dec)", shortfall);
        // Round 1's closes rested. Now the first perp's oracle comes down to its mark: its sells (banded under the
        // higher of the two) cross the book from here on; the NAV (positions at the mark) does not move.
        _mockOraclePx(perps[0], MARK_RAW);
        emit log_named_uint("perps[0] oracle raw", PrecompileLib.oraclePx(perps[0]));
        emit log_named_uint("perps[0] mark raw", PrecompileLib.markPx(perps[0]));
        for (uint32 i = 0; i < PERPS; i++) {
            assertEq(PrecompileLib.position(address(vault), perps[i]).szi, 4000, "round 1 rested");
        }
        uint256 rounds = _rounds(id, 24);
        emit log_named_uint("process calls until paid", rounds);
        emit log_named_uint("final round", _round(vault, id));
        assertGt(rounds, 0, "paid in the end");
        // Rounds 2-4: the natural slices are over the minimum and perps[0]'s fill (a third of each round's need;
        // at 5x a close frees a fifth of its notional as margin). From round 5 on the slices are under the minimum
        // and one is grown per round: round 5 (index 0) fills, rounds 6 and 7 (indexes 1, 2) rest, round 8 fills...
        // Two of every three retry rounds are spent on the unfillable assets. Bounded, not a stall.
        assertGe(
            _round(vault, id), 11, "the rotation costs n - 1 rounds per grown fill when only the first asset fills"
        );
        assertEq(PrecompileLib.position(address(vault), perps[1]).szi, 4000, "nothing of the second perp filled");
        assertEq(PrecompileLib.position(address(vault), perps[2]).szi, 4000, "nothing of the third perp filled");
    }
}
