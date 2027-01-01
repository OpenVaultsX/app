// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../../src/OpenVault.sol";
import {PlatformTunables, TradingMode} from "../../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../../utils/VaultTestBase.sol";

/// @notice Review 5, finding 2 (fixed: the fee is priced at the withdrawal price). The trading fee burnt the leader's
///         shares at the plain NAV (held perps at the mark), while a withdrawal is priced with held perps at the side
///         worse for the leaver (`markSkew.down`). So when the mark sat above the oracle on a long, the leader took
///         `fee` USDC out of the vault for fewer shares than any withdrawer would have to burn for it, and the other
///         holders' withdrawal price fell by `fee x down / nav` per share-unit: the one path on which a pushed mark
///         paid a leaver out of the holders who stayed.
///
///         Now the fee takes the leader's shares at the withdrawal price (`nav - down`, `quotePrices`), rounded up,
///         and nothing leaves the vault: both prices are the same to the wei after the fee, and the shares taken are
///         more than the mark price alone would have taken.
contract TradeFeePriceRegressionTest is VaultTestBase {
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        CoreSimulatorLib.forceAccountActivation(builder);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        PlatformTunables memory t = factory.tunables();
        t.platformTradeFeeBps = 10;
        vm.prank(owner);
        factory.setTunables(t);
        vault = _createVault(TradingMode.Strict);
        _deposit(vault, alice, 1000e6);
        _openHypeLong(vault, 40e8);
        _nextBlocks(_creditBlocks() + 1);
    }

    function _withdrawalPrice() internal view returns (uint256 p) {
        (, p) = vault.quotePrices();
    }

    /// @dev A sized opening IOC under the mark (never fills), charged on its own notional (about 100 USD).
    function _feeOrder() internal {
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, 24.875e8, 4e8, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
    }

    /// @dev The fee the next order charges and the shares it takes at the mark price and at the withdrawal price.
    function _quote() internal view returns (uint256 fee, uint256 atMark, uint256 atWithdrawal) {
        uint256 supply = vault.totalSupply();
        uint256 nav = uint256(vault.netAssets());
        fee = Math.mulDiv(99.5e6 * 10, vault.balanceOf(leader), 10_000 * supply);
        atMark = Math.mulDiv(fee, supply, nav, Math.Rounding.Ceil);
        // The gap between mark and oracle (raw, 4 decimals) times the position (size units, 2 decimals): USD with 6.
        uint256 gap = (uint256(PrecompileLib.markPx(HYPE_PERP)) - HYPE_ORACLE_RAW)
            * uint256(uint64(PrecompileLib.position(address(vault), HYPE_PERP).szi));
        atWithdrawal = Math.mulDiv(fee, supply, nav - gap, Math.Rounding.Ceil);
    }

    function test_fixed_markAboveOracleOnALong_feePricedAtTheWithdrawalPrice_othersUnchanged() public {
        // Mark 5% over the oracle: the NAV (at the mark) is up by 5% of the position, `down` is that gap.
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW * 105 / 100);
        uint256 before = _withdrawalPrice();
        uint256 mid = vault.sharePrice();
        assertGt(mid, before, "the withdrawal price is under the mark price");
        (uint256 fee, uint256 atMark, uint256 atWithdrawal) = _quote();
        assertGt(atWithdrawal, atMark, "the withdrawal price asks more shares for the fee than the mark price");
        uint256 leaderBefore = vault.balanceOf(leader);
        uint256 aliceBefore = vault.balanceOf(alice) * before / vault.PRICE_SCALE();
        _feeOrder();
        assertEq(_withdrawalPrice(), before, "the holders' withdrawal price is the same to the wei");
        assertEq(vault.sharePrice(), mid, "the mark price too");
        assertEq(leaderBefore - vault.balanceOf(leader), atWithdrawal, "the fee took shares at the withdrawal price");
        assertEq(vault.balanceOf(alice) * _withdrawalPrice() / vault.PRICE_SCALE(), aliceBefore, "Alice: the same");
        assertGe(Math.mulDiv(atWithdrawal, before, vault.PRICE_SCALE()) + 1, fee, "worth the fee to a leaver");
    }

    function test_markAtOracle_noEffect() public {
        uint256 before = _withdrawalPrice();
        (, uint256 atMark, uint256 atWithdrawal) = _quote();
        assertEq(atWithdrawal, atMark, "with mark at oracle the two prices are one");
        _feeOrder();
        assertEq(_withdrawalPrice(), before, "with mark at oracle the withdrawal price holds to the wei");
    }
}
