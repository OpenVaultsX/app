// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams, Withdrawal} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 11, R11-5: what filled of a withdrawal's closes is read from the position's size change since the
///         send (`CoreOrders.filled`, knowledge W5), so any other trade on that market inside the window is booked
///         as the leaver's fill. A leader (strict mode, a reduce-only IOC within the band) or an Agent-mode key can
///         (a) make a close that did NOT fill read as filled by selling the slice at the market: the leaver is paid
///         the pre-move price while the vault sold after the move; or (b) make a close that DID fill read as unfilled
///         by buying the slice back: the leaver's shares come back uncharged while the vault paid the round trip.
///         Setup as R10_ModelA: leader 1,000 + Bob 1,000 + Mallory 18,000, long 2,240 HYPE at 25 at 20x.
contract R11_FillReadFromPositionsTest is VaultTestBase {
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
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 20);
        for (uint256 i = 0; i < 7; i++) {
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, true, PX, 320e8, false, 3, 0);
            _nextBlocks(1);
        }
        _nextBlocks(_creditBlocks() + 1);
        assertEq(_szi(), 224_000, "2,240 HYPE long");
    }

    function _szi() internal view returns (int64) {
        return PrecompileLib.position(address(vault), HYPE_PERP).szi;
    }

    function _value(address who) internal view returns (uint256) {
        int256 nav = vault.netAssets();
        return nav <= 0 ? 0 : vault.balanceOf(who) * uint256(nav) / vault.totalSupply();
    }

    function _setPx(uint64 raw) internal {
        _mockOraclePx(HYPE_PERP, raw);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, raw);
    }

    /// FIXED (R11-5, review 12): the leader's sale on the market while Mallory's close is out is recorded, so her
    /// slice resolves from the band alone; the market is 3% under her 10 bps band, so she is cancelled with her
    /// shares back whatever the position shows. (A sale from the account itself, as an Agent key would, reads the
    /// same in Agent mode: the band gates the position's fall there.)
    function test_fixed_R11_5a_leaderSellsIntoTheCrash_leaverReadByTheBand_cancelled() public {
        uint256 bobBefore = _value(bob);
        uint256 shares = vault.balanceOf(mallory);
        vm.prank(mallory);
        uint256 id = vault.withdraw(shares, 0, 10, new uint32[](0));
        Withdrawal memory w = vault.withdrawal(id);
        _setPx(242_500); // 24.25: her sell at 24.975 does not fill
        _nextBlocks(1);
        assertEq(_szi(), 224_000, "her close did not fill");
        uint64 part = uint64(uint256(224_000) * w.closeNum / w.closeDen);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, false, 2401e6, uint64(part) * 1e6, true, 3, 0); // allowed, recorded
        _nextBlocks(1);
        assertEq(uint64(_szi()), 224_000 - part, "the leader's sale cut the position by her part");
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        w = vault.withdrawal(id);
        assertTrue(w.resolved && w.assets == 0, "cancelled: the band says her close could not have filled");
        assertEq(vault.balanceOf(mallory), shares, "her shares are back");
        assertApproxEqRel(
            _value(mallory) * 1e18 / shares, _value(bob) * 1e18 / vault.balanceOf(bob), 1e12, "the same price per share"
        );
        assertLt(_value(bob), bobBefore, "Bob carries the market's fall");
    }

    /// FIXED (R11-5, review 12): Bob's close fills; the leader's buy-back on that market is recorded, so his slice is
    /// read from the band alone: the market held, he is paid as quoted and charged; the position is back where it
    /// was, at the leader's own cost.
    function test_fixed_R11_5b_leaderBuysBackInTheWindow_leaverReadByTheBand_paid() public {
        uint256 shares = vault.balanceOf(bob);
        vm.prank(bob);
        uint256 id = vault.withdraw(shares, 0, 200, new uint32[](0));
        uint256 owed = vault.withdrawal(id).assets;
        _nextBlocks(1);
        uint64 part = 224_000 - uint64(_szi());
        assertGt(part, 0, "his close filled");
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, uint64(part) * 1e6, false, 3, 0); // allowed, recorded
        _nextBlocks(1);
        assertEq(_szi(), 224_000, "bought back");
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        assertTrue(vault.withdrawal(id).resolved);
        assertEq(vault.withdrawal(id).assets, owed, "read by the band (the market held): paid as quoted");
        assertEq(vault.balanceOf(bob), 0, "no shares back");
    }
}
