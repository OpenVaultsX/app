// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../src/OpenVault.sol";
import {IOpenVault} from "../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

/// @notice What a withdrawal closes when free margin is short: shorts, spot, HLP, HIP-3, dust, and the retry round
///         after a closing order did not fill. No performance fee, so forced balances do not mint fee shares.
contract WithdrawalClosingTest is VaultTestBase {
    uint32 internal constant BTC_PERP = 0;
    uint64 internal constant TOKEN = 200;
    uint32 internal constant SPOT_INDEX = 300;
    /// @dev HIP-3 dex 1, first market: precompile index 10000, order asset id 110000.
    uint32 internal constant HIP3_PERP = 10_000;
    uint32 internal constant HIP3_ASSET = 110_000;

    OpenVault internal vault;
    uint256 internal aliceShares;

    function setUp() public override {
        super.setUp();
        VaultParams memory params = _params(TradingMode.Agent);
        params.performanceFeeBps = 0;
        // An Agent-mode vault tracks only spot pairs the platform set before it was created.
        _registerSpotToken();
        _allowSpot(SPOT_INDEX);
        _nextBlocks(1);
        vault = _createVault(params);
        hyperCore.registerPerpAssetInfo(
            BTC_PERP,
            PrecompileLib.PerpAssetInfo({
                coin: "BTC", marginTableId: 1, szDecimals: 5, maxLeverage: 40, onlyIsolated: false
            })
        );
        aliceShares = _deposit(vault, alice, 1000e6);
        // Everything on Core: 1 USDC from activation + 1998 deployed.
    }

    /// @dev 300 HYPE at 25 = 7500 USD at 5x: 1500 USD margin, ~499 USD free. Alice's ~1000 cannot be paid from it.
    function _useMostMargin(bool long) internal {
        _open(vault, HYPE_PERP, HYPE_ORACLE_RAW, long ? 26e8 : 24e8, 300e8, long);
    }

    function _markets(uint32 a) internal pure returns (uint32[] memory markets) {
        markets = new uint32[](1);
        markets[0] = a;
    }

    function _markets(uint32 a, uint32 b) internal pure returns (uint32[] memory markets) {
        markets = new uint32[](2);
        markets[0] = a;
        markets[1] = b;
    }

    function _szi(uint32 perp) internal view returns (int64) {
        return PrecompileLib.position(address(vault), perp).szi;
    }

    /// @dev Requests Alice's full withdrawal, settles it and runs the first closing round over `markets`.
    function _requestAndClose(uint32[] memory markets) internal returns (uint256 id) {
        id = _requestWithdrawal(vault, alice, aliceShares);
        _settle(vault);
        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));
        assertEq(_round(vault, id), 1, "Alice's share of positions is to be closed");
        vm.prank(keeper);
        vault.closeFor(id, markets);
        _nextBlocks(2);
    }

    function test_unfilledClose_retryRoundClosesOnlyWhatIsMissing_andChargesNothingMore() public {
        _useMostMargin(true);
        uint32[] memory markets = _markets(HYPE_PERP);

        // Oracle at 30 puts the closing sell (2% under the higher of oracle and mark) above the 25 book: no fill.
        _mockOraclePx(HYPE_PERP, 300_000);
        uint256 id = _requestAndClose(markets);
        assertEq(_szi(HYPE_PERP), 30_000, "nothing filled");
        uint256 owed = _owed(vault, id);

        // Same round again: every listed market was already sent, and the retry waits for the orders to land.
        vm.prank(keeper);
        vm.expectRevert();
        vault.closeFor(id, markets);

        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        // (Since review 2 a retry also waits `coreCreditBlocks` after the last close.)
        _nextBlocks(_creditBlocks());
        vm.warp(block.timestamp + _retryDelay());
        vm.expectEmit(true, true, false, false, address(vault));
        emit IOpenVault.PositionsReduced(id, keeper, 0, 2);
        vm.prank(keeper);
        vault.closeFor(id, markets);
        _nextBlocks(2);

        int64 left = _szi(HYPE_PERP);
        assertLt(left, 30_000, "round 2 reduced the position");
        assertGt(left, 15_000, "only the missing part plus buffer, not Alice's whole share again");
        assertEq(_owed(vault, id), owed, "a retry is free: the fee was paid once, at settlement");
        assertTrue(_processUntilPaid(vault, id, markets, 4), "paid after the retry");
    }

    /// @dev Each retry round widens the band by closeSlippageBps (2% here), so a band too narrow for the book cannot
    ///      stall a withdrawal: the round-2 sell is priced 4% under the oracle and fills at the 25 book.
    function test_retryRoundWidensTheBand() public {
        _useMostMargin(true);
        uint32[] memory markets = _markets(HYPE_PERP);
        // Oracle at 25.75: the round-1 sell at 2% under it (25.235) is above the 25 book and does not fill.
        _mockOraclePx(HYPE_PERP, 257_500);
        uint256 id = _requestAndClose(markets);
        assertEq(_szi(HYPE_PERP), 30_000, "round 1 did not fill");

        // Round 2: 25.75 x 0.96 = 24.72, under the book: it fills (at 2% it would not have). (Since review 2 a retry
        // also waits `coreCreditBlocks` after the last close.)
        _nextBlocks(_creditBlocks());
        vm.warp(block.timestamp + _retryDelay());
        vm.prank(keeper);
        vault.closeFor(id, markets);
        _nextBlocks(2);
        assertLt(_szi(HYPE_PERP), 30_000, "round 2, 4% under the oracle, filled");
    }

    function test_shortIsClosedByBuying() public {
        _useMostMargin(false);
        assertEq(_szi(HYPE_PERP), -30_000);
        uint256 supply = vault.totalSupply();

        uint256 id = _requestAndClose(_markets(HYPE_PERP));

        assertEq(_szi(HYPE_PERP), -30_000 + int64(int256(30_000 * aliceShares / supply)), "Alice's share bought back");
        assertTrue(_processUntilPaid(vault, id, _markets(HYPE_PERP), 4));
    }

    function test_slicesBelowTenDollarsAreLeftOpen() public {
        _useMostMargin(true);
        // 0.0001 BTC at 90,000 = 9 USD; Alice's half of it is far below the 10 USD order minimum.
        _openLong(vault, BTC_PERP, 900_000, 91_000e8, 10_000);
        uint32[] memory markets = _markets(BTC_PERP, HYPE_PERP);

        uint256 id = _requestAndClose(markets);

        assertEq(_szi(BTC_PERP), 10, "BTC dust untouched");
        assertLt(_szi(HYPE_PERP), 30_000, "HYPE reduced");
        assertTrue(_processUntilPaid(vault, id, markets, 4));
    }

    function test_sellsSpotAndExitsHlpByTheSameShare() public {
        _registerSpotToken();
        CoreSimulatorLib.forceSpotBalance(address(vault), TOKEN, 100e8); // 100 TKN at 25 USD
        address hlp = makeAddr("hlp");
        CoreSimulatorLib.forceVaultEquity(address(vault), hlp, 400e6, 1); // unlocked
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW); // the perp oracle the factory pairs it with: 25 USD
        vm.startPrank(leader);
        vault.trackSpot(TOKEN, SPOT_INDEX);
        vault.trackCoreVault(hlp);
        vm.stopPrank();
        assertEq(vault.netAssets(), 1999e6 + 2500e6 + 400e6, "spot at the paired perp's oracle, HLP at equity");
        _useMostMargin(true);

        uint256 supply = vault.totalSupply();
        uint256 id = _requestAndClose(_markets(HYPE_PERP));

        uint256 lot = 1e6; // weiDecimals 8 − szDecimals 2
        uint256 soldTkn = 100e8 * aliceShares / supply / lot * lot;
        assertEq(PrecompileLib.spotBalance(address(vault), TOKEN).total, 100e8 - soldTkn, "Alice's share of TKN sold");
        assertApproxEqAbs(
            PrecompileLib.userVaultEquity(address(vault), hlp).equity,
            400e6 - 400e6 * aliceShares / supply,
            1,
            "Alice's share of HLP withdrawn"
        );
        assertTrue(_processUntilPaid(vault, id, _markets(HYPE_PERP), 4));
    }

    function test_lockedHlpStaysPut() public {
        address hlp = makeAddr("hlp");
        CoreSimulatorLib.forceVaultEquity(address(vault), hlp, 400e6, uint64((block.timestamp + 4 days) * 1000));
        vm.prank(leader);
        vault.trackCoreVault(hlp);
        _useMostMargin(true);

        _requestAndClose(_markets(HYPE_PERP));

        assertEq(PrecompileLib.userVaultEquity(address(vault), hlp).equity, 400e6, "locked equity untouched");
        assertLt(_szi(HYPE_PERP), 30_000, "perps still reduced");
    }

    function test_hip3_countedInNavAndClosedInChunks() public {
        hyperCore.registerPerpAssetInfo(
            HIP3_PERP,
            PrecompileLib.PerpAssetInfo({
                coin: "xyz:TSLA", marginTableId: 1, szDecimals: 2, maxLeverage: 10, onlyIsolated: false
            })
        );
        CoreSimulatorLib.forcePerpBalance(address(vault), 1, 1000e6);
        int256 navBefore = vault.netAssets();
        vm.prank(leader);
        vault.addPerpDex(1);
        assertEq(vault.netAssets(), navBefore + 1000e6, "dex 1 balance counted once added");

        _useMostMargin(true);
        // 10 TSLA at 400 = 4000 USD on dex 1; then the dex keeps almost no free USDC.
        _open(vault, HIP3_ASSET, 4_000_000, 410e8, 10e8, true);
        assertEq(_szi(HIP3_PERP), 1000);
        // 800 USD of margin at 5x; payouts sweep free dex USDC first, so leave the dex almost none.
        CoreSimulatorLib.forcePerpBalance(address(vault), 1, 805e6);

        uint256 supply = vault.totalSupply();
        // One market per call: the gas of a withdrawal no longer grows with the number of markets.
        uint256 id = _requestAndClose(_markets(HYPE_PERP));
        assertEq(_szi(HIP3_PERP), 1000, "not listed yet");
        vm.prank(keeper);
        vault.closeFor(id, _markets(HIP3_ASSET));
        _nextBlocks(2);

        assertEq(_szi(HIP3_PERP), 1000 - int64(int256(1000 * aliceShares / supply)), "TSLA cut by Alice's share");
        assertEq(_szi(HYPE_PERP), 30_000 - int64(int256(30_000 * aliceShares / supply)), "HYPE cut by Alice's share");
    }

    function test_minAssetsCoversTheCloseFee() public {
        _useMostMargin(true);
        uint256 gross = aliceShares * vault.sharePrice() / 1e30;
        // Alice's share of 7500 USD of HYPE, at the 0.05% taker + 0.1% close fee (Agent mode: no slippage).
        uint256 fee = 7500e6 * aliceShares / vault.totalSupply() * 15 / 10_000;

        vm.prank(alice);
        vm.expectRevert();
        vault.withdraw(aliceShares, gross - fee + 3, new uint32[](0));
        assertEq(vault.balanceOf(alice), aliceShares, "reverted, shares stay");

        vm.prank(alice);
        uint256 id = vault.withdraw(aliceShares, gross - fee - 3, new uint32[](0));
        assertApproxEqAbs(_owed(vault, id), gross - fee, 3);
    }

    function _registerSpotToken() internal {
        hyperCore.registerTokenInfo(
            TOKEN,
            PrecompileLib.TokenInfo({
                name: "TKN",
                spots: new uint64[](0),
                deployerTradingFeeShare: 0,
                deployer: address(0),
                evmContract: address(0),
                szDecimals: 2,
                weiDecimals: 8,
                evmExtraWeiDecimals: 0
            })
        );
        hyperCore.registerSpotInfo(SPOT_INDEX, PrecompileLib.SpotInfo({name: "TKN/USDC", tokens: [TOKEN, uint64(0)]}));
        // 25 USD with 8 − szDecimals = 6 decimals: the book where the paired perp's oracle is, as for the same coin.
        CoreSimulatorLib.setSpotPx(SPOT_INDEX, 25e6);
    }
}
