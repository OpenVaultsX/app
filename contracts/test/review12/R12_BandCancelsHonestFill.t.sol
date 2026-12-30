// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode, VaultParams, Withdrawal} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 12, R12-3: the R11-5 band check (`CoreOrders.filled` → `_inBand`) reads a perp slice as unfilled
///         whenever the market's reference now sits outside the leaver's band from the reference at the send,
///         "whatever the position shows". A close that filled honestly in the send block, followed by an ordinary move
///         against the position within the ten-block window (10 bps for the narrowest band), is cancelled: the
///         leaver's shares come back uncharged, the position stays reduced, the vault paid HyperCore's taker fee on
///         the execution, and the leaver re-requests at once against the smaller position and pays a fraction of the
///         charge. The stayers pay the execution and lose the charge; the leader's leverage was cut without a leaver.
///         Setup as R11_FillReadFromPositions: leader 1,000 + Bob 1,000 + Mallory 18,000, long 2,240 HYPE at 25.
contract R12_BandCancelsHonestFillTest is VaultTestBase {
    uint64 internal constant PX = 25e8;
    address internal mallory = makeAddr("mallory");
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        VaultParams memory p = _params(TradingMode.Strict);
        p.performanceFeeBps = 0;
        vault = _createVault(p);
        _deposit(vault, bob, 1000e6);
        _fund(mallory, 100_000e6);
        _approveVault(vault, mallory);
        _deposit(vault, mallory, 18_000e6);
        _setPx(HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 20);
        for (uint256 i = 0; i < 7; i++) {
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, true, PX, 320e8, false, 3, 0);
            _nextBlocks(1);
        }
        _nextBlocks(_creditBlocks() + 1);
        assertEq(_szi(), 224_000, "2,240 HYPE long");
        // HyperCore's taker fee on the vault's own closes (4.5 bps, in millionths for the simulator).
        CoreSimulatorLib.setPerpMakerFee(450);
    }

    function _szi() internal view returns (int64) {
        return PrecompileLib.position(address(vault), HYPE_PERP).szi;
    }

    function _setPx(uint64 raw) internal {
        _mockOraclePx(HYPE_PERP, raw);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, raw);
    }

    function test_R12_3_filledCloseReadAsUnfilledAfterA20bpsMove_leaverUnchargedAndRequeues() public {
        uint256 shares = vault.balanceOf(mallory);
        int256 navBefore = vault.netAssets();
        vm.prank(mallory);
        uint256 id = vault.withdraw(shares, 0, 10, new uint32[](0));
        Withdrawal memory w = vault.withdrawal(id);
        uint256 quotedCharge = shares * w.price / 1e30 - w.assets;
        emit log_named_uint("quoted payout (USDC)", w.assets);
        emit log_named_uint("quoted closing charge (USDC)", quotedCharge);

        // The close fills honestly in the send block: the position falls by her part.
        _nextBlocks(1);
        uint64 part = uint64(uint256(224_000) * w.closeNum / w.closeDen);
        assertEq(uint64(_szi()), 224_000 - part, "her close filled in full");
        // The vault paid HyperCore's taker fee on it: the NAV fell by her owed amount and by the fee (nothing else
        // moved).
        int256 navAfterFill = vault.netAssets();
        uint256 takerFeePaid = uint256(navBefore - navAfterFill) - w.assets;
        emit log_named_uint("taker fee the vault paid on her execution (USDC)", takerFeePaid);
        assertGt(takerFeePaid, 20e6, "about 4.5 bps of 50,400 USD");

        // An ordinary move: HYPE slips 20 bps (0.2%) within the window, oracle and mark together.
        _setPx(249_500);
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        w = vault.withdrawal(id);
        assertTrue(w.resolved, "resolved");
        assertEq(w.assets, 0, "read as unfilled: cancelled in full");
        assertEq(vault.balanceOf(mallory), shares, "all her shares back, no charge kept");
        assertEq(uint64(_szi()), 224_000 - part, "but the position stays cut by her part");

        // She asks again at once, against the remaining 224 HYPE: the charge is a tenth of the first.
        vm.prank(mallory);
        uint256 id2 = vault.withdraw(shares, 0, 10, new uint32[](0));
        Withdrawal memory w2 = vault.withdrawal(id2);
        uint256 charge2 = shares * w2.price / 1e30 - w2.assets;
        emit log_named_uint("second request's closing charge (USDC)", charge2);
        _nextBlocks(_creditBlocks() + 2);
        vm.prank(keeper);
        vault.processWithdrawal(id2);
        _nextBlocks(1);
        vm.prank(keeper);
        vault.processWithdrawal(id2);
        assertTrue(vault.withdrawal(id2).paid, "paid the second time");
        assertLt(charge2 * 5, quotedCharge, "she paid under a fifth of the charge her exit was quoted");
        // Bob and the leader paid the taker fee on 90% of the position's close that nobody was charged for.
        emit log_named_uint("stayers' loss: taker fee uncharged (USDC)", takerFeePaid);
        emit log_named_uint("stayers' loss: charge they would have kept (USDC)", quotedCharge - charge2);
    }
}
