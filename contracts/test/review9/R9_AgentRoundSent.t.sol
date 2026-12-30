// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {VmSafe} from "forge-std/Vm.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 9 checks of R7-2's `_roundSent` (Agent mode): the bound holds over split calls, a griefer's empty
///         and repeated calls between them do not reset it, and a later round of the same withdrawal does NOT inherit
///         the earlier round's sends (it grows its own slice again), so liveness is kept.
contract R9_AgentRoundSentTest is VaultTestBase {
    uint32 internal constant PERPS = 3;
    uint64 internal constant ORACLE_RAW = 250_000;
    uint64 internal constant MARK_RAW = 240_000;

    OpenVault internal vault;
    uint32[] internal perps;

    event PositionsReduced(uint256 indexed id, address indexed caller, uint256 closedNotional, uint32 round);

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
        for (uint32 i = 0; i < PERPS; i++) {
            CoreSimulatorLib.setMarkPx(perps[i], MARK_RAW);
        }
        CoreSimulatorLib.forcePerpBalance(address(vault), 900e6);
        _nextBlocks(_creditBlocks() + 1);
    }

    function _sentInRound(uint256 id, uint32 round, uint32[] memory list, address caller)
        internal
        returns (uint256 closed)
    {
        vm.recordLogs();
        vm.prank(caller);
        vault.closeFor(id, list);
        VmSafe.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] != PositionsReduced.selector || uint256(logs[i].topics[1]) != id) continue;
            (uint256 notional, uint32 r) = abi.decode(logs[i].data, (uint256, uint32));
            if (r == round) closed += notional;
        }
    }

    function _withdrawOverTheFreeUsdc(uint256 over) internal returns (uint256 id) {
        uint64 withdrawable = PrecompileLib.withdrawable(address(vault));
        (, uint256 price) = vault.quotePrices();
        uint256 shares = Math.mulDiv(uint256(withdrawable) + over, vault.PRICE_SCALE(), price);
        vm.prank(alice);
        id = vault.withdraw(shares, 0, perps);
        assertLt(_owed(vault, id) - withdrawable, 9e6, "a shortfall under one minimum, buffer included");
    }

    /// @dev One retry round, one market per call, with a griefer's no-op calls in between (empty list, a market
    ///      already closed this round, processWithdrawal with no list).
    function _splitRound(uint256 id, uint32 round) internal returns (uint256 total) {
        vm.warp(block.timestamp + _retryDelay());
        _nextBlocks(_creditBlocks() + 1);
        for (uint32 i = 0; i < PERPS; i++) {
            uint32[] memory one = new uint32[](1);
            one[0] = perps[i];
            total += _sentInRound(id, round, one, keeper);
            // Griefer: the same market again, an empty list, a bare processWithdrawal.
            vm.prank(bob);
            try vault.closeFor(id, one) {} catch {}
            vm.prank(bob);
            try vault.closeFor(id, new uint32[](0)) {} catch {}
            vm.prank(bob);
            vault.processWithdrawal(id, new uint32[](0));
        }
        assertEq(_round(vault, id), round, "round number");
    }

    function test_splitRound_boundHoldsAcrossCalls_andGrieferCallsDoNotResetIt() public {
        uint256 id = _withdrawOverTheFreeUsdc(5e6);
        _nextBlocks(2);
        assertFalse(_paid(vault, id));
        uint256 total = _splitRound(id, 2);
        emit log_named_uint("round 2 sent (6 dec)", total);
        assertGe(total, 10e6, "one minimum grown");
        assertLt(total, 20e6, "no second slice grown despite the griefer's calls between the market calls");
    }

    function test_nextRound_doesNotInheritTheEarlierRoundsSends() public {
        uint256 id = _withdrawOverTheFreeUsdc(5e6);
        _nextBlocks(2);
        uint256 r2 = _splitRound(id, 2);
        assertGe(r2, 10e6);
        assertLt(r2, 20e6);
        // Nothing filled (the sells rest above the book): the shortfall stands and round 3 starts fresh.
        assertFalse(_paid(vault, id), "still unpaid");
        uint256 r3 = _splitRound(id, 3);
        emit log_named_uint("round 3 sent (6 dec)", r3);
        assertGe(r3, 10e6, "round 3 grows its own slice: the earlier round's sends are not carried over");
        assertLt(r3, 20e6, "and still one slice only");
        for (uint32 i = 0; i < PERPS; i++) {
            assertEq(PrecompileLib.position(address(vault), perps[i]).szi, 4000, "nothing filled");
        }
    }
}
