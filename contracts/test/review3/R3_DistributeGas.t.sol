// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {VmSafe} from "forge-std/Vm.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {OracleStub} from "../audit/M9_MarketsFitASmallBlock.t.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 3: chain-gas estimate (the M9 method: precompile reads at 2000 + 65 per byte, 30k per CoreWriter
///         action, 40k more per Circle USDC transfer) of the first `distribute` call after a stop in the M9 vault (67
///         listed, 22 perps + 8 tokens held, 7 HIP-3 dexes with USDC), when that call also settles ON_THE_SIDE (3)
///         outstanding holds (RA-4) and pays MAX_PER_CALL (10) queued withdrawals: the case the RA-4 gas note
///         ("settling 3 holds adds about 0.4M at most") did not measure together with the first round's walks.
contract R3DistributeGasTest is VaultTestBase {
    uint256 internal constant CHAIN_BUDGET = 2_500_000;
    uint256 internal constant SMALL_BLOCK = 3_000_000;
    uint256 internal constant CW_GAS = 30_000;
    uint256 internal constant CDW_GAS = 80_000;
    uint256 internal constant USDC_PROXY_GAS = 40_000;
    uint256 internal constant FAILED_READ_GAS = 30_000;

    uint32 internal constant PERPS = 50;
    uint32 internal constant SPOTS = 10;
    uint32 internal constant HIP3_DEXES = 7;
    uint32 internal constant OPEN_PERPS = 22;
    uint32 internal constant HELD_SPOTS = 8;
    uint64 internal constant MARK_RAW = 249_000;
    uint32 internal constant FIRST_SPOT = 300;
    uint64 internal constant LIMIT_PX = 2525e6;

    OpenVault internal vault;
    uint32[] internal perps;
    uint32[] internal listed;

    function setUp() public override {
        super.setUp();
        PrecompileLib.PerpAssetInfo memory info = PrecompileLib.PerpAssetInfo({
            coin: "TEST", marginTableId: 52, szDecimals: 2, maxLeverage: 10, onlyIsolated: false
        });
        for (uint32 i = 0; i < PERPS; i++) {
            uint32 perp = HYPE_PERP + i;
            if (i > 0) hyperCore.registerPerpAssetInfo(perp, info);
            perps.push(perp);
            listed.push(perp);
        }
        for (uint32 i = 0; i < SPOTS; i++) {
            uint64 index = FIRST_SPOT + i;
            uint64[] memory spots = new uint64[](1);
            spots[0] = index;
            hyperCore.registerTokenInfo(
                index,
                PrecompileLib.TokenInfo({
                    name: "TOKEN",
                    spots: spots,
                    deployerTradingFeeShare: 0,
                    deployer: address(0),
                    evmContract: address(0),
                    szDecimals: 2,
                    weiDecimals: 8,
                    evmExtraWeiDecimals: 0
                })
            );
            hyperCore.registerSpotInfo(
                uint32(index), PrecompileLib.SpotInfo({name: "TOKEN", tokens: [index, uint64(0)]})
            );
            CoreSimulatorLib.setSpotPx(uint32(index), 25e6);
            _allowSpot(index);
            listed.push(10_000 + FIRST_SPOT + i);
        }
        for (uint32 dex = 1; dex <= HIP3_DEXES; dex++) {
            vm.prank(owner);
            factory.setHip3Dex(dex, true);
            listed.push(100_000 + dex * 10_000);
        }
        vm.etch(HLConstants.ORACLE_PX_PRECOMPILE_ADDRESS, type(OracleStub).runtimeCode);
        for (uint256 i = 0; i < perps.length; i++) {
            OracleStub(HLConstants.ORACLE_PX_PRECOMPILE_ADDRESS).set(perps[i], HYPE_ORACLE_RAW);
        }

        VaultParams memory params = _params(TradingMode.Strict);
        params.markets = listed;
        vm.prank(leader);
        vault = OpenVault(payable(factory.createVault{value: CREATION_FEE}(params, SEED)));
        _nextBlocks(1);
        vault.activate();
        _approveVault(vault, alice);
        _approveVault(vault, bob);
        _nextBlocks(2);
        _deposit(vault, alice, 20_000e6);
        for (uint32 i = 0; i < OPEN_PERPS; i++) {
            CoreSimulatorLib.setMarkPx(perps[i], HYPE_ORACLE_RAW);
            CoreSimulatorLib.forcePerpLeverage(address(vault), perps[i], 5);
            vm.prank(leader);
            vault.placeOrder(perps[i], true, LIMIT_PX, 40e8, false, 3, 0);
        }
        for (uint32 i = 0; i < HELD_SPOTS; i++) {
            vm.prank(leader);
            vault.placeOrder(10_000 + FIRST_SPOT + i, true, LIMIT_PX, 1e8, false, 3, 0);
        }
        for (uint32 dex = 1; dex <= HIP3_DEXES; dex++) {
            vm.prank(leader);
            vault.moveDexUsdc(dex, 10e6, true);
        }
        _nextBlocks(2);
        for (uint32 i = 0; i < HELD_SPOTS; i++) {
            CoreSimulatorLib.forceSpotBalance(address(vault), FIRST_SPOT + i, 40e8);
        }
        for (uint32 i = 0; i < OPEN_PERPS; i++) {
            CoreSimulatorLib.setMarkPx(perps[i], MARK_RAW);
        }
        _nextBlocks(_creditBlocks() + 1);
    }

    /// @notice Three withdrawals of Alice's hold back a closing cost (their rounds wait: 30 active markets) and ten
    ///         small ones wait for USDC; the leader stops the vault; anyone's steps close everything. The first
    ///         `distribute(1)` settles the three holds, pays ten withdrawals, walks every dex and token for the first
    ///         round (`onlyDust`), asks HyperCore for its USDC (sweeping the 7 HIP-3 dexes) and pays one holder.
    function test_R3_firstDistributeWithHoldsAndQueue_gas() public {
        for (uint256 k = 0; k < 3; k++) {
            uint256 shares = vault.balanceOf(alice) / 10;
            vm.prank(alice);
            vault.withdraw(shares, 0, new uint32[](0));
        }
        assertGt(vault.totalHeld(), 0, "three holds outstanding");
        _queue(10);
        // Enough on HyperEVM for everything owed and a first round.
        deal(address(usdc), address(vault), vault.totalOwed() + 5000e6);

        _stop(vault);
        for (uint256 step = 0; step < 6; step++) {
            for (uint256 c = 0; c < 4; c++) {
                vm.prank(keeper);
                try vault.emergencyClose(new uint32[](0)) {} catch {}
            }
            _nextBlocks(2);
            vm.warp(block.timestamp + vault.EMERGENCY_STEP_DELAY());
        }
        for (uint32 i = 0; i < HELD_SPOTS; i++) {
            // The simulator rests spot IOCs instead of filling them; the stop's sales are taken as filled, leaving
            // 5 USD of whole lots of each token (under the minimum: dust, but `onlyDust` prices it at the oracle).
            CoreSimulatorLib.forceSpotBalance(address(vault), FIRST_SPOT + i, 0.2e8);
        }
        for (uint32 i = 0; i < OPEN_PERPS; i++) {
            assertEq(PrecompileLib.position(address(vault), perps[i]).szi, 0, "closed by the stop");
        }
        _nextBlocks(_creditBlocks() + 1);
        // (Alice's three were paid by the queue's deposits, which pay waiting withdrawals first; their holds wait.)
        uint256 head = vault.payHead();
        assertGe(vault.nextWithdrawalId() - head, 10, "ten or more wait");

        uint256 chain =
            _call("distribute(1): 3 holds, 10 payments, first round", keeper, abi.encodeCall(vault.distribute, (1)));
        assertEq(vault.totalHeld(), 0, "the three holds settled");
        assertEq(vault.payHead(), head + 10, "ten paid");
        assertGt(vault.paidPerShare(), 0, "first round started");
        emit log_named_uint("first distribute, chain gas (estimate)", chain);
        assertLe(chain, CHAIN_BUDGET, "within the 2.5M budget the M9 tests hold every call to");
        assertLt(chain, SMALL_BLOCK, "fits a 3M small block");
    }

    /// @notice I-2: the worst `distribute` this scenario can build: the first call after the stop settles three holds
    ///         (none measured: the stop spoiled their windows, so no positions walk), pays ten queued withdrawals,
    ///         walks every dex and token for the first round (`onlyDust`), asks HyperCore for its USDC and, short of
    ///         it, sweeps all 7 HIP-3 dexes (7 more reads and CoreWriter actions), and pays one holder.
    function test_fixed_I2_distributeWithHip3SweepsFits() public {
        for (uint256 k = 0; k < 3; k++) {
            uint256 shares = vault.balanceOf(alice) / 10;
            vm.prank(alice);
            vault.withdraw(shares, 0, new uint32[](0));
        }
        _queue(10);
        deal(address(usdc), address(vault), vault.totalOwed() + 5000e6);
        _stop(vault);
        for (uint256 step = 0; step < 6; step++) {
            for (uint256 c = 0; c < 4; c++) {
                vm.prank(keeper);
                try vault.emergencyClose(new uint32[](0)) {} catch {}
            }
            _nextBlocks(2);
            vm.warp(block.timestamp + vault.EMERGENCY_STEP_DELAY());
        }
        for (uint32 i = 0; i < HELD_SPOTS; i++) {
            CoreSimulatorLib.forceSpotBalance(address(vault), FIRST_SPOT + i, 0.2e8);
        }
        // Free USDC on every HIP-3 dex, and too little on the main dex and spot for the request: every dex is swept.
        for (uint32 dex = 1; dex <= HIP3_DEXES; dex++) {
            CoreSimulatorLib.forcePerpBalance(address(vault), dex, 50e6);
        }
        _nextBlocks(_creditBlocks() + 1);
        uint256 head = vault.payHead();
        uint256 chain =
            _call("distribute(1): 3 holds, 10 payments, 7 sweeps", keeper, abi.encodeCall(vault.distribute, (1)));
        assertEq(vault.totalHeld(), 0, "the three holds settled");
        assertEq(vault.payHead(), head + 10, "ten paid");
        emit log_named_uint("worst distribute, chain gas (estimate)", chain);
        assertLe(chain, CHAIN_BUDGET, "within 2.5M");
    }

    /// @notice I-1: a `processWithdrawal` for a withdrawal with nothing of its own to close, while another round is
    ///         partly sent, is redirected to that round's next chunk: it now pays at most ON_THE_SIDE (3) queued
    ///         withdrawals before the chunk (it paid up to MAX_PER_CALL, 10, then sent the chunk).
    function test_fixed_I1_redirectedProcessWithdrawalPaysThreeAndFits() public {
        uint256 shares = vault.balanceOf(alice) / 10;
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        // A quiet account early in an hour: the round takes its baseline and its first chunk goes out.
        _nextBlocks(_creditBlocks() + 2);
        vm.warp((block.timestamp / 1 hours + 1) * 1 hours + 60);
        vm.prank(keeper);
        vault.closeFor(id, new uint32[](0));
        (uint32 walked,) = vault.closedInRound(id, perps[0]);
        assertEq(walked, 1, "Alice's round partly sent");
        _queue(10);
        uint256 head = vault.payHead();
        uint256 last = vault.nextWithdrawalId() - 1;
        // Enough on HyperEVM for nine of the ten: the tenth is short, so the call closes (redirected to Alice's round).
        uint256 nine = vault.withdrawal(last - 1).cumAssets - vault.cumPaid();
        deal(address(usdc), address(vault), nine);
        uint256 chain = _call(
            "processWithdrawal redirected: pays 3, sends a chunk",
            keeper,
            abi.encodeCall(vault.processWithdrawal, (last, new uint32[](0)))
        );
        assertLe(vault.payHead() - head, 3, "at most ON_THE_SIDE payments");
        assertGt(vault.payHead(), head, "pays some");
        (walked,) = vault.closedInRound(id, perps[8]);
        assertEq(walked, 1, "and sent Alice's next chunk");
        emit log_named_uint("redirected processWithdrawal, chain gas (estimate)", chain);
        assertLe(chain, CHAIN_BUDGET, "within 2.5M");
    }

    function _queue(uint256 count) internal {
        address[] memory holders = new address[](count);
        for (uint256 i = 0; i < count; i++) {
            holders[i] = address(uint160(0xC0DE00 + i));
            _fund(holders[i], 1000e6);
            _approveVault(vault, holders[i]);
            vm.prank(holders[i]);
            vault.deposit(1000e6, type(uint256).max);
        }
        _nextBlocks(_creditBlocks() + 1);
        vm.mockCall(HLConstants.WITHDRAWABLE_PRECOMPILE_ADDRESS, abi.encode(address(vault)), abi.encode(uint64(0)));
        deal(address(usdc), address(vault), 0);
        for (uint256 i = 0; i < count; i++) {
            uint256 shares = 15e6 * 1e30 / vault.sharePrice();
            vm.prank(holders[i]);
            vault.withdraw(shares, 0, new uint32[](0));
        }
        vm.clearMockedCalls();
        _nextBlocks(_creditBlocks() + 1);
    }

    struct Price {
        uint256 reads;
        uint256 readGas;
        uint256 actions;
        uint256 transfers;
        uint256 otherGas;
    }

    function _call(string memory what, address sender, bytes memory data) internal returns (uint256 chain) {
        uint256 start = vm.snapshotState();
        vm.startStateDiffRecording();
        _send(what, sender, data);
        VmSafe.AccountAccess[] memory accesses = vm.stopAndReturnStateDiff();
        vm.revertToState(start);
        Price memory p = _mockAndPrice(accesses);
        vm.mockCall(CORE_WRITER, abi.encodeWithSignature("sendRawAction(bytes)"), "");
        uint256 evmGas = _send(what, sender, data);
        vm.revertToState(start);
        vm.clearMockedCalls();
        chain = 21_000 + 16 * data.length + evmGas + p.readGas + p.otherGas;
        vm.prank(sender);
        (bool ok,) = address(vault).call(data);
        require(ok, string.concat(what, " reverted"));
        emit log_named_uint(string.concat(what, ": precompile reads"), p.reads);
        emit log_named_uint(string.concat(what, ": CoreWriter actions"), p.actions);
        emit log_named_uint(string.concat(what, ": USDC transfers"), p.transfers);
        emit log_named_uint(string.concat(what, ": EVM gas without HyperCore"), evmGas);
    }

    function _send(string memory what, address sender, bytes memory data) internal returns (uint256 used) {
        vm.prank(sender);
        uint256 gas = gasleft();
        (bool ok,) = address(vault).call(data);
        used = gas - gasleft();
        require(ok, string.concat(what, " reverted"));
    }

    function _mockAndPrice(VmSafe.AccountAccess[] memory accesses) internal returns (Price memory p) {
        for (uint256 i = 0; i < accesses.length; i++) {
            VmSafe.AccountAccess memory a = accesses[i];
            if (a.kind != VmSafe.AccountAccessKind.Call && a.kind != VmSafe.AccountAccessKind.StaticCall) continue;
            uint160 to = uint160(a.account);
            if (to >= 0x800 && to < 0x800 + 0x20) {
                (bool readOk, bytes memory out) = a.account.staticcall(a.data);
                if (readOk) {
                    vm.mockCall(a.account, a.data, out);
                    p.readGas += 2000 + 65 * (a.data.length + out.length);
                } else {
                    vm.mockCallRevert(a.account, a.data, out);
                    p.readGas += FAILED_READ_GAS;
                }
                p.reads++;
            } else if (a.account == CORE_WRITER) {
                p.actions++;
                p.otherGas += CW_GAS;
            } else if (a.account == HLConstants.CORE_DEPOSIT_WALLET && a.kind == VmSafe.AccountAccessKind.Call) {
                p.otherGas += CDW_GAS;
            } else if (a.account == address(usdc) && a.kind == VmSafe.AccountAccessKind.Call) {
                p.transfers++;
                p.otherGas += USDC_PROXY_GAS;
            }
        }
    }
}
