// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {NO_EXPOSURE_CAP_BPS} from "../../src/types/Constants.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";
import {LateOrderCoreWriter, ORDER_DELAY} from "./LateOrderCoreWriter.sol";

/// @notice Review 12, R12-5: the R11-2 fix adds up the opening margins of ONE block (`openMarginInBlock`,
///         `openMarginBlock`) against the block-start reading of the free USDC and starts from zero in the next block.
///         A CoreWriter order shows in the positions and the withdrawable margin only once HyperCore has run it: "up
///         to a few seconds" (knowledge W5), which every other window of the vault takes as up to `coreCreditBlocks`
///         (10). While the orders of block N have not landed, block N+1 reads the same free USDC and the gate lets the
///         leader take the same headroom again; the headroom times the blocks before the landing comes out of what
///         the queue is owed. Here orders land ORDER_DELAY = 3 blocks late (`LateOrderCoreWriter`); the window is the
///         blocks between the leaver's closes landing (margin freed) and the `processWithdrawal` that asks for it.
///         Needs: HyperCore shows a fill at least two blocks after the order's block. The stock simulator shows it in
///         the next block, where the gate holds.
contract R12_QueueOwedAcrossBlocksTest is VaultTestBase {
    uint64 internal constant PX = 25e8;
    uint32 internal constant OTHER_PERP = 151;
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        vm.etch(CORE_WRITER, type(LateOrderCoreWriter).runtimeCode);
        hyperCore.registerPerpAssetInfo(
            OTHER_PERP,
            PrecompileLib.PerpAssetInfo({
                coin: "TEST", marginTableId: 52, szDecimals: 2, maxLeverage: 10, onlyIsolated: false
            })
        );
        VaultParams memory p = _params(TradingMode.Strict);
        p.performanceFeeBps = 0;
        p.maxExposureBps = NO_EXPOSURE_CAP_BPS;
        p.markets = new uint32[](2);
        p.markets[0] = HYPE_PERP;
        p.markets[1] = OTHER_PERP;
        vault = _createVault(p);
        _deposit(vault, bob, 20_000e6);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 2);
        _mockOraclePx(OTHER_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(OTHER_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), OTHER_PERP, 2);
        // 1,500 HYPE long at 25 (37,500 USD) at 2x: 18,750 margin used of the 21,000, 2,250 free.
        for (uint256 i = 0; i < 3; i++) {
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, true, PX, 400e8, false, 3, 0);
        }
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, 300e8, false, 3, 0);
        _nextBlocks(ORDER_DELAY + _creditBlocks());
        assertEq(_szi(HYPE_PERP), 150_000, "1,500 HYPE long");
    }

    function _szi(uint32 perp) internal view returns (int64) {
        return PrecompileLib.position(address(vault), perp).szi;
    }

    function _free() internal view returns (uint256) {
        return PrecompileLib.spotBalance(address(vault), 0).total / 100 + PrecompileLib.withdrawable(address(vault));
    }

    function _missing() internal view returns (uint256) {
        uint256 cash = usdc.balanceOf(address(vault));
        return vault.totalOwed() > cash ? vault.totalOwed() - cash : 0;
    }

    /// The leader's opening IOC on the other perp (HYPE is busy with the leaver's round).
    function _open(uint64 sz) internal returns (bool ok, bytes memory err) {
        vm.prank(leader);
        (ok, err) = address(vault)
            .call(abi.encodeCall(OpenVault.placeOrder, (OTHER_PERP, true, PX, sz, false, uint8(3), uint128(0))));
    }

    function test_R12_5_openingsAcrossBlocksTakeTheQueuesMargin_leaverUnpaidUntilTheOverdueStop() public {
        // Bob takes 18,000 of his 20,000 out: 85.7% of the position closes (lands ORDER_DELAY blocks later); the
        // request brings the 2,250 free USDC to HyperEVM; about 15,700 is owed beyond it until the closes land.
        vm.prank(bob);
        uint256 id = vault.withdraw(18_000e18, 0, 10, new uint32[](0));
        _nextBlocks(ORDER_DELAY);
        assertLt(uint64(_szi(HYPE_PERP)), 150_000, "his close landed: margin freed");
        uint256 missing = _missing();
        uint256 free = _free();
        uint256 room = free - missing;
        emit log_named_uint("owed beyond HyperEVM (USDC)", missing);
        emit log_named_uint("free USDC on HyperCore once his close landed", free);
        emit log_named_uint("headroom the gate allows (USDC)", room);
        assertGt(room, 300e6);

        // Block N: an order whose margin (notional / 2) is under the headroom passes; a second one in the same block
        // is refused (R11-2 holds within a block).
        // 90% of the headroom as margin: notional 2x it at 25 USD a unit, as size (1e8 x units, whole 0.01 units).
        uint64 sz = uint64(room * 8 * 9 / 10 / 1e6 * 1e6);
        (bool ok1, bytes memory err1) = _open(sz);
        if (!ok1) emit log_named_bytes("first order error", err1);
        assertTrue(ok1, "within the headroom");
        (bool ok2, bytes memory err2) = _open(sz);
        assertFalse(ok2, "the second is refused in the same block");
        assertEq(bytes4(err2), IOpenVault.QueueOwed.selector);

        // Blocks N+1 and N+2: the first has not landed (W5); the block-start reading is unchanged: both pass.
        _nextBlocks(1);
        assertEq(_szi(OTHER_PERP), 0, "nothing landed yet");
        (bool ok2b,) = _open(sz);
        assertTrue(ok2b, "the same order passes a block later");
        _nextBlocks(1);
        (bool ok3,) = _open(sz);
        assertTrue(ok3, "and again");

        // They land: three times the headroom is margin now, twice the headroom of it the queue's.
        _nextBlocks(ORDER_DELAY + _creditBlocks());
        uint256 freeAfter = _free();
        emit log_named_uint("free USDC on HyperCore after the leader's three orders", freeAfter);
        assertLt(freeAfter, missing, "short of what Bob is owed");

        // Bob's withdrawal resolves (his closes filled) but HyperCore cannot free what it needs: unpaid.
        vm.prank(keeper);
        vault.processWithdrawal(id);
        _nextBlocks(2);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        assertTrue(vault.withdrawal(id).resolved);
        assertFalse(vault.withdrawal(id).paid, "unpaid: the vault holds less than his amount");
        uint256 shortfall = _missing();
        emit log_named_uint("Bob's shortfall (USDC)", shortfall);
        assertGt(shortfall, room * 3 / 2, "about twice the headroom is stuck");

        // A day later anyone stops the vault for it.
        vm.warp(block.timestamp + 1 days + 1);
        vm.prank(keeper);
        vault.triggerEmergency(id, new uint32[](0), new uint32[](0), new uint64[](0));
        assertTrue(vault.emergency(), "overdue stop");
    }
}
