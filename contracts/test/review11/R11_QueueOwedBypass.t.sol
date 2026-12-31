// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {NO_EXPOSURE_CAP_BPS} from "../../src/types/Constants.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 11, R11-2: the QueueOwed gate (`OpenVaultOps._requireQueueCovered`) is skipped whenever
///         `lastFundsRequestBlock == block.number`, on the reasoning that the request in that block asked the queue's
///         USDC back before the order. But the leader's own `withdrawFromCore(usd)` sets the same flag for any
///         amount, 1 unit included, and asks nothing for the queue. So: `withdrawFromCore(1)` + `placeOrder` in one
///         block opens with the margin the queue is owed, which the gate alone refuses in the next block. Setup as
///         QueueOwed.t.sol (strict, no exposure cap, 4.5x at 5x so the free margin after the closes is the leaver's).
contract R11_QueueOwedBypassTest is VaultTestBase {
    uint64 internal constant PX = 25e8;
    /// @dev A second listed perp, so the leader's new positions do not touch the market Mallory's closes are read
    ///      from (see R11_FillReadFromPositions for what they would do to that reading).
    uint32 internal constant OTHER = HYPE_PERP + 1;
    address internal mallory = makeAddr("mallory");
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        VaultParams memory p = _params(TradingMode.Strict);
        p.performanceFeeBps = 0;
        p.maxExposureBps = NO_EXPOSURE_CAP_BPS;
        hyperCore.registerPerpAssetInfo(
            OTHER,
            PrecompileLib.PerpAssetInfo({
                coin: "OTHER", marginTableId: 52, szDecimals: 2, maxLeverage: 10, onlyIsolated: false
            })
        );
        p.markets = new uint32[](2);
        p.markets[0] = HYPE_PERP;
        p.markets[1] = OTHER;
        vault = _createVault(p);
        _mockOraclePx(OTHER, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(OTHER, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), OTHER, 5);
        _deposit(vault, bob, 1000e6);
        _fund(mallory, 100_000e6);
        _approveVault(vault, mallory);
        _deposit(vault, mallory, 18_000e6);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 5);
        _openLong(vault, HYPE_PERP, HYPE_ORACLE_RAW, 26e8, 3600e8);
        _nextBlocks(_creditBlocks() + 1);
    }

    function _coreFree() internal view returns (uint256) {
        PrecompileLib.SpotBalance memory spot = PrecompileLib.spotBalance(address(vault), 0);
        return (spot.total > spot.hold ? spot.total - spot.hold : 0) / 100 + PrecompileLib.withdrawable(address(vault));
    }

    function _missing() internal view returns (uint256) {
        uint256 cash = usdc.balanceOf(address(vault));
        return vault.totalOwed() > cash ? vault.totalOwed() - cash : 0;
    }

    /// One block, many opening orders each at the order cap (50% of A, which leaves the owed USDC out): each is
    /// checked against the same block-start reading and passes while `free >= missing + its margin`; together they
    /// take the queue's USDC. Then, with the gate now refusing every opening order, the leader's `withdrawFromCore(1)`
    /// flags the block and the next order passes untested.
    /// FIXED (R11-2): the block's opening orders are counted together against one reading of the free USDC
    /// (`openMarginInBlock`), and a funds request of the block no longer skips the gate (what it asks back is the
    /// queue's own, so it cancels out of the check). Twenty orders at the cap in one block stop at the queue's
    /// margin; one unit asked back opens nothing.
    function test_fixed_R11_2_sameBlockOrdersStopAtTheQueuesMargin_oneUnitRequestOpensNothing() public {
        uint256 shares = vault.balanceOf(mallory);
        vm.prank(mallory);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        _nextBlocks(2);
        uint256 missing = _missing();
        // The round freed what the queue was short of, less the fill's fee (0.045%).
        assertGe(_coreFree(), missing - missing / 1000, "the round freed what she is owed, less the fill's fee");
        missing = Math.min(missing, _coreFree());

        uint64 size = uint64(uint256(vault.netAssets()) * 4900 / 10_000 * 1e8 / 25e6);
        uint256 sent;
        bool refused;
        for (uint256 i = 0; i < 20 && !refused; i++) {
            vm.prank(leader);
            try vault.placeOrder(OTHER, true, PX, size, false, 3, 0) {
                sent++;
            } catch (bytes memory err) {
                assertEq(bytes4(err), IOpenVault.QueueOwed.selector);
                refused = true;
            }
        }
        assertTrue(refused && sent < 20, "the block's orders together stop at the queue's margin");
        emit log_named_uint("opening orders accepted in one block", sent);

        // (b) One unit asked back in the same block opens nothing.
        vm.prank(leader);
        vault.withdrawFromCore(1);
        assertEq(vault.lastFundsRequestBlock(), block.number);
        uint256 missingNow = _missing();
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.QueueOwed.selector, missingNow));
        vault.placeOrder(OTHER, true, PX, size, false, 3, 0);

        _nextBlocks(1);
        assertGe(_coreFree() + 1, missing, "after they landed the queue's USDC is still free");
        _nextBlocks(_creditBlocks());
        assertTrue(_processUntilPaid(vault, id, new uint32[](0), 6), "Mallory is paid");
    }
}
