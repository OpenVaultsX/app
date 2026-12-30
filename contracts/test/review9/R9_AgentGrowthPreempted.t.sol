// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {VmSafe} from "forge-std/Vm.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 9 (R9-1, Low), kept as a regression test: with R7-2's cross-call bound (`_roundSent`) the FIRST
///         caller of an Agent-mode retry round decided which market's under-minimum slice was grown. A griefer who
///         listed an unfillable market first in every round covered the round's `need` with a send that never filled,
///         and the withdrawer's own call, listing the market that would fill, grew nothing (`_left(need, sent) == 0`):
///         the withdrawal stayed unpaid round after round until the overdue stop (WITHDRAWAL_GRACE) closed the whole
///         vault. Before R7-2 the withdrawer's call was bounded by its own sends alone and paid; before R6-2 every
///         slice was grown. In strict mode R7-3's rotation covers this; in Agent mode the caller orders the markets.
///         Fix: the withdrawal's owner's own call reads the round's earlier sends as 0 (`_closeListed`), so a
///         griefer's send never uses up the owner's growth; other callers' bound is unchanged. `test_fixed_R9_1_…`
///         fails on the code before the fix (never paid, perps[0] never grown) and passes after.
contract R9_AgentGrowthPreemptedTest is VaultTestBase {
    uint32 internal constant PERPS = 3;
    uint64 internal constant ORACLE_RAW = 250_000;
    uint64 internal constant MARK_RAW = 240_000;

    OpenVault internal vault;
    uint32[] internal perps;
    address internal griefer = makeAddr("griefer");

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
        VaultParams memory params = _params(TradingMode.Agent);
        params.performanceFeeBps = 0;
        vault = _createVault(params);
        _deposit(vault, alice, 1000e6);
        for (uint32 i = 0; i < PERPS; i++) {
            _openLong(vault, perps[i], ORACLE_RAW, 26e8, 40e8);
        }
        // Every mark 4% under its oracle: no close fills at any band up to the cap.
        for (uint32 i = 0; i < PERPS; i++) {
            CoreSimulatorLib.setMarkPx(perps[i], MARK_RAW);
        }
        CoreSimulatorLib.forcePerpBalance(address(vault), 900e6);
        _nextBlocks(_creditBlocks() + 1);
    }

    function _withdrawSmallShortfall() internal returns (uint256 id) {
        uint64 withdrawable = PrecompileLib.withdrawable(address(vault));
        (, uint256 price) = vault.quotePrices();
        uint256 shares = Math.mulDiv(uint256(withdrawable) + 5e6, vault.PRICE_SCALE(), price);
        vm.prank(alice);
        id = vault.withdraw(shares, 0, perps);
        _nextBlocks(2);
        assertFalse(_paid(vault, id));
        uint256 shortfall = _owed(vault, id) - withdrawable;
        emit log_named_uint("shortfall (6 dec)", shortfall);
        assertLt(shortfall, 9e6, "under one minimum, buffer included");
        // From here on perps[0]'s oracle sits at its mark: its closes cross the book. perps[1], perps[2] still rest.
        _mockOraclePx(perps[0], MARK_RAW);
    }

    event PositionsReduced(uint256 indexed id, address indexed caller, uint256 closedNotional, uint32 round);

    /// @dev One retry round per iteration: `first` lists first, then alice (the withdrawer) lists every market.
    function _drive(uint256 id, uint256 rounds, uint32[] memory first) internal returns (uint256 paidAt) {
        for (uint256 i = 1; i <= rounds; i++) {
            vm.warp(block.timestamp + _retryDelay());
            _nextBlocks(_creditBlocks() + 1);
            if (first.length > 0) {
                vm.prank(griefer);
                try vault.closeFor(id, first) {} catch {}
            }
            vm.recordLogs();
            vm.prank(alice);
            try vault.closeFor(id, perps) {} catch {}
            VmSafe.Log[] memory logs = vm.getRecordedLogs();
            for (uint256 j = 0; j < logs.length; j++) {
                if (logs[j].topics[0] != PositionsReduced.selector) continue;
                (uint256 notional, uint32 r) = abi.decode(logs[j].data, (uint256, uint32));
                emit log_named_uint(string.concat("alice's call, round ", vm.toString(r), " sent"), notional);
            }
            _nextBlocks(2);
            // The free USDC the closes made is asked for and, a block later, paid (closeFor only closes).
            vm.prank(alice);
            vault.processWithdrawal(id, new uint32[](0));
            _nextBlocks(2);
            vm.prank(alice);
            vault.processWithdrawal(id, new uint32[](0));
            emit log_named_int("perps[0] szi", PrecompileLib.position(address(vault), perps[0]).szi);
            if (_paid(vault, id)) return i;
        }
        return 0;
    }

    function test_control_withdrawerListsFirst_paidInAFewRounds() public {
        uint256 id = _withdrawSmallShortfall();
        uint256 at = _drive(id, 12, new uint32[](0));
        emit log_named_uint("paid after retry rounds", at);
        emit log_named_int("perps[0] szi", PrecompileLib.position(address(vault), perps[0]).szi);
        assertGt(at, 0, "paid: the withdrawer's list grows perps[0]'s slice, which fills");
    }

    function test_fixed_R9_1_grieferListsAnUnfillableMarketFirst_theOwnersOwnCallStillGrowsAndPays() public {
        uint256 id = _withdrawSmallShortfall();
        uint32[] memory bad = new uint32[](1);
        bad[0] = perps[1];
        uint256 at = _drive(id, 12, bad);
        emit log_named_uint("paid after retry rounds (0: never)", at);
        emit log_named_uint("round reached", _round(vault, id));
        emit log_named_int("perps[0] szi", PrecompileLib.position(address(vault), perps[0]).szi);
        emit log_named_int("perps[1] szi", PrecompileLib.position(address(vault), perps[1]).szi);
        assertGt(at, 0, "paid: the owner's own call ignores the griefer's send and grows perps[0]'s slice");
        assertLt(PrecompileLib.position(address(vault), perps[0]).szi, 4000, "perps[0] was grown and filled");
        assertLt(_round(vault, id), 12, "the rounds stopped");
    }

    /// @dev Another caller's bound is unchanged: a stranger listing every market after the griefer grows nothing
    ///      (the griefer's send covers the round's need), so the owner's exemption is the only change.
    function test_strangerListsAfterTheGriefer_isStillBoundByTheGriefersSend() public {
        uint256 id = _withdrawSmallShortfall();
        uint32[] memory bad = new uint32[](1);
        bad[0] = perps[1];
        address stranger = makeAddr("stranger");
        for (uint256 i = 1; i <= 3; i++) {
            vm.warp(block.timestamp + _retryDelay());
            _nextBlocks(_creditBlocks() + 1);
            vm.prank(griefer);
            try vault.closeFor(id, bad) {} catch {}
            vm.prank(stranger);
            try vault.closeFor(id, perps) {} catch {}
            _nextBlocks(2);
        }
        assertEq(PrecompileLib.position(address(vault), perps[0]).szi, 4000, "perps[0] was never grown");
        assertFalse(_paid(vault, id));
    }
}
