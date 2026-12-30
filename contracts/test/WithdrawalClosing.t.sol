// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../src/OpenVault.sol";
import {IOpenVault} from "../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../src/types/VaultTypes.sol";
import {VAULT_TRANSFER_BLOCKS} from "./mocks/LateVaultCoreWriter.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

/// @notice What a withdrawal closes when free margin is short: shorts, spot, HLP, HIP-3, dust, and what happens when a
///         closing order does not fill within the withdrawer's band (the withdrawal is cancelled and the shares come
///         back). No performance fee, so forced balances do not mint fee shares.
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

    /// @dev Requests Alice's full withdrawal, which sends its one closing round over `markets` in the call.
    function _requestAndClose(uint32[] memory markets) internal returns (uint256 id) {
        id = _requestWithdrawal(vault, alice, aliceShares, markets);
        assertTrue(_closes(vault, id), "Alice's share of positions is to be closed");
        _nextBlocks(2);
    }

    /// @notice A close that does not fill within the band cancels the withdrawal once it has landed: Alice's shares
    ///         come back, nothing is charged, nothing is owed (I7), and she withdraws again once the book is back.
    function test_unfilledClose_isCancelledAndTheSharesComeBack() public {
        _useMostMargin(true);
        uint32[] memory markets = _markets(HYPE_PERP);

        // Oracle at 30 puts the closing sell (2% under the higher of oracle and mark) above the 25 book: no fill.
        _mockOraclePx(HYPE_PERP, 300_000);
        uint256 id = _requestAndClose(markets);
        assertEq(_szi(HYPE_PERP), 30_000, "nothing filled");
        assertEq(vault.balanceOf(alice), 0, "shares burned at the request");
        uint256 supplyWhilePending = vault.totalSupply();

        // Not resolved before the orders had time to land: processing pays nothing and cancels nothing.
        vm.prank(keeper);
        vault.processWithdrawal(id);
        assertFalse(_resolved(vault, id), "waits for the credit window");

        _nextBlocks(_creditBlocks());
        vm.expectEmit(true, true, false, true, address(vault));
        emit IOpenVault.WithdrawalResolved(id, alice, 0, 0, aliceShares, vault.RESOLVED_UNFILLED());
        vm.prank(keeper);
        vault.processWithdrawal(id);
        assertTrue(_resolved(vault, id) && _paid(vault, id), "resolved to nothing: done");
        assertEq(_owed(vault, id), 0, "nothing owed");
        assertEq(vault.balanceOf(alice), aliceShares, "her shares are back");
        assertEq(vault.totalSupply(), supplyWhilePending + aliceShares);
        assertEq(vault.totalOwed(), 0);

        // The book back where the oracle is: a new request fills and is paid.
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        id = _requestAndClose(markets);
        assertLt(_szi(HYPE_PERP), 30_000, "her share closed");
        assertTrue(_processUntilPaid(vault, id, markets, 4), "paid");
    }

    /// @notice The band is the withdrawer's choice: at 2% the sell (25.75 x 0.98 = 25.235) sits above the 25 book and
    ///         the withdrawal is cancelled; at 4% (24.72) it fills. The charge follows the band chosen.
    function test_widerBandFillsWhereTheNarrowOneDidNot() public {
        _useMostMargin(true);
        uint32[] memory markets = _markets(HYPE_PERP);
        _mockOraclePx(HYPE_PERP, 257_500);
        uint256 id = _requestAndClose(markets);
        assertEq(_szi(HYPE_PERP), 30_000, "2%: did not fill");
        _nextBlocks(_creditBlocks());
        vm.prank(keeper);
        vault.processWithdrawal(id);
        assertEq(vault.balanceOf(alice), aliceShares, "cancelled: shares back");

        uint256 gross = aliceShares * vault.sharePrice() / 1e30;
        uint256 notional = 7500e6 * aliceShares / vault.totalSupply();
        vm.prank(alice);
        id = vault.withdraw(aliceShares, 0, 400, markets);
        _nextBlocks(2);
        assertLt(_szi(HYPE_PERP), 30_000, "4%: filled");
        assertApproxEqAbs(_owed(vault, id), gross - notional * (400 + 5 + 10) / 10_000, 3, "charged at 4%");
        assertTrue(_processUntilPaid(vault, id, markets, 4), "paid");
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
        // A vault transfer runs a few seconds after its block (LateVaultCoreWriter).
        _nextBlocks(VAULT_TRANSFER_BLOCKS);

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
        // Both markets in the one request (sorted); the dex's USDC is read with the main one.
        _requestAndClose(_markets(HYPE_PERP, HIP3_ASSET));

        assertEq(_szi(HIP3_PERP), 1000 - int64(int256(1000 * aliceShares / supply)), "TSLA cut by Alice's share");
        assertEq(_szi(HYPE_PERP), 30_000 - int64(int256(30_000 * aliceShares / supply)), "HYPE cut by Alice's share");
    }

    function test_minAssetsCoversTheCloseFee() public {
        _useMostMargin(true);
        uint256 gross = aliceShares * vault.sharePrice() / 1e30;
        // Alice's share of 7500 USD of HYPE, at her 2% band + the 0.05% taker + 0.1% close fee.
        uint256 fee = 7500e6 * aliceShares / vault.totalSupply() * (WITHDRAW_SLIPPAGE_BPS + 15) / 10_000;

        vm.prank(alice);
        vm.expectRevert();
        vault.withdraw(aliceShares, gross - fee + 3, WITHDRAW_SLIPPAGE_BPS, _hypeList());
        assertEq(vault.balanceOf(alice), aliceShares, "reverted, shares stay");

        vm.prank(alice);
        uint256 id = vault.withdraw(aliceShares, gross - fee - 3, WITHDRAW_SLIPPAGE_BPS, _hypeList());
        assertApproxEqAbs(_owed(vault, id), gross - fee, 3);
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
