// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {console2} from "forge-std/console2.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @title  H-12: a pushed mark liquidates a strict vault at prices the band never sees; the per-order cap lets the
///         leader reach the market's maximum leverage.
/// @notice `_checkOrder` caps each order at `maxOrderNotionalBps` of NAV (up to 100%) and bands its limit within 2% of
///         the oracle (contracts/src/OpenVaultOps.sol:104-121, contracts/src/libraries/CoreOrders.sol:62-67), but
///         nothing caps the position the orders add up to, and CoreWriter has no "set leverage" action
///         (contracts/src/VaultFactory.sol:337-341 allows one order up to the whole NAV). Any main-dex perp can be the
///         market (contracts/src/OpenVaultBase.sol:416-434). The band does not reach the one sale that needs no order
///         of the vault: HyperCore's liquidation, at the mark, with market orders, into whatever bids are there. The
///         drawdown stop needs ten minutes of sightings (OpenVaultOps.sol:227-240); the liquidation takes one mark
///         update.
///
///         Distance to liquidation for a long of L x NAV on a market with maximum leverage m (maintenance margin =
///         half the initial margin at m): X* = (1 - L/2m) / (L x (1 - 1/2m)). At L = m = 10 it is 5.3%. At that
///         point at least L x X* of the NAV is lost at the pushed price.
///
///         Steps (strict vault, band 2%, order cap 100% of NAV, market with 10x maximum leverage):
///           1. Alice deposits 10,000 USDC. The leader places ten orders, each within the band and no larger than
///              the NAV: the position becomes 10 x NAV.
///           2. A sell order 5.5% under the oracle is refused (PriceOutOfBand): the band works for orders.
///           3. The mark is pushed 5% down: half the NAV is gone on paper, the account still holds; the drawdown stop
///              sees it for the first time and needs ten more minutes.
///           4. The mark is pushed to 5.5% down: HyperCore liquidates the whole position in the next block. The stop
///              never fires.
///         Liquidation distance by position size (m = 10), and the NAV lost by then: L = 3: 2,981 bps, 8,945 bps
///         lost; L = 5: 1,578 / 7,893; L = 8: 788 / 6,308; L = 10: 525 / 5,254.
///
/// @dev    HyperCore behaviour assumed (from the HyperCore docs, not from a live chain):
///           - an account is liquidated when its account value falls under the maintenance margin, notional / (2 x
///             maximum leverage), with the position valued at the mark;
///           - the liquidation sells the position with market orders at prices outside the vault's band, into
///             whatever bids stand on the book (on a thin market, the leader's own);
///           - account value (precompile 0x80F) = balance + size x (mark - entry); withdrawable (0x803) = account
///             value - max(initial margin, 10% of notional), the initial margin at the market's 10x;
///           - the mark can stand away from the oracle on a thin book; nothing caps it against the oracle;
///           - the leverage of a new account defaults to min(20, m): not in the docs, taken from a third-party
///             indexer.
///         The simulator has no order book. Its liquidation test is the documented one (`isLiquidatable`,
///         lib/hyper-evm-lib/test/simulation/hyper-core/CoreExecution.sol:683-692), run at the start of every block,
///         but what it then does is not: it deletes every position and sets the perp balance to zero
///         (`_liquidateUser`, :728-743). The tests rely only on WHEN the account is liquidated; the loss is stated
///         from the rule above as at least L x X*. The simulator's own account value divides PnL by the leverage, so
///         0x80F and 0x803 are answered with the rules above, computed from the simulator's balance, position and
///         mark (`_syncCore`).
contract H12MarkPushLiquidationTest is VaultTestBase {
    uint64 internal constant PX = 25e8;
    /// @dev Leverage HyperCore margins the position at: the simulator's HYPE perp allows 10x.
    uint256 internal constant CORE_LEVERAGE = 10;

    function setUp() public override {
        super.setUp();
        _fund(alice, 1_000_000e6);
        _fund(leader, 1_000_000e6);
        vm.deal(leader, 1_000e18);
    }

    // ------------------------------------------------------------------ helpers

    function _none() internal pure returns (uint32[] memory) {
        return new uint32[](0);
    }

    function _vault() internal returns (OpenVault vault) {
        VaultParams memory params = _params(TradingMode.Strict);
        params.closeFeeBps = 0;
        params.performanceFeeBps = 0;
        params.lockupSeconds = 0;
        // The widest band the factory allows.
        params.priceBandBps = 200;
        // One order may be the whole NAV (VaultFactory.sol:339).
        params.maxOrderNotionalBps = 10_000;
        vault = _createVault(params);
    }

    /// @dev The leader builds a long of `multiple` x NAV with the vault's own orders, each at the oracle price and no
    ///      larger than the NAV: the per-order cap is the only size limit.
    function _buildLong(OpenVault vault, uint256 multiple) internal {
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        // The simulator's leverage only feeds its own summary, which the test answers itself; 50 keeps its unsigned
        // arithmetic from underflowing at the market's maximum.
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 50);
        for (uint256 i = 0; i < multiple; i++) {
            // NAV / 25 USD in 1e8 units, whole 0.01 HYPE (the simulator takes 1.5 bps of each fill as a fee).
            uint64 sz = uint64(uint256(vault.netAssets()) * 4 / 1e6 * 1e6);
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, true, PX, sz, false, 3, 0);
            _nextBlocks(1);
        }
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        _syncCore(vault);
    }

    /// @dev Answers 0x80F and 0x803 for the vault by HyperCore's documented rules, from the simulator's own balance,
    ///      position and mark (a long).
    function _syncCore(OpenVault vault) internal returns (PrecompileLib.AccountMarginSummary memory s) {
        uint64 balance = hyperCore.readPerpBalance(address(vault), 0);
        PrecompileLib.Position memory pos = PrecompileLib.position(address(vault), HYPE_PERP);
        uint64 notional = uint64(pos.szi) * PrecompileLib.markPx(HYPE_PERP);
        s.accountValue = int64(balance) + int64(notional) - int64(pos.entryNtl);
        s.marginUsed = uint64(notional / CORE_LEVERAGE);
        s.ntlPos = notional;
        s.rawUsd = s.accountValue - int64(notional);
        vm.mockCall(
            HLConstants.ACCOUNT_MARGIN_SUMMARY_PRECOMPILE_ADDRESS, abi.encode(uint32(0), address(vault)), abi.encode(s)
        );
        uint256 required = Math.max(uint256(notional) / CORE_LEVERAGE, uint256(notional) / 10);
        uint256 value = s.accountValue > 0 ? uint256(uint64(s.accountValue)) : 0;
        uint64 free = value > required ? uint64(value - required) : 0;
        vm.mockCall(HLConstants.WITHDRAWABLE_PRECOMPILE_ADDRESS, abi.encode(address(vault)), abi.encode(free));
    }

    /// @dev The mark alone moves; the oracle stays at 25 USD.
    function _setMark(OpenVault vault, uint256 bpsOfOracle) internal {
        CoreSimulatorLib.setMarkPx(HYPE_PERP, uint64(uint256(HYPE_ORACLE_RAW) * bpsOfOracle / 10_000));
        _syncCore(vault);
    }

    function _position(OpenVault vault) internal view returns (int64) {
        return PrecompileLib.position(address(vault), HYPE_PERP).szi;
    }

    // ------------------------------------------------------------------ tests

    /// @notice Ten in-band orders reach the market's 10x; a mark pushed 5.5% under the oracle liquidates the whole
    ///         position in one block, while the vault's own sell at that price is refused and the stop never fires.
    function test_markPushedToLiquidationPriceSellsPositionOutsideBand() public {
        OpenVault vault = _vault();
        _deposit(vault, alice, 10_000e6);
        _buildLong(vault, 10);
        uint256 nav0 = uint256(vault.netAssets());
        int64 size = _position(vault);
        uint256 notional = PrecompileLib.accountMarginSummary(0, address(vault)).ntlPos;
        console2.log("NAV (USDC)", nav0 / 1e6);
        console2.log("position notional (USDC), from ten orders each <= NAV", notional / 1e6);
        assertApproxEqRel(notional, 10 * nav0, 0.002e18, "10 x NAV: no cap on the sum of orders");

        // The band works for the vault's own orders: a sell 5.5% under the oracle is refused.
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.PriceOutOfBand.selector, uint64(23.625e8), uint256(25e8)));
        vault.placeOrder(HYPE_PERP, false, 23.625e8, 1e8, true, 3, 0);

        // The mark 5% down: half the NAV is gone on paper, the account still holds (maintenance is 5% of notional).
        _setMark(vault, 9_500);
        _nextBlocks(1);
        _syncCore(vault);
        assertEq(_position(vault), size);
        assertApproxEqRel(uint256(vault.netAssets()), nav0 / 2, 0.01e18);
        // The drawdown stop at -20%: a first sighting, ten minutes to go.
        vm.prank(keeper);
        vault.triggerEmergency(0, _none(), _none(), new uint64[](0));
        assertFalse(vault.emergency());

        // Half a percent more and HyperCore liquidates the whole position at the pushed mark, 5.5% under the oracle.
        _setMark(vault, 9_450);
        _nextBlocks(1);
        _syncCore(vault);
        assertEq(_position(vault), 0, "liquidated");
        // At least L x X* = 52.6% of the NAV is lost (the simulator, cruder, leaves nothing).
        assertLt(uint256(vault.netAssets()), nav0 * 474 / 1000);
        assertFalse(vault.emergency(), "the stop never fired");
    }

    /// @notice The liquidation distance against the position, on a market with 10x maximum leverage: the simulator's
    ///         liquidation test flips where X* = (1 - L/20) / (L x 0.95) says, and the NAV lost by then is
    ///         8,945 / 7,893 / 6,308 / 5,254 bps for L = 3 / 5 / 8 / 10.
    function test_liquidationDistanceAgainstPositionSize() public {
        uint256[4] memory multiples = [uint256(3), 5, 8, 10];
        uint256[4] memory lostBps = [uint256(8945), 7893, 6308, 5254];
        for (uint256 i = 0; i < multiples.length; i++) {
            OpenVault vault = _vault();
            _deposit(vault, alice, 10_000e6);
            _buildLong(vault, multiples[i]);
            uint256 equity = hyperCore.readPerpBalance(address(vault), 0);
            uint256 notional = PrecompileLib.accountMarginSummary(0, address(vault)).ntlPos;
            // equity - notional x X < notional x (1 - X) / 20
            uint256 distance = (equity - notional / 20) * 10_000 / (notional * 95 / 100);
            uint256 formula = (10_000 - 500 * multiples[i]) * 10_000 / (multiples[i] * 9_500);
            assertApproxEqAbs(distance, formula, 15, "X* = (1 - L/2m) / (L (1 - 1/2m)), less fees");

            _setMark(vault, 10_000 - distance + 20);
            assertFalse(hyperCore.isLiquidatable(address(vault)));
            _setMark(vault, 10_000 - distance - 20);
            assertTrue(hyperCore.isLiquidatable(address(vault)));

            uint256 lost = distance * notional / equity;
            assertApproxEqAbs(lost, lostBps[i], 5);
            console2.log(
                string.concat(
                    "  L = ",
                    vm.toString(multiples[i]),
                    "x  liquidated when the mark is ",
                    vm.toString(distance),
                    " bps lower; NAV lost by then: ",
                    vm.toString(lost),
                    " bps"
                )
            );
            _setMark(vault, 10_000);
        }
    }
}
