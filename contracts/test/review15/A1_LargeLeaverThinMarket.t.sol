// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {PlatformTunables, TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Attack A1 (pay at fulfilment): a large leaver on a thin market. Alice holds 80% of a strict vault whose
///         HYPE long uses the margin at 5x; she leaves. Her closing rounds fill at the edge of the market's band (the
///         book sits 2% under the mark in every landing block), over several rounds. The stayers (the leader, Bob) bear only their pro-rata share of the market's fall plus the part of
///         the extra closing cost that her charge did not cover, pro rata too: the charge she pays (band + taker +
///         close fee on her share of the position) is what the fills at the band's edge cost, so their loss is no
///         more than had she stayed. Account mock: `HlAccountSim` (the whole PnL in the account value).
contract A1_LargeLeaverThinMarketTest is VaultTestBase {
    OpenVault internal vault;
    uint64 internal constant PX0 = HYPE_ORACLE_RAW; // 25.0000

    function setUp() public override {
        super.setUp();
        VaultParams memory p = _params(TradingMode.Strict);
        p.performanceFeeBps = 0;
        vault = _createVault(p);
        _deposit(vault, bob, 2000e6);
        _deposit(vault, alice, 12_000e6);
        _setPx(PX0);
        _open(vault, HYPE_PERP, PX0, 26e8, 600e8, true);
        _nextBlocks(_creditBlocks() + 1);
        _useAllMargin(vault);
    }

    function _setPx(uint64 raw) internal {
        _mockOraclePx(HYPE_PERP, raw);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, raw);
    }

    function _value(address who) internal view returns (uint256) {
        int256 nav = vault.netAssets();
        return nav <= 0 ? 0 : vault.balanceOf(who) * uint256(nav) / vault.totalSupply();
    }

    function _notional() internal view returns (uint256) {
        return uint256(uint64(PrecompileLib.position(address(vault), HYPE_PERP).szi)) * PX0;
    }

    struct Run {
        uint256 bob0;
        uint256 leader0;
        uint256 supply0;
        uint256 notional0;
        uint256 shares;
        uint256 id;
        uint256 charge;
        uint256 extraCost;
        uint256 rounds;
        uint64 px;
    }

    /// Each landing block has the book at the band's edge (2% under the mark the round was priced at): every fill
    /// costs the vault 2% of what it closes. Alice is paid round by round at the price of each moment.
    function test_A1_largeLeaverOnAThinMarket_stayersBearTheirShareOnly() public {
        Run memory r;
        r.bob0 = _value(bob);
        r.leader0 = _value(leader);
        r.supply0 = vault.totalSupply();
        r.notional0 = _notional();
        r.shares = vault.balanceOf(alice);
        vm.prank(alice);
        r.id = vault.withdraw(r.shares, 0, new uint32[](0));
        r.charge = r.shares * vault.withdrawal(r.id).charge / 1e30;
        r.px = PX0;
        for (; r.rounds < 12 && !_paid(vault, r.id); r.rounds++) {
            // The round's orders land against a book 2% under the mark: a fill at the band's edge, 2% worse than
            // the mark the slice was counted at.
            int64 before = PrecompileLib.position(address(vault), HYPE_PERP).szi;
            CoreSimulatorLib.setMarkPx(HYPE_PERP, r.px * 9801 / 10_000);
            _nextBlocks(1);
            CoreSimulatorLib.setMarkPx(HYPE_PERP, r.px);
            r.extraCost += uint256(uint64(before - PrecompileLib.position(address(vault), HYPE_PERP).szi)) * r.px * 2
            / 100;
            _nextBlocks(_creditBlocks() + 1);
            vm.prank(keeper);
            vault.processWithdrawal(r.id, new uint32[](0));
        }
        assertTrue(_paid(vault, r.id), "paid over the rounds");
        assertGt(r.rounds, 1, "several rounds");
        _check(r);
    }

    /// The market's fall and the fills' extra cost are everyone's, pro rata, while the leaver's shares wait; her
    /// charge covers the extra cost as far as it goes. The stayers lose no more than their share of all that.
    function _check(Run memory r) internal {
        uint256 fall = uint256(uint64(PrecompileLib.position(address(vault), HYPE_PERP).szi)) * (PX0 - r.px);
        uint256 uncovered = r.extraCost > r.charge ? r.extraCost - r.charge : 0;
        uint256 loss = fall + uncovered;
        emit log_named_uint("rounds", r.rounds);
        emit log_named_uint("Alice paid", vault.withdrawal(r.id).paidAssets);
        emit log_named_uint("her charge", r.charge);
        emit log_named_uint("extra cost of the band-edge fills", r.extraCost);
        emit log_named_uint("not covered by the charge", uncovered);
        emit log_named_uint("Bob before", r.bob0);
        emit log_named_uint("Bob after", _value(bob));
        emit log_named_uint("leader before", r.leader0);
        emit log_named_uint("leader after", _value(leader));
        uint256 bobLoss = r.bob0 > _value(bob) ? r.bob0 - _value(bob) : 0;
        assertLe(bobLoss, loss * vault.balanceOf(bob) / r.supply0 + 1e6, "Bob bears his share only");
        uint256 leaderLoss = r.leader0 > _value(leader) ? r.leader0 - _value(leader) : 0;
        assertLe(leaderLoss, loss * vault.balanceOf(leader) / r.supply0 + 1e6, "the leader too");
    }
}
