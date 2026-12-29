// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 6, finding L-2 (low), fixed. A retry round (`round > 1`) grew the slice of EVERY active asset to the
///         exchange minimum (`CoreOrders._slice` for perps, since review 5 `_spotSlice` for tokens). The growth was
///         per asset, not per shortfall: a shortfall of a few USD against a vault holding N tokens sold at least 10
///         USD of each of them (up to MAX_ACTIVE = 30, so up to ~300 USD), at the retry round's wider band, and the
///         retry costs are not held back from the leaver but borne by the holders who stay. Now a round grows a slice
///         under the minimum only while its orders so far are short of what it is missing (`CloseArgs.need`, carried
///         over the round's calls in `RoundWalk.sent`). Here: three tokens, a shortfall of about 2.4 USD, 10 USD sold
///         (was 30). Fails on the code before the fix.
contract R6_RetryGrowthMultipliesTest is VaultTestBase {
    uint64 internal constant FIRST_TOKEN = 300;
    uint32 internal constant TOKENS = 3;
    /// @dev The book sits 0.8% under the 25 USD oracle: the first round's sale (band 0.5%) rests, the retry's (1%) fills.
    uint64 internal constant BOOK_PX = 24.8e6;
    uint64 internal constant HELD = 40e8; // 40 tokens = 1,000 USD each

    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        uint32[] memory markets = new uint32[](1 + TOKENS);
        markets[0] = HYPE_PERP;
        for (uint32 i = 0; i < TOKENS; i++) {
            uint64 index = FIRST_TOKEN + i;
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
            CoreSimulatorLib.setSpotPx(uint32(index), BOOK_PX);
            _allowSpot(index);
            markets[1 + i] = uint32(10_000 + index);
        }
        VaultParams memory params = _params(TradingMode.Strict);
        params.markets = markets;
        params.performanceFeeBps = 0;
        params.closeSlippageBps = 50;
        vault = _createVault(params);
        _deposit(vault, alice, 1000e6);
        // The vault holds 97 USDC free on HyperCore and 3,000 USD of tokens (as if the leader had bought them).
        CoreSimulatorLib.forcePerpBalance(address(vault), 97e6);
        for (uint32 i = 0; i < TOKENS; i++) {
            CoreSimulatorLib.forceSpotBalance(address(vault), FIRST_TOKEN + i, HELD);
            vm.prank(leader);
            vault.trackSpot(FIRST_TOKEN + i, FIRST_TOKEN + i);
        }
        _nextBlocks(_creditBlocks() + 1);
        assertApproxEqAbs(uint256(vault.netAssets()), 3097e6, 1e6, "97 USDC and 3,000 USD of tokens");
    }

    function test_fixed_smallShortfall_retryRoundSellsTheMinimumOnceNotOfEveryToken() public {
        (, uint256 price) = vault.quotePrices();
        uint256 shares = Math.mulDiv(100e6, vault.PRICE_SCALE(), price);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        uint256 owed = _owed(vault, id);
        // The first round sells her share of each token (about 32 USD each) at the 0.5% band: rests unfilled.
        _nextBlocks(2);
        for (uint32 i = 0; i < TOKENS; i++) {
            assertEq(PrecompileLib.spotBalance(address(vault), FIRST_TOKEN + i).total, HELD, "first sale rests");
        }
        uint256 shortfall = owed - 97e6;
        emit log_named_uint("owed (6 dec)", owed);
        emit log_named_uint("shortfall after the free USDC (6 dec)", shortfall);
        assertLt(shortfall, 3e6, "a shortfall of a few USD");

        assertTrue(_processUntilPaid(vault, id, new uint32[](0), 12), "paid by a retry round");
        assertEq(_round(vault, id), 2, "the second round paid it");
        uint256 soldUsd;
        for (uint32 i = 0; i < TOKENS; i++) {
            uint256 sold = HELD - PrecompileLib.spotBalance(address(vault), FIRST_TOKEN + i).total;
            // The first token's slice is grown to the minimum (0.4 at 25 USD); that covers the shortfall, so the
            // others' slices under the minimum are skipped, as in a first round.
            assertEq(sold, i == 0 ? 0.4e8 : 0, i == 0 ? "the minimum of the first token" : "nothing of the others");
            soldUsd += sold * 25 / 100;
        }
        emit log_named_uint("sold for it (6 dec)", soldUsd);
        assertEq(soldUsd, 10e6, "one minimum order for a shortfall under 3 USD, not one per active token");
        assertLe(
            soldUsd, shortfall * (10_000 + vault.CLOSE_RETRY_BUFFER_BPS()) / 10_000 + 10e6, "at most one minimum over"
        );
    }

    /// @dev A shortfall bigger than one minimum order grows as many slices as it takes, in list order, and no more.
    function test_fixed_shortfallOfTwoMinimums_growsTwoSlices() public {
        // Owed about 100 USD of which 97 free: force 85 USDC free instead, so about 15 USD is missing.
        CoreSimulatorLib.forcePerpBalance(address(vault), 85e6);
        _nextBlocks(_creditBlocks() + 1);
        (, uint256 price) = vault.quotePrices();
        uint256 shares = Math.mulDiv(100e6, vault.PRICE_SCALE(), price);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        uint256 shortfall = _owed(vault, id) - 85e6;
        emit log_named_uint("shortfall after the free USDC (6 dec)", shortfall);
        assertGt(shortfall, 10e6, "more than one minimum order");
        assertLt(shortfall, 18e6, "less than two");
        _nextBlocks(2);
        assertTrue(_processUntilPaid(vault, id, new uint32[](0), 12), "paid by a retry round");
        uint256 soldUsd;
        for (uint32 i = 0; i < TOKENS; i++) {
            uint256 sold = HELD - PrecompileLib.spotBalance(address(vault), FIRST_TOKEN + i).total;
            assertEq(sold, i < 2 ? 0.4e8 : 0, i < 2 ? "the minimum of the first two" : "nothing of the third");
            soldUsd += sold * 25 / 100;
        }
        assertEq(soldUsd, 20e6, "two minimum orders cover the shortfall plus the retry buffer");
    }
}
