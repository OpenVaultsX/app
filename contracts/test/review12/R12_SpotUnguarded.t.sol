// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode, VaultParams, Withdrawal} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 12, R12-4: the R11-5 fixes cover perps only. `OpenVaultOps.placeOrder` runs `_requireMarketFree`
///         for perps (`if (perp)`), and `CoreOrders.filled` bands perp slices only: a token sale's fill is still read
///         from the balance alone. So in a strict vault the leader's spot sale inside the window is read as the
///         leaver's fill (R11-5 (a), unfixed for spot): the leaver's sale at oracle - 10 bps did not fill because the
///         spot book is 0.8% under the oracle, the leader sells the same amount there (a sale is a "closing" order:
///         no gate, no MarketBusy), the balance falls by the leaver's part, the leaver is paid the oracle price less
///         25 bps while the vault sold 80 bps under it. Setup: leader 1,000 + Bob 1,000 + Mallory 9,000; the vault
///         holds 400 HYPE (10,000 USD at the oracle) bought on the listed HYPE/USDC pair.
contract R12_SpotUnguardedTest is VaultTestBase {
    address internal mallory = makeAddr("mallory");
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        _allowSpot(HYPE_SPOT);
        _nextBlocks(1);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), 25e6);
        VaultParams memory p = _params(TradingMode.Strict);
        p.performanceFeeBps = 0;
        p.markets = new uint32[](2);
        p.markets[0] = HYPE_PERP;
        p.markets[1] = HYPE_SPOT_ASSET;
        vault = _createVault(p);
        _deposit(vault, bob, 1000e6);
        _fund(mallory, 100_000e6);
        _approveVault(vault, mallory);
        _deposit(vault, mallory, 9000e6);
        // The leader buys 400 HYPE on the spot pair (two orders under the 50% order cap).
        vm.prank(leader);
        vault.moveUsdc(10_050e6, false); // the simulator's spot fee on top
        _nextBlocks(1);
        for (uint256 i = 0; i < 2; i++) {
            vm.prank(leader);
            vault.placeOrder(HYPE_SPOT_ASSET, true, 25e8, 200e8, false, 3, 0);
            _nextBlocks(1);
        }
        _nextBlocks(_creditBlocks() + 1);
        assertEq(_tokens(), 400e8, "400 HYPE held");
    }

    function _tokens() internal view returns (uint64) {
        return PrecompileLib.spotBalance(address(vault), HYPE_TOKEN).total;
    }

    function _value(address who) internal view returns (uint256) {
        int256 nav = vault.netAssets();
        return nav <= 0 ? 0 : vault.balanceOf(who) * uint256(nav) / vault.totalSupply();
    }

    function test_R12_4_leaderSpotSaleReadAsLeaversFill_leaverPaidOraclePriceStayersEatTheSpread() public {
        uint256 bobBefore = _value(bob);
        uint256 shares = vault.balanceOf(mallory);
        vm.prank(mallory);
        uint256 id = vault.withdraw(shares, 0, 10, new uint32[](0));
        Withdrawal memory w = vault.withdrawal(id);
        // Her sale: 81.8% of the 400 HYPE at no less than 24.975. The spot book sits at 24.80 (0.8% under the
        // oracle; the token is valued at the oracle): it does not fill.
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), 24_800_000);
        _nextBlocks(1);
        assertEq(_tokens(), 400e8, "her sale did not fill");
        uint64 part = uint64(uint256(400e8) * w.closeNum / w.closeDen / 1e6 * 1e6);

        // The leader sells her part at 24.75 (inside the 1% band of the oracle), in one block, in orders under the
        // 50% size cap: a token sale is a closing order, so neither the queue gate nor MarketBusy applies.
        uint64 remaining = part;
        uint256 orders;
        while (remaining > 0) {
            uint64 chunk = remaining < 36e8 ? remaining : 36e8;
            vm.prank(leader);
            vault.placeOrder(HYPE_SPOT_ASSET, false, 2475e6, chunk, false, 3, 0);
            remaining -= chunk;
            orders++;
        }
        emit log_named_uint("leader's sale orders in the block", orders);
        _nextBlocks(1);
        assertEq(_tokens(), 400e8 - part, "the balance fell by her part, sold at 24.80");

        _nextBlocks(_creditBlocks() + 1);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        assertTrue(vault.withdrawal(id).resolved);
        assertEq(vault.withdrawal(id).assets, w.assets, "read as filled in full: paid as quoted at the oracle");
        _nextBlocks(1);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        assertTrue(vault.withdrawal(id).paid);

        uint256 bobAfter = _value(bob);
        emit log_named_uint("Mallory paid (USDC)", w.assets);
        emit log_named_uint("Bob before", bobBefore);
        emit log_named_uint("Bob after", bobAfter);
        // 327 HYPE sold 0.20 under the oracle is about 65 USD; her 25 bps charge (20 USD) stays: the 2,000 USDC of
        // stayers lose about 45 USD, 2.2%, from a 0.8% spot/oracle gap. With a 2% leader band it is 7%.
        assertGt(bobBefore - bobAfter, 20e6, "Bob lost over 20 USDC of his 1,000");
    }
}
