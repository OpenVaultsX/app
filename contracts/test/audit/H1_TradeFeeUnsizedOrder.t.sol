// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault, IOpenVaultCore} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @title H-1: the platform trade fee is charged on an unsized reduce-only order
/// @notice One reduce-only perp order sent by a strict vault's leader (or by the browser trading key) mints almost
///         all of the vault's shares to the FeeRouter. The platform owner then redeems them.
///
///         Where (commit 066aded):
///         - contracts/src/OpenVaultOps.sol:104-121 `_checkOrder`: the fee is `sz * limitPx * bps` (:107-108);
///           a reduce-only perp order is not sized against the NAV (`sized = !(reduceOnly && perp)`, :110, :115-117);
///           the fee is taken whether the order fills or not (:120).
///         - contracts/src/OpenVaultOps.sol:125-131 `_takeTradeFee`: mints `fee * supply / (nav - fee)` shares to the
///           FeeRouter; the only bound is `fee < nav`.
///         - contracts/src/VaultFactory.sol:35 (`MAX_PLATFORM_TRADE_FEE_BPS = 10`), :231-235 (`setPlatformTradeFee`);
///           the vault copies the fee at creation.
///         - contracts/src/FeeRouter.sol:43-49 `redeemVaultShares` (onlyOwner).
///         - web/lib/hooks/useTraderKey.ts:19-28: the browser trading key sits in localStorage in plain text for
///           179 days and signs without a wallet prompt.
///
///         Steps:
///         1. The owner sets the trade fee (1-10 bps). A strict vault created after that keeps it for life.
///         2. The leader (or the trading key) sends a reduce-only HYPE perp order whose notional is about NAV / bps,
///            so the fee equals NAV - 1 USDC. The same order without the reduce-only flag is refused by the 50% cap.
///         3. The vault has no position, the price is under the market: nothing fills, the NAV does not move.
///         4. The FeeRouter now holds over 99.98% of the shares; the owner redeems them for the depositors' USDC.
///
///         Expected numbers (10 bps, NAV 80,999 USDC = seed 999 + Alice 50,000 + Bob 30,000):
///         - the owner receives about 80,997.999998 USDC;
///         - Alice's 50,000 is left worth about 0.617 USDC, Bob's 30,000 about 0.370 USDC;
///         - a stop after the mint does not undo it: the distribution pays the FeeRouter about 80,997.99 USDC.
///
///         Nothing here depends on how the simulator handles HyperCore orders: the shares are minted on HyperEVM
///         inside `placeOrder`, before CoreWriter queues the order. On HyperCore a reduce-only order with no position
///         is rejected, which the vault never sees.
contract H1TradeFeeUnsizedOrderTest is VaultTestBase {
    /// @dev 0.8% under the 25 USD oracle: inside the 1% price band, never fills a buy.
    uint64 internal constant PX = 24.8e8;

    address internal browserKey = makeAddr("browserKey");

    function setUp() public override {
        super.setUp();
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
    }

    function _value(OpenVault vault, address holder) internal view returns (uint256) {
        return vault.balanceOf(holder) * vault.sharePrice() / vault.PRICE_SCALE();
    }

    /// @dev Order size whose trade fee at `feeBps` is (NAV - 1 USDC).
    function _wipeSize(OpenVault vault, uint256 feeBps) internal view returns (uint64 sz, uint256 nav) {
        nav = uint256(vault.netAssets());
        uint256 notional = (nav - 1e6) * 10_000 / feeBps;
        uint256 raw = notional * 1e10 / PX;
        assertLt(raw, type(uint64).max, "fits the order size field");
        sz = uint64(raw);
    }

    /// @dev Strict vault created at `feeBps`, with Alice 50,000 and Bob 30,000 deposited.
    function _strictVaultWithFee(uint16 feeBps) internal returns (OpenVault vault) {
        vm.prank(owner);
        factory.setPlatformTradeFee(feeBps);
        vault = _createVault(TradingMode.Strict);
        assertTrue(factory.isVault(address(vault)));
        assertEq(vault.platformTradeFeeBps(), feeBps);
        _deposit(vault, alice, 50_000e6);
        _deposit(vault, bob, 30_000e6);
    }

    /// @notice Main scenario at the 10 bps cap, sent with the browser trading key; the owner redeems the shares.
    function test_unsizedReduceOnlyOrderMintsVaultToFeeRouter() public {
        OpenVault vault = _strictVaultWithFee(10);
        vm.prank(leader);
        vault.setTrader(browserKey, uint64(block.timestamp + 179 days));

        uint256 aliceBefore = _value(vault, alice);
        uint256 bobBefore = _value(vault, bob);
        assertApproxEqRel(aliceBefore, 50_000e6, 0.001e18);
        assertEq(vault.balanceOf(address(feeRouter)), 0);

        (uint64 sz, uint256 nav) = _wipeSize(vault, 10);

        // Without the reduce-only flag the order (~1000 x NAV) is refused by the 50% size cap.
        vm.expectRevert(
            abi.encodeWithSelector(IOpenVault.OrderTooLarge.selector, uint256(sz) * PX / 1e10, nav * 5000 / 10_000)
        );
        vm.prank(browserKey);
        vault.placeOrder(HYPE_PERP, true, PX, sz, false, 3, 1);

        // The same order flagged reduce-only passes with no size check and the full fee.
        vm.prank(browserKey);
        vault.placeOrder(HYPE_PERP, true, PX, sz, true, 3, 1);
        _nextBlocks(2);

        assertApproxEqRel(uint256(vault.netAssets()), nav, 0.0001e18, "nothing traded: NAV unchanged");
        uint256 routerShares = vault.balanceOf(address(feeRouter));
        assertGt(routerShares * 10_000 / vault.totalSupply(), 9998, "FeeRouter holds over 99.98% of the shares");
        assertLt(_value(vault, alice), aliceBefore / 1000, "Alice keeps under 0.1%");
        assertLt(_value(vault, bob), bobBefore / 1000, "Bob keeps under 0.1%");

        // The platform owner redeems the fee shares and takes the USDC.
        vm.prank(owner);
        uint256 id = feeRouter.redeemVaultShares(IOpenVaultCore(address(vault)), routerShares, 0);
        _nextBlocks(2);
        vault.processWithdrawal(id, new uint32[](0));
        uint256 got = usdc.balanceOf(address(feeRouter));
        vm.prank(owner);
        feeRouter.withdraw(IERC20(address(usdc)), owner, got);

        assertGt(
            usdc.balanceOf(owner), (aliceBefore + bobBefore) * 999 / 1000, "the depositors' money went to the owner"
        );
        emit log_named_decimal_uint("vault NAV before the order (USDC)", nav, 6);
        emit log_named_decimal_uint("platform owner received (USDC)", usdc.balanceOf(owner), 6);
        emit log_named_decimal_uint("Alice's 50,000 now worth (USDC)", _value(vault, alice), 6);
        emit log_named_decimal_uint("Bob's 30,000 now worth (USDC)", _value(vault, bob), 6);
    }

    /// @notice The smallest non-zero fee (1 bp) is enough. The leader first takes his own stake out, then sends the
    ///         order himself: it costs him nothing.
    function test_leaderExitsFirstThenWipesDepositorsAtOneBp() public {
        OpenVault vault = _strictVaultWithFee(1);

        uint256 leaderUsdcBefore = usdc.balanceOf(leader);
        uint256 leaderStake = _value(vault, leader);
        uint256 id = _withdraw(vault, leader, vault.balanceOf(leader));
        assertTrue(_paid(vault, id), "leader's exit paid");
        uint256 leaderGot = usdc.balanceOf(leader) - leaderUsdcBefore;
        assertEq(vault.balanceOf(leader), 0, "leader holds no shares");
        assertApproxEqRel(leaderGot, leaderStake, 0.01e18, "leader got his stake back");

        // Still the leader: one reduce-only order (~10,000 x NAV) whose fee is NAV - 1 USDC.
        (uint64 sz, uint256 nav) = _wipeSize(vault, 1);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, sz, true, 3, 1);
        _nextBlocks(2);

        assertApproxEqRel(uint256(vault.netAssets()), nav, 0.0001e18, "NAV unchanged");
        assertGt(vault.balanceOf(address(feeRouter)) * 10_000 / vault.totalSupply(), 9998, "FeeRouter over 99.98%");
        assertLt(_value(vault, alice), 50_000e6 / 1000, "Alice keeps under 0.1%");
        assertLt(_value(vault, bob), 30_000e6 / 1000, "Bob keeps under 0.1%");

        emit log_named_decimal_uint("leader's stake taken out first (USDC)", leaderGot, 6);
        emit log_named_decimal_uint("NAV at the order (USDC)", nav, 6);
        emit log_named_decimal_uint("FeeRouter's shares worth (USDC)", _value(vault, address(feeRouter)), 6);
        emit log_named_decimal_uint("Alice's 50,000 now worth (USDC)", _value(vault, alice), 6);
        emit log_named_decimal_uint("Bob's 30,000 now worth (USDC)", _value(vault, bob), 6);
    }

    /// @notice A drawdown stop after the mint does not help the depositors: the distribution pays the FeeRouter.
    function test_stopAfterMintPaysFeeRouter() public {
        OpenVault vault = _strictVaultWithFee(10);
        (uint64 sz, uint256 nav) = _wipeSize(vault, 10);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, sz, true, 3, 1);
        _nextBlocks(2);

        // The share price fell by 99.99%: anyone sights the drawdown until it is confirmed and the vault stops.
        uint256 aliceUsdc = usdc.balanceOf(alice);
        uint256 bobUsdc = usdc.balanceOf(bob);
        vm.prank(keeper);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        _sightUntil(vault, block.timestamp + vault.PRICE_CONFIRM_DELAY());
        assertTrue(vault.emergency(), "stopped by the drawdown rule");
        _distributeAll(vault, 10);

        uint256 routerGot = usdc.balanceOf(address(feeRouter));
        assertGt(routerGot, nav * 999 / 1000, "the distribution pays the FeeRouter over 99.9% of the vault");
        assertLt(usdc.balanceOf(alice) - aliceUsdc, 50_000e6 / 1000, "Alice gets under 0.1% back");
        assertLt(usdc.balanceOf(bob) - bobUsdc, 30_000e6 / 1000, "Bob gets under 0.1% back");
        emit log_named_decimal_uint("after the stop: FeeRouter received (USDC)", routerGot, 6);
        emit log_named_decimal_uint("after the stop: Alice received (USDC)", usdc.balanceOf(alice) - aliceUsdc, 6);
        emit log_named_decimal_uint("after the stop: Bob received (USDC)", usdc.balanceOf(bob) - bobUsdc, 6);
    }

    /// @notice Boundary: a vault created while the fee was 0 keeps 0. The same order passes but mints nothing.
    function test_vaultCreatedWithZeroFeeIsUnaffected() public {
        OpenVault vault = _createVault(TradingMode.Strict);
        _deposit(vault, alice, 50_000e6);
        uint256 aliceBefore = _value(vault, alice);

        vm.prank(owner);
        factory.setPlatformTradeFee(10);
        assertEq(vault.platformTradeFeeBps(), 0, "an existing vault keeps fee 0");

        (uint64 sz,) = _wipeSize(vault, 10);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, sz, true, 3, 1);
        _nextBlocks(2);
        assertEq(vault.balanceOf(address(feeRouter)), 0);
        assertApproxEqRel(_value(vault, alice), aliceBefore, 0.0001e18);
    }

    /// @notice Related, slower path: even sized orders pay the fee when sent, filled or not, with no limit on their
    ///         number. At a 100% order cap and 10 bps, 250 post-only orders that never fill take over a fifth of
    ///         Alice's 50,000.
    function test_sizedOrdersThatNeverFillBleedVault() public {
        vm.prank(owner);
        factory.setPlatformTradeFee(10);
        VaultParams memory params = _params(TradingMode.Strict);
        params.maxOrderNotionalBps = 10_000;
        OpenVault vault = _createVault(params);
        _deposit(vault, alice, 50_000e6);
        uint256 before = _value(vault, alice);

        for (uint256 i = 0; i < 250; i++) {
            uint256 notional = uint256(vault.netAssets()) * 9990 / 10_000;
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, true, PX, uint64(notional * 1e10 / PX), false, 1, uint128(i + 1));
        }
        uint256 afterValue = _value(vault, alice);
        assertLt(afterValue, before * 79 / 100, "Alice lost over 21%");
        emit log_named_decimal_uint("Alice's 50,000 after 250 unfilled orders (USDC)", afterValue, 6);
    }
}
