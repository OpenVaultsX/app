// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 7, finding R7-3 (info), fixed. A strict retry round grew slices under the exchange minimum in list
///         order (perps, then tokens) until its `need` was covered, so an unfillable first asset (here a long whose
///         sell limit sits above the book at every band up to the cap: the oracle 4% over the mark) took the whole
///         need of a small shortfall every round, and the token behind it, which could pay, was never grown: the
///         withdrawal waited for the overdue stop. Now the growth starts at walk index (round − 2) mod the markets
///         walked (`CoreOrders._growFrom`): round 2 grows the perp's slice as before, round 3 skips it and grows the
///         token's, whose sale fills. Fails on the code before the fix (never paid in twelve rounds).
contract R7_GrowthRotationTest is VaultTestBase {
    uint64 internal constant TOKEN = 300;
    /// @dev The book sits 0.8% under the 25 USD oracle: a sale at the 0.5% band rests, one at 1% or wider fills.
    uint64 internal constant BOOK_PX = 24.8e6;
    uint64 internal constant HELD = 40e8; // 40 tokens = 1,000 USD
    uint64 internal constant ORACLE_RAW = 250_000; // 25 USD, 6 - szDecimals(2) = 4 decimals
    uint64 internal constant MARK_RAW = 240_000; // 24 USD: 4% under the oracle, past the 3% band cap

    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        uint64[] memory spots = new uint64[](1);
        spots[0] = TOKEN;
        hyperCore.registerTokenInfo(
            TOKEN,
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
        hyperCore.registerSpotInfo(uint32(TOKEN), PrecompileLib.SpotInfo({name: "TOKEN", tokens: [TOKEN, uint64(0)]}));
        CoreSimulatorLib.setSpotPx(uint32(TOKEN), BOOK_PX);
        _allowSpot(TOKEN);

        uint32[] memory markets = new uint32[](2);
        markets[0] = HYPE_PERP;
        markets[1] = uint32(10_000 + TOKEN);
        VaultParams memory params = _params(TradingMode.Strict);
        params.markets = markets;
        params.performanceFeeBps = 0;
        params.closeSlippageBps = 50;
        vault = _createVault(params);
        _deposit(vault, alice, 1000e6);
        // A long of 40 units (1,000 USD; szi 4000 at 2 size decimals) at 5x, first in the walk; then the mark falls 4% under the oracle: a close
        // (a sell banded under the higher of the two) rests at every band up to the cap.
        _openLong(vault, HYPE_PERP, ORACLE_RAW, 26e8, 40e8);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, MARK_RAW);
        // 1,000 USD of the token (as if the leader had bought it), second in the walk; 500 USDC on the perp account
        // (the long's margin and loss included), so a withdrawal of a little over the free part is short by a few USD.
        CoreSimulatorLib.forceSpotBalance(address(vault), TOKEN, HELD);
        vm.prank(leader);
        vault.trackSpot(TOKEN, TOKEN);
        CoreSimulatorLib.forcePerpBalance(address(vault), 500e6);
        _nextBlocks(_creditBlocks() + 1);
    }

    /// @dev Drives withdrawal `id` the way anyone can, a round per call, leaving the credit window and the retry
    ///      delay between calls; returns the rounds it took to be paid (0: not paid).
    function _rounds(uint256 id, uint256 most) internal returns (uint256) {
        for (uint256 i = 1; i <= most; i++) {
            vm.prank(keeper);
            try vault.processWithdrawal(id, new uint32[](0)) {} catch {}
            _nextBlocks(_creditBlocks() + 1);
            vm.warp(block.timestamp + _retryDelay());
            if (_paid(vault, id)) return i;
        }
        return 0;
    }

    function test_fixed_unfillableFirstAsset_theTokenBehindItPaysTheShortfallInAFewRounds() public {
        uint64 free = PrecompileLib.withdrawable(address(vault));
        emit log_named_uint("free on HyperCore (6 dec)", free);
        (, uint256 price) = vault.quotePrices();
        uint256 shares = Math.mulDiv(uint256(free) + 8e6, vault.PRICE_SCALE(), price);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        uint256 owed = _owed(vault, id);
        _nextBlocks(2);
        // The first round's orders rest: the perp's sell is above the book, the token's sale under its band.
        assertEq(PrecompileLib.position(address(vault), HYPE_PERP).szi, 4000, "the first close rests");
        assertEq(PrecompileLib.spotBalance(address(vault), TOKEN).total, HELD, "the first sale rests");
        assertGt(owed, free, "owed more than the free USDC");
        uint256 shortfall = owed - free;
        emit log_named_uint("owed (6 dec)", owed);
        emit log_named_uint("shortfall after the free USDC (6 dec)", shortfall);
        assertLt(shortfall, 9e6, "a shortfall under one minimum order, buffer included");

        uint256 rounds = _rounds(id, 12);
        emit log_named_uint("rounds until paid", rounds);
        assertGt(rounds, 0, "paid");
        assertLe(rounds, 8, "within a few retry rounds");
        assertEq(_round(vault, id), 3, "round 2 grew the perp's slice (unfilled), round 3 the token's");
        uint256 sold = HELD - PrecompileLib.spotBalance(address(vault), TOKEN).total;
        assertEq(sold, 0.4e8, "the token's minimum order paid it");
        assertEq(PrecompileLib.position(address(vault), HYPE_PERP).szi, 4000, "nothing of the perp ever filled");
    }
}
