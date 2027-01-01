// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../src/OpenVault.sol";
import {PRICE_SCALE} from "../src/types/Constants.sol";
import {TradingMode, VaultParams} from "../src/types/VaultTypes.sol";
import {VAULT_TRANSFER_BLOCKS} from "./mocks/LateCoreWriter.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

/// @notice What a withdrawal closes when free margin is short: shorts, spot, HLP, HIP-3, dust, and what happens when a
///         closing round does not fill within the market's band (the claim stays fixed; the next round, a credit
///         window later, closes again). No performance fee, so forced balances do not mint fee shares.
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

    /// @dev Requests Alice's full withdrawal, which sends a closing round over `markets` in the call.
    function _requestAndClose(uint32[] memory markets) internal returns (uint256 id) {
        id = _requestWithdrawal(vault, alice, aliceShares, markets);
        _nextBlocks(2);
    }

    /// @notice Swing pricing: a closing round that does not fill changes nothing for the leaver. Alice's claim stays
    ///         what it was fixed at, no shares come back, and once the book is back the next round (a credit window
    ///         after the last) closes her share and she is paid.
    function test_unfilledRound_claimUnchanged_nextRoundCloses() public {
        _useMostMargin(true);
        uint32[] memory markets = _markets(HYPE_PERP);

        // Oracle at 30 puts the closing sell (2% under the higher of oracle and mark) above the 25 book: no fill.
        _mockOraclePx(HYPE_PERP, 300_000);
        uint256 id = _requestAndClose(markets);
        uint256 paid = _paidAssets(vault, id);
        assertEq(_szi(vault, HYPE_PERP), 30_000, "nothing filled");
        assertEq(vault.locked(alice), aliceShares, "her shares wait, locked");
        assertEq(vault.withdrawal(id).shares, aliceShares, "queued whole");

        // Within the credit window a call pays what cash there is and sends no round (the last one's orders are
        // landing).
        vm.prank(keeper);
        vault.processWithdrawal(id, markets);
        assertGe(_paidAssets(vault, id), paid, "pays what cash there is");
        assertFalse(_paid(vault, id), "the rest waits for the next round");

        // The book back where the oracle is: the next round closes her share and she is paid.
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        _nextBlocks(_creditBlocks());
        vm.prank(keeper);
        vault.processWithdrawal(id, markets);
        _nextBlocks(2);
        assertLt(_szi(vault, HYPE_PERP), 30_000, "her share closed by the next round");
        assertTrue(_processUntilPaid(vault, id, markets, 4), "paid");
        assertEq(vault.balanceOf(alice), 0, "no shares back");
    }

    /// @notice The band is the market's (the platform's `closeBps`), not the leaver's: at 2% the sell (25.75 x 0.98 =
    ///         25.235) sits above the 25 book and nothing fills; with the market's band set to 4% (24.72) the next
    ///         round fills. The band is the rounds' price limit alone: a new request pays no more for it.
    function test_marketBandDecidesTheFill() public {
        _useMostMargin(true);
        uint32[] memory markets = _markets(HYPE_PERP);
        _mockOraclePx(HYPE_PERP, 257_500);
        uint256 id = _requestAndClose(markets);
        assertEq(_szi(vault, HYPE_PERP), 30_000, "2%: did not fill");
        vm.prank(owner);
        factory.setCloseBps(HYPE_PERP, 400);
        _nextBlocks(_creditBlocks());
        vm.prank(keeper);
        vault.processWithdrawal(id, markets);
        _nextBlocks(2);
        assertLt(_szi(vault, HYPE_PERP), 30_000, "4%: filled");
        assertTrue(_processUntilPaid(vault, id, markets, 4), "paid");

        // A new request pays the platform's close fee on its slice, whatever the band.
        uint256 shares = _deposit(vault, bob, 1000e6);
        _nextBlocks(_creditBlocks() + 1);
        uint256 gross = shares * vault.sharePrice() / PRICE_SCALE;
        uint256 notional = uint256(uint64(_szi(vault, HYPE_PERP))) * HYPE_ORACLE_RAW * shares / vault.totalSupply();
        vm.prank(bob);
        id = vault.withdraw(shares, 0, markets);
        assertTrue(_processUntilPaid(vault, id, markets, 6), "paid");
        assertApproxEqRel(_paidAssets(vault, id), gross - notional * 10 / 10_000, 3e15, "the fee, not the band");
    }

    function test_shortIsClosedByBuying() public {
        _useMostMargin(false);
        assertEq(_szi(vault, HYPE_PERP), -30_000);
        uint256 supply = vault.totalSupply();

        uint256 id = _requestAndClose(_markets(HYPE_PERP));

        int64 left = _szi(vault, HYPE_PERP);
        assertGt(left, -30_000, "part of the short bought back");
        assertLe(left, -30_000 + int64(int256(30_000 * aliceShares / supply)) + 1, "no more than Alice's share");
        assertTrue(_processUntilPaid(vault, id, _markets(HYPE_PERP), 8), "paid");
    }

    /// @notice A slice under the 10 USD exchange minimum is grown to it (the whole position when that is smaller):
    ///         the round closes the 9 USD of BTC whole rather than leave a remnant no order could ever close.
    function test_slicesBelowTenDollarsAreClosedWhole() public {
        _useMostMargin(true);
        // 0.0001 BTC at 90,000 = 9 USD; Alice's half of it is far below the 10 USD order minimum.
        _openLong(vault, BTC_PERP, 900_000, 91_000e8, 10_000);
        uint32[] memory markets = _markets(BTC_PERP, HYPE_PERP);

        uint256 id = _requestAndClose(markets);

        assertEq(_szi(vault, BTC_PERP), 0, "BTC closed whole: the slice grown to the minimum");
        assertLt(_szi(vault, HYPE_PERP), 30_000, "HYPE reduced");
        assertTrue(_processUntilPaid(vault, id, markets, 8), "paid");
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
        // A vault transfer runs a few seconds after its block (LateCoreWriter).
        _nextBlocks(VAULT_TRANSFER_BLOCKS);

        // The round takes the same fraction of every position and balance: the shortfall over what closing
        // everything would free, at most Alice's share.
        uint256 maxTkn = 100e8 * aliceShares / supply;
        uint256 tokens = PrecompileLib.spotBalance(address(vault), TOKEN).total;
        assertLt(tokens, 100e8, "TKN sold");
        assertGe(tokens, 100e8 - maxTkn, "no more than Alice's share of TKN");
        uint256 equity = PrecompileLib.userVaultEquity(address(vault), hlp).equity;
        assertLt(equity, 400e6, "HLP withdrawn");
        assertGe(equity + 1, 400e6 - 400e6 * aliceShares / supply, "no more than Alice's share of HLP");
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
        assertLt(_szi(vault, HYPE_PERP), 30_000, "perps still reduced");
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
        assertEq(_szi(vault, HIP3_PERP), 1000);
        // 800 USD of margin at 5x; payouts sweep free dex USDC first, so leave the dex almost none.
        CoreSimulatorLib.forcePerpBalance(address(vault), 1, 805e6);

        uint256 supply = vault.totalSupply();
        // Both markets in the one request (sorted); the dex's USDC is read with the main one.
        _requestAndClose(_markets(HYPE_PERP, HIP3_ASSET));

        assertLt(_szi(vault, HIP3_PERP), 1000, "TSLA cut");
        assertGe(
            _szi(vault, HIP3_PERP), 1000 - int64(int256(1000 * aliceShares / supply)), "by no more than Alice's share"
        );
        assertLt(_szi(vault, HYPE_PERP), 30_000, "HYPE cut");
        assertGe(
            _szi(vault, HYPE_PERP), 30_000 - int64(int256(30_000 * aliceShares / supply)), "by no more than her share"
        );
    }

    function test_minAssetsCoversTheCloseFee() public {
        _useMostMargin(true);
        // USDC on HyperEVM for the whole request (it lifts the price: counted below): the request is paid in its own
        // call, so `minAssets` applies (owner decision 2a; queued shares are paid at the price of the moment they
        // are paid, no floor).
        deal(address(usdc), address(vault), 20_000e6);
        uint256 gross = aliceShares * vault.sharePrice() / PRICE_SCALE;
        // The platform's close fee: 0.1% of Alice's share of 7500 USD of HYPE.
        uint256 fee = 7500e6 * aliceShares / vault.totalSupply() * 10 / 10_000;

        vm.prank(alice);
        vm.expectRevert();
        vault.withdraw(aliceShares, gross - fee + fee / 50, _hypeList());
        assertEq(vault.locked(alice), 0, "reverted, shares stay");

        vm.prank(alice);
        uint256 id = vault.withdraw(aliceShares, gross - fee - fee / 50, _hypeList());
        assertTrue(_paid(vault, id), "paid in the call");
        assertApproxEqAbs(_paidAssets(vault, id), gross - fee, fee / 50);
    }

    function _hypeList() internal pure returns (uint32[] memory m) {
        m = new uint32[](1);
        m[0] = HYPE_PERP;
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
