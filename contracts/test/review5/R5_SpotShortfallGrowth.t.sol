// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 4's residual, fixed in the fifth pass (R5-3). A retry round (`round > 1`) grew a perp slice under
///         the exchange minimum to it (`CoreOrders._slice`, `atLeastMinimum`) but not a token slice: `_sellSpot`
///         skipped it. So a shortfall under 10 USD against a sellable token balance sent nothing round after round,
///         until the leader's own sale or the overdue stop a day later. Here: the vault holds 2,000 USDC and a token;
///         Alice withdraws a few USD more than the 2,000; the first round's sale of her share of the token (an IOC at
///         the vault's band under the oracle) does not fill (the book sits just under that limit), the USDC pays
///         2,000 and the few USD stay owed. The second round's slice, those few USD and a margin, is now grown to the
///         10 USD minimum (0.4 tokens), sells at the wider band and pays her. Both `closeRest` paths: an Agent-mode
///         vault (38,000 of the token, band 2% then 3%) and a strict one (2,100 of it, band 0.5% then 1%, whose hold
///         on the first round's closes comes back to her as well and keeps the shortfall under the minimum).
contract R5_SpotShortfallGrowthTest is VaultTestBase {
    /// @dev spotPx has 8 - szDecimals = 6 decimals; the oracle is 25 USD. The Agent-mode vault's band is 2% then 3%
    ///      (the cap): a book 2.8% under the oracle rests the first sale and fills the second. The strict vault's is
    ///      0.5% then 1%: a book 0.8% under does the same.
    uint64 internal constant AGENT_BOOK_PX = 24.3e6;
    uint64 internal constant STRICT_BOOK_PX = 24.8e6;
    uint64 internal constant AGENT_TOKENS = 1520e8; // 1,520 HYPE at 25 USD = 38,000 USD
    uint64 internal constant STRICT_TOKENS = 84e8; // 84 HYPE = 2,100 USD (Alice's half of it puts her over 2,000)
    uint256 internal constant LOT = 1e6; // weiDecimals 8 - szDecimals 2

    function setUp() public override {
        super.setUp();
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        _allowSpot(HYPE_SPOT);
        _nextBlocks(1);
    }

    /// @dev A vault of `mode` holding Alice's 1,000 next to the seed and a gift of `tokens` of the token, tracked by
    ///      the leader, with the book at `bookPx`.
    function _vaultWithToken(TradingMode mode, uint64 tokens, uint64 bookPx) internal returns (OpenVault vault) {
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), bookPx);
        VaultParams memory params = _params(mode);
        params.performanceFeeBps = 0;
        if (mode == TradingMode.Strict) {
            params.markets = new uint32[](2);
            (params.markets[0], params.markets[1]) = (HYPE_PERP, HYPE_SPOT_ASSET);
            params.closeSlippageBps = 50;
        }
        vault = _createVault(params);
        _deposit(vault, alice, 1000e6);
        _nextBlocks(_creditBlocks() + 1);
        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, tokens);
        vm.prank(leader);
        vault.trackSpot(HYPE_TOKEN, HYPE_SPOT);
        _nextBlocks(1);
        assertApproxEqAbs(
            uint256(vault.netAssets()), 2000e6 + uint256(tokens) * 25 / 100, 2e6, "2,000 USDC and the token"
        );
    }

    /// @dev Alice withdraws shares worth `gross` (chosen so that, after the close fee and a strict vault's hold, she
    ///      is owed a few USD more than the 2,000 USDC the vault holds free), and a retry round pays the rest.
    function _withdrawAndRetry(OpenVault vault, uint32[] memory markets, uint256 gross, uint64 tokens) internal {
        (, uint256 price) = vault.quotePrices();
        uint256 shares = Math.mulDiv(gross, vault.PRICE_SCALE(), price);
        uint256 aliceUsdc = usdc.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, markets);
        uint256 owed = _owed(vault, id);
        assertGt(owed, 2000e6, "owed more than the free USDC");
        assertLt(owed, 2010e6, "by less than the exchange minimum");
        // The first round's sale (Alice's share of the token, about 1,900 USD) rests unfilled under the book.
        _nextBlocks(2);
        assertEq(PrecompileLib.spotBalance(address(vault), HYPE_TOKEN).total, tokens, "the first sale did not fill");
        assertEq(_round(vault, id), 1);

        // The retry round: a shortfall of about 8 USD, grown to the 10 USD minimum, sold at the wider band and paid.
        assertTrue(_processUntilPaid(vault, id, markets, 12), "paid by a retry round");
        assertEq(_round(vault, id), 2, "the second round paid it");
        uint256 sold = tokens - PrecompileLib.spotBalance(address(vault), HYPE_TOKEN).total;
        assertEq(sold, 0.4e8, "the minimum in whole lots: 0.4 tokens at 25 USD");
        assertEq(sold % LOT, 0);
        assertGe(usdc.balanceOf(alice) - aliceUsdc, owed, "Alice has all of hers (a strict hold's refund as well)");
    }

    function test_fixed_agentVault_retryRoundGrowsTheTokenSliceToTheMinimum() public {
        OpenVault vault = _vaultWithToken(TradingMode.Agent, AGENT_TOKENS, AGENT_BOOK_PX);
        uint32[] memory markets = new uint32[](1);
        markets[0] = HYPE_PERP;
        _withdrawAndRetry(vault, markets, 2008e6, AGENT_TOKENS);
    }

    function test_fixed_strictVault_retryRoundGrowsTheTokenSliceToTheMinimum() public {
        OpenVault vault = _vaultWithToken(TradingMode.Strict, STRICT_TOKENS, STRICT_BOOK_PX);
        // The strict vault holds the closes' worst-case slippage and taker fee back (0.55% of the 1,030 closed, about
        // 5.7 USD) and refunds it when the round is measured: owed about 1.3 at first, about 7 with the refund, under
        // the minimum either way.
        _withdrawAndRetry(vault, new uint32[](0), 2008e6, STRICT_TOKENS);
    }
}
