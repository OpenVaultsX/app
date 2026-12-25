// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";
import {RefusingCoreWriter} from "./RefusingCoreWriter.sol";

/// @notice Second review, MEDIUM 2: closing slippage a strict leaver's hold never paid, so the holders who stay paid
///         it and whoever filled the vault's closes at the edge of the band took it from them. Each close here fills
///         at the worst price its band allows (the price is moved to the band edge for one block and back), as it
///         would against a thin book or a counterparty that pulled its bids (knowledge W5).
///
///         (1) Spot sales were never measured (a round with no perp close refunded the hold in the same transaction,
///             before the sale ran). Fixed: a sale adds its notional at the oracle to what the round should add, its
///             token's balance to the positions hash, and the measurement reads spot USDC with the perp accounts.
///         (2) The hold was capped at 5% of the exit, so a measured cost above it was the stayers'. Fixed: the hold is
///             the whole worst case and a measured cost is charged in full; the 5% cap applies only to what an
///             unmeasured round keeps.
///         (3) The queue's perp -> spot move in the measured round's send block was booked in `perpOut` when sent;
///             refused (W6), the cost read 0. Fixed: no funds request at all while a measurement runs, and the
///             measurement reads perp and spot USD together, so a move between them changes nothing.
contract R2SocializedSlippageTest is VaultTestBase {
    uint8 internal constant IOC = 3;
    uint64 internal constant HYPE_SPOT = 107;
    uint32 internal constant HYPE_SPOT_ASSET = 10_107;
    uint64 internal constant HYPE_TOKEN = 150;

    function setUp() public override {
        super.setUp();
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), 25e6);
        vm.prank(owner);
        factory.setSpotMarket(HYPE_SPOT, HYPE_PERP, true);
    }

    /// @dev Strict vault on the site's defaults (2% close band, 0.1% close fee), no performance fee; leader seed 1,000,
    ///      Bob 20,000, Alice 20,000.
    function _vault(uint16 slippageBps, uint32 exposureBps, uint16 orderBps) internal returns (OpenVault vault) {
        VaultParams memory p = _params(TradingMode.Strict);
        p.markets = new uint32[](2);
        p.markets[0] = HYPE_PERP;
        p.markets[1] = HYPE_SPOT_ASSET;
        p.performanceFeeBps = 0;
        p.maxDrawdownBps = 10_000;
        p.closeSlippageBps = slippageBps;
        p.maxExposureBps = exposureBps;
        p.maxOrderNotionalBps = orderBps;
        vault = _createVault(p);
        _deposit(vault, bob, 20_000e6);
        _deposit(vault, alice, 20_000e6);
    }

    function _quiet() internal {
        _nextBlocks(_creditBlocks() + 2);
        vm.warp((block.timestamp / 1 hours + 1) * 1 hours + 600);
    }

    function _value(OpenVault vault, address who) internal view returns (uint256) {
        return vault.balanceOf(who) * vault.sharePrice() / 1e30;
    }

    function _drive(OpenVault vault) internal {
        for (uint256 i = 0; i < 30 && vault.totalOwed() > 0; i++) {
            for (uint256 id = 0; id < vault.nextWithdrawalId(); id++) {
                vm.prank(keeper);
                try vault.processWithdrawal(id, new uint32[](0)) {} catch {}
            }
            _nextBlocks(2);
        }
        assertEq(vault.totalOwed(), 0, "all paid");
    }

    /// @dev Cost of the CloseCostSettled event for `id` among the logs recorded since the last `vm.recordLogs()`.
    function _settledCost(uint256 id) internal view returns (bool found, uint256 cost, uint256 refund) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i = 0; i < logs.length; i++) {
            if (
                logs[i].topics.length > 1 && logs[i].topics[0] == IOpenVault.CloseCostSettled.selector
                    && uint256(logs[i].topics[1]) == id
            ) {
                (cost, refund,) = abi.decode(logs[i].data, (uint256, uint256, uint256));
                found = true;
            }
        }
    }

    /// @dev The leader's perp long of `size` (1e8 units) at 25, through the vault's own IOCs of at most `per` each.
    function _long(OpenVault vault, uint32 leverage, uint64 size, uint64 per) internal {
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, leverage);
        for (uint64 done = 0; done < size; done += per) {
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, true, 25.2e8, per, false, IOC, 0);
            _nextBlocks(1);
        }
    }

    /// @notice (1) A vault holding 600 HYPE spot tokens (15,000 USD) and no perp. Alice exits (~49% of the vault).
    ///         Was: her hold on the 7,300 USD token slice was refunded in the withdrawal itself, and the sale's fill 2%
    ///         under the oracle (146 USD) was paid by Bob and the leader. Fixed: the sale is measured (USDC gained
    ///         against its tokens' oracle value) and charged to Alice; the stayers are unaffected.
    function test_fixed_spotSale_measured_leaverPaysTheSlippage() public {
        OpenVault vault = _vault(200, 30_000, 5000);
        vm.prank(leader);
        vault.moveUsdc(15_500e6, false);
        _nextBlocks(1);
        vm.prank(leader);
        vault.placeOrder(HYPE_SPOT_ASSET, true, 25.2e8, 600e8, false, IOC, 0);
        _nextBlocks(1);
        assertEq(PrecompileLib.spotBalance(address(vault), HYPE_TOKEN).total, 600e8, "600 HYPE held");
        _quiet();

        uint256 stayersWorth = _value(vault, bob) + _value(vault, leader);
        uint256 shares = vault.balanceOf(alice);
        vm.recordLogs();
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        (bool settled,,) = _settledCost(id);
        assertFalse(settled, "not settled before the sale ran");
        assertGt(vault.totalHeld(), 140e6, "the worst case on the token slice held");

        // The sale lands at the band edge (24.5 against the 25 oracle).
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), 24.5e6);
        _nextBlocks(1);
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), 25e6);
        uint256 sold = 600e8 - PrecompileLib.spotBalance(address(vault), HYPE_TOKEN).total;
        assertGt(sold, 290e8, "her share of the tokens sold");
        vm.recordLogs();
        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));
        uint256 cost;
        (settled, cost,) = _settledCost(id);
        assertTrue(settled, "measured");
        uint256 slippage = sold * 5e5 / 1e8; // 0.5 USD a token, 6 decimals
        emit log_named_decimal_uint("sale slippage at the band edge  ", slippage, 6);
        emit log_named_decimal_uint("charged to Alice                ", cost, 6);
        assertGe(cost, slippage, "the leaver pays the sale's slippage");
        _drive(vault);
        uint256 stayersNow = _value(vault, bob) + _value(vault, leader);
        emit log_named_decimal_uint(
            "stayers' loss                   ", stayersWorth - Math.min(stayersWorth, stayersNow), 6
        );
        assertGe(stayersNow + 2e6, stayersWorth, "the stayers are unaffected");
    }

    /// @notice Control for (1): the same 2% band-edge fill on a perp close is measured and charged to Alice, as the
    ///         hold intends; the stayers are unaffected.
    function test_control_perpClose_sameSlippage_chargedToLeaver() public {
        OpenVault vault = _vault(200, 30_000, 5000);
        _long(vault, 5, 600e8, 600e8);
        _quiet();
        uint256 stayersWorth = _value(vault, bob) + _value(vault, leader);
        uint256 shares = vault.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        CoreSimulatorLib.setMarkPx(HYPE_PERP, 245_000);
        _nextBlocks(1);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        vm.recordLogs();
        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));
        (bool settled, uint256 cost,) = _settledCost(id);
        assertTrue(settled);
        emit log_named_decimal_uint("perp close slippage charged     ", cost, 6);
        assertGt(cost, 140e6, "the leaver pays the slippage");
        _drive(vault);
        uint256 stayersNow = _value(vault, bob) + _value(vault, leader);
        assertGe(stayersNow + 5e6, stayersWorth, "stayers unaffected");
    }

    /// @notice (2) closeSlippageBps 300 and ~7.8x exposure (a vault created with maxExposureBps 10x). Alice's exit
    ///         closes 156,000 USD of notional; its close fills 3% under the mark. Was: the hold was capped at 5% of
    ///         her ~20,000 exit and the stayers paid ~3,700 of her closing cost. Fixed: the whole worst case is held
    ///         (~4,760) and the measured cost (~4,700) is charged in full; the stayers are unaffected.
    function test_fixed_holdNotCapped_measuredCostChargedInFull() public {
        OpenVault vault = _vault(300, 100_000, 10_000);
        _long(vault, 20, 12_800e8, 1600e8); // 320,000 USD on ~41,000
        _quiet();
        uint256 stayersWorth = _value(vault, bob) + _value(vault, leader);
        uint256 aliceWorth = _value(vault, alice);
        uint256 shares = vault.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        uint256 held = vault.totalHeld();
        assertGt(held, aliceWorth * 20 / 100, "the whole worst case held, not 5% of the exit");
        assertEq(vault.closeCost(id).keep, aliceWorth * 5 / 100, "only an unmeasured round's keep is capped at 5%");

        CoreSimulatorLib.setMarkPx(HYPE_PERP, 242_500); // the close's limit: 25 x 0.97
        _nextBlocks(1);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        vm.recordLogs();
        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));
        (bool settled, uint256 cost,) = _settledCost(id);
        assertTrue(settled, "measured");
        _drive(vault);

        uint256 closed = 12_800e8 - uint256(uint64(PrecompileLib.position(address(vault), HYPE_PERP).szi)) * 1e6;
        uint256 slippage = closed * 75e4 / 1e8; // 0.75 USD a unit
        uint256 stayersNow = _value(vault, bob) + _value(vault, leader);
        emit log_named_decimal_uint("close slippage at the band edge ", slippage, 6);
        emit log_named_decimal_uint("charged to Alice                ", cost, 6);
        assertGe(cost, slippage, "the measured cost charged in full");
        assertLt(cost, held, "within the hold");
        assertGe(stayersNow + 5e6, stayersWorth, "the stayers are unaffected");
    }

    /// @notice (3) The control's exit again with HyperCore refusing every USD class transfer (W6). Was: the queue's
    ///         perp -> spot move in the measured round's send block was booked as moved, the measured cost read 0 and
    ///         the 146 USD of slippage fell on the stayers. Fixed: no transfer is sent while the measurement runs (none
    ///         in the round's block), the cost is measured in full, and the stayers are unaffected.
    function test_fixed_refusedTransfer_cannotZeroTheCost() public {
        OpenVault vault = _vault(200, 30_000, 5000);
        _long(vault, 5, 600e8, 600e8);
        _quiet();
        uint256 stayersWorth = _value(vault, bob) + _value(vault, leader);

        vm.etch(CORE_WRITER, type(RefusingCoreWriter).runtimeCode);
        RefusingCoreWriter(CORE_WRITER).setRefuseKind(HLConstants.USD_CLASS_TRANSFER_ACTION);
        uint256 shares = vault.balanceOf(alice);
        vm.recordLogs();
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        assertEq(_transfersSent(vm.getRecordedLogs(), address(vault)), 0, "no perp USD moved while measuring");
        assertEq(vault.measuring(), id + 1);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, 245_000);
        _nextBlocks(1);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        RefusingCoreWriter(CORE_WRITER).setRefuseKind(0);

        vm.recordLogs();
        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));
        (bool settled, uint256 cost,) = _settledCost(id);
        assertTrue(settled, "measured: positions where the closes leave them");
        emit log_named_decimal_uint("charged to Alice                ", cost, 6);
        assertGt(cost, 140e6, "the slippage charged in full");
        _drive(vault);
        uint256 stayersNow = _value(vault, bob) + _value(vault, leader);
        assertGe(stayersNow + 5e6, stayersWorth, "the stayers are unaffected");
    }

    /// @notice (3), the refusal before the measurement: the queue's move is refused in the block before Alice's exit.
    ///         The round waits until that block's actions have surely run (`coreCreditBlocks`) and measures from
    ///         then: perp and spot USD are read together, so whether the move ran or not changes nothing; charged in
    ///         full.
    function test_fixed_refusedTransferBeforeTheRound_measuredAfterIt() public {
        OpenVault vault = _vault(200, 30_000, 5000);
        _long(vault, 5, 600e8, 600e8);
        // Bob's small exit asks HyperCore for USDC (a perp -> spot move and a bridge), which HyperCore refuses.
        _quiet();
        vm.etch(CORE_WRITER, type(RefusingCoreWriter).runtimeCode);
        RefusingCoreWriter(CORE_WRITER).setRefuseKind(HLConstants.USD_CLASS_TRANSFER_ACTION);
        uint256 bobShares = vault.balanceOf(bob) / 100;
        vm.prank(bob);
        vault.withdraw(bobShares, 0, new uint32[](0));
        _nextBlocks(_creditBlocks() + 1);
        RefusingCoreWriter(CORE_WRITER).setRefuseKind(0);
        uint256 stayersWorth = _value(vault, bob) + _value(vault, leader);

        uint256 shares = vault.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        for (uint256 i = 0; i < 2 * _creditBlocks(); i++) {
            (, bool out) = vault.closedInRound(id, HYPE_PERP);
            if (out) break;
            _nextBlocks(1);
            vm.prank(keeper);
            vault.processWithdrawal(id, new uint32[](0));
        }
        CoreSimulatorLib.setMarkPx(HYPE_PERP, 245_000);
        _nextBlocks(1);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        vm.recordLogs();
        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));
        (bool settled, uint256 cost,) = _settledCost(id);
        assertTrue(settled);
        assertGt(cost, 140e6, "the slippage charged in full");
        _drive(vault);
        assertGe(_value(vault, bob) + _value(vault, leader) + 5e6, stayersWorth, "the stayers are unaffected");
    }

    /// @dev Number of USD class transfers `vault` sent in `logs`.
    function _transfersSent(Vm.Log[] memory logs, address vault) internal pure returns (uint256 n) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] != RawAction.selector || address(uint160(uint256(logs[i].topics[1]))) != vault) {
                continue;
            }
            bytes memory data = abi.decode(logs[i].data, (bytes));
            if (uint8(data[3]) == uint8(HLConstants.USD_CLASS_TRANSFER_ACTION)) n++;
        }
    }
}

library Math {
    function min(uint256 a, uint256 b) internal pure returns (uint256) {
        return a < b ? a : b;
    }
}
