// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {NO_EXPOSURE_CAP_BPS} from "../../src/types/Constants.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {LateCoreWriter} from "../mocks/LateCoreWriter.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 12, R12-5: the R11-2 fix adds up the opening margins of ONE block (`openMarginInBlock`,
///         `openMarginBlock`) against the block-start reading of the free USDC and starts from zero in the next block.
///         A CoreWriter order shows in the positions and the withdrawable margin only once HyperCore has run it: "up
///         to a few seconds" (knowledge W5), which every other window of the vault takes as up to `coreCreditBlocks`
///         (10). While the orders of block N have not landed, block N+1 reads the same free USDC and the gate lets the
///         leader take the same headroom again; the headroom times the blocks before the landing comes out of what
///         the queue is owed. Here orders land ORDER_DELAY = 3 blocks late (`LateCoreWriter.setActionDelay`); the window is the
///         blocks between the leaver's closes landing (margin freed) and the `processWithdrawal` that asks for it.
///         Needs: HyperCore shows a fill at least two blocks after the order's block. The stock simulator shows it in
///         the next block, where the gate holds.
contract R12_QueueOwedAcrossBlocksTest is VaultTestBase {
    /// @dev Seconds (one block each on the simulator) a limit order lands after its block.
    uint256 internal constant ORDER_DELAY = 3;
    uint64 internal constant PX = 25e8;
    uint32 internal constant OTHER_PERP = 151;
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        LateCoreWriter(CORE_WRITER).setActionDelay(HLConstants.LIMIT_ORDER_ACTION, ORDER_DELAY);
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
        return vault.queueNeed() > cash ? vault.queueNeed() - cash : 0;
    }

    /// The leader's opening IOC on the other perp (HYPE is busy with the leaver's round).
    function _open(uint64 sz) internal returns (bool ok, bytes memory err) {
        vm.prank(leader);
        (ok, err) = address(vault)
            .call(abi.encodeCall(OpenVault.placeOrder, (OTHER_PERP, true, PX, sz, false, uint8(3), uint128(0))));
    }

    /// FIXED (review 12): the gate adds up the credit window's opening margins until the positions show them: the
    /// orders of the next blocks are refused while the first has not landed, and Bob is paid.
    function test_fixed_R12_5_openingsAcrossBlocks_refusedUntilTheyLand_leaverPaid() public {
        vm.prank(bob);
        uint256 id = vault.withdraw(18_000e18, 0, new uint32[](0));
        _nextBlocks(ORDER_DELAY);
        assertLt(uint64(_szi(HYPE_PERP)), 150_000, "his close landed: margin freed");
        // The round freed what the queue was short of and no more: the headroom for the leader comes from the
        // leader's own reduce-only sale of 40 HYPE (500 USD of margin at 2x), which lands ORDER_DELAY blocks later.
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, false, PX, 40e8, true, 3, 0);
        _nextBlocks(ORDER_DELAY + 1);
        uint256 missing = _missing();
        uint256 free = _free();
        uint256 room = free > missing ? free - missing : 0;
        assertGt(room, 300e6);
        // An order within the order cap whose margin (2x) takes most of the headroom: a second one does not fit.
        uint256 cap = uint256(vault.netAssets()) * vault.maxOrderNotionalBps() / 10_000;
        uint256 notional = Math.min(room * 18 / 10, cap * 9 / 10);
        uint64 sz = uint64(notional * 1e8 / 25e6 / 1e6 * 1e6);
        (bool ok1,) = _open(sz);
        assertTrue(ok1, "within the headroom");
        (bool ok2, bytes memory err2) = _open(sz);
        assertFalse(ok2, "the second is refused in the same block");
        assertEq(bytes4(err2), IOpenVault.QueueOwed.selector);
        _nextBlocks(1);
        assertEq(_szi(OTHER_PERP), 0, "nothing landed yet");
        (bool ok2b, bytes memory err2b) = _open(sz);
        assertFalse(ok2b, "refused a block later: the first order's margin is still on its way");
        assertEq(bytes4(err2b), IOpenVault.QueueOwed.selector);
        _nextBlocks(1);
        (bool ok3,) = _open(sz);
        assertFalse(ok3, "and again");
        _nextBlocks(ORDER_DELAY + _creditBlocks());
        assertGe(_free() + 1, missing, "the queue's USDC is still free on HyperCore");
        assertTrue(_processUntilPaid(vault, id, new uint32[](0), 10), "Bob is paid");
    }
}
