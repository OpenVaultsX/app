// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {VmSafe} from "forge-std/Vm.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 7, finding R7-2 (info/low), fixed. In Agent mode `OpenVaultQueue._sendCloses` bounded the growth of
///         under-minimum slices by `need` less what THIS CALL closed; the round's markets come as the caller lists
///         them, and a call that lists some of them leaves the rest for later calls of the same round
///         (`_closedInRound`). Anyone (`closeFor`, `processWithdrawal` are permissionless) could therefore list one
///         market per call, in one block, and have EVERY perp's slice grown to the minimum for a shortfall of a few
///         USD: R6-2's N x 10 USD, in Agent mode. Now what the round's earlier calls sent is kept (`_roundSent`) and
///         taken off `need` at every call, as `RoundWalk.sent` does for a strict round. The closes here cannot fill
///         (the oracle sits 4% over the mark, so the longs' sell limits are above the book at every band up to the
///         cap), so the sends stay visible. The split test fails on the code before the fix (30 USD sent, 10 now).
contract R7_AgentSplitGrowthTest is VaultTestBase {
    uint32 internal constant PERPS = 3;
    uint64 internal constant ORACLE_RAW = 250_000; // 25 USD, 6 - szDecimals(2) = 4 decimals
    uint64 internal constant MARK_RAW = 240_000; // 24 USD: 4% under the oracle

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
        // Three longs of 40 units (1,000 USD each) at 5x.
        for (uint32 i = 0; i < PERPS; i++) {
            _openLong(vault, perps[i], ORACLE_RAW, 26e8, 40e8);
        }
        // The marks fall 4% under the oracle: every close (a sell banded under the higher of the two) rests.
        for (uint32 i = 0; i < PERPS; i++) {
            CoreSimulatorLib.setMarkPx(perps[i], MARK_RAW);
        }
        // Less free USDC on the account (as if the leader had lost it), so a half of Alice's shares is over it.
        CoreSimulatorLib.forcePerpBalance(address(vault), 900e6);
        _nextBlocks(_creditBlocks() + 1);
    }

    function _closedInRound(uint256 id, uint32 round, uint32[] memory list) internal returns (uint256 closed) {
        vm.recordLogs();
        vm.prank(keeper);
        vault.closeFor(id, list);
        VmSafe.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] != PositionsReduced.selector || uint256(logs[i].topics[1]) != id) continue;
            (uint256 notional, uint32 r) = abi.decode(logs[i].data, (uint256, uint32));
            if (r == round) closed += notional;
        }
    }

    /// @dev Alice withdraws `over` USD more than HyperCore has free; returns the id and the shortfall once the free
    ///      USDC has landed (what the retry round is sized on).
    function _withdrawOverTheFreeUsdc(uint256 over) internal returns (uint256 id, uint256 shortfall) {
        uint64 withdrawable = PrecompileLib.withdrawable(address(vault));
        emit log_named_uint("free on HyperCore (6 dec)", withdrawable);
        (, uint256 price) = vault.quotePrices();
        uint256 shares = Math.mulDiv(uint256(withdrawable) + over, vault.PRICE_SCALE(), price);
        vm.prank(alice);
        id = vault.withdraw(shares, 0, perps);
        uint256 owed = _owed(vault, id);
        emit log_named_uint("owed (6 dec)", owed);
        assertGt(owed, withdrawable, "owed more than the free USDC");
        shortfall = owed - withdrawable;
        emit log_named_uint("shortfall after the free USDC (6 dec)", shortfall);
    }

    /// @dev The retry round (round 2) sent one market per call, all in one block; returns what the calls sent in all.
    function _retryRoundOneMarketPerCall(uint256 id) internal returns (uint256 total) {
        _nextBlocks(2);
        assertFalse(_paid(vault, id), "the first round's closes did not fill");
        assertEq(_round(vault, id), 1);
        vm.warp(block.timestamp + _retryDelay());
        _nextBlocks(_creditBlocks() + 1);
        for (uint32 i = 0; i < PERPS; i++) {
            uint32[] memory one = new uint32[](1);
            one[0] = perps[i];
            uint256 closed = _closedInRound(id, 2, one);
            emit log_named_uint("sent for the market (6 dec)", closed);
            total += closed;
        }
        assertEq(_round(vault, id), 2);
        emit log_named_uint("sent by the retry round over three calls (6 dec)", total);
    }

    function test_fixed_listingOneMarketPerCall_growsOneSliceForASmallShortfall() public {
        (uint256 id, uint256 shortfall) = _withdrawOverTheFreeUsdc(5e6);
        assertLt(shortfall, 9e6, "a shortfall under one minimum order, buffer included");
        uint256 total = _retryRoundOneMarketPerCall(id);
        // One slice grown to the minimum by the first call; the later calls see it and skip theirs, as one call
        // listing all three would (test_control_oneCallListingEveryMarket_growsOneSlice).
        assertGe(total, 10e6, "one minimum order");
        assertLt(total, 20e6, "and no more: the later calls of the round take the first one's send off the need");
    }

    /// @dev A shortfall whose natural slices reach the minimum grows nothing: every call closes its market's slice.
    function test_naturalSlicesOverTheMinimum_everyCallClosesItsOwn() public {
        (uint256 id, uint256 shortfall) = _withdrawOverTheFreeUsdc(15e6);
        assertGt(shortfall, 10e6, "more than one minimum order");
        uint256 total = _retryRoundOneMarketPerCall(id);
        // Three longs of 1,000 USD at 5x: the round's fraction of each is about 25 USD, over the minimum, so each call
        // sends its market's slice as sized, with or without the bound.
        assertGt(total, 3 * 10e6, "three slices over the minimum, none grown");
        uint256 need = shortfall * (10_000 + vault.CLOSE_RETRY_BUFFER_BPS()) / 10_000;
        assertGe(total, need, "together they cover what is missing");
    }

    function test_control_oneCallListingEveryMarket_growsOneSlice() public {
        (uint256 id,) = _withdrawOverTheFreeUsdc(5e6);
        _nextBlocks(2);
        vm.warp(block.timestamp + _retryDelay());
        _nextBlocks(_creditBlocks() + 1);
        uint256 closed = _closedInRound(id, 2, perps);
        emit log_named_uint("sent by the retry round in one call (6 dec)", closed);
        assertGe(closed, 10e6, "one minimum order");
        assertLt(closed, 20e6, "one slice grown to the minimum, the rest skipped");
    }
}
