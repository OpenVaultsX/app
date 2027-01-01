// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {VmSafe} from "forge-std/Vm.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {PRICE_SCALE} from "../../src/types/Constants.sol";
import "../../src/types/Constants.sol" as Constants;
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "./VaultTestBase.sol";

/// @dev Oracle price precompile (0x807) answering from its own storage: a real call, so the gas measurement below
///      records and prices each oracle read (a `vm.mockCall` would hide it).
contract OracleStub {
    mapping(uint32 perp => uint64) internal _px;

    function set(uint32 perp, uint64 px) external {
        _px[perp] = px;
    }

    fallback(bytes calldata data) external returns (bytes memory) {
        return abi.encode(_px[abi.decode(data, (uint32))]);
    }
}

/// @notice The M9 vault (test/audit/M9_MarketsFitASmallBlock.t.sol) and its chain-gas estimate: a strict vault listing
///         67 markets (50 perps, 10 spot pairs, a perp on each of 7 HIP-3 dexes) that holds the most it may, 22 perp
///         positions and 8 spot balances, with every held perp's mark 0.4% off its oracle and USDC on all 7 HIP-3
///         dexes.
/// @dev The simulator's gas is not the chain's: its CoreWriter keeps a queue in storage (~290k an action against the
///      ~25k a real one burns, W9) and its precompiles are contract calls priced unlike the real ones (2000 + 65 per
///      byte of input and output, knowledge P1/W9). So each call is measured three times from the same state: once to
///      record every precompile read and CoreWriter action it makes, once with those reads answered by mocks of the
///      same results and the CoreWriter mocked out (what is left is the EVM work: storage, memory, library calls,
///      and a cold call per mocked read), and once for real to go on with the scenario. The chain estimate is the
///      second run plus the real price of each read (2000 + 65 per byte in and out; a read that fails burns the 30k
///      it is given, knowledge P3), CW_GAS per CoreWriter action, CDW_GAS per USDC credit through the
///      CoreDepositWallet, USDC_PROXY_GAS more per USDC transfer than the mock token costs, and the transaction's
///      base cost.
abstract contract ManyMarketsGasBase is VaultTestBase {
    /// @dev Estimated chain gas a call may use: 2.5M of a 3M small block (knowledge W9).
    uint256 internal constant CHAIN_BUDGET = 2_500_000;
    /// @dev A CoreWriter action on chain: ~25k burned (W9) plus the RawAction event, rounded up.
    uint256 internal constant CW_GAS = 30_000;
    /// @dev A USDC credit through Circle's CoreDepositWallet: its token transfer and its own CoreWriter action.
    uint256 internal constant CDW_GAS = 80_000;
    /// @dev What a transfer of Circle's proxied USDC costs beyond the mock token's (each payment ~50-70k, see
    ///      OpenVaultBase.MAX_PER_CALL), rounded up.
    uint256 internal constant USDC_PROXY_GAS = 40_000;
    /// @dev Gas a precompile read that fails burns: all it is given (CoreValuation.PRECOMPILE_GAS).
    uint256 internal constant FAILED_READ_GAS = 30_000;

    uint32 internal constant PERPS = 50;
    uint32 internal constant SPOTS = 10;
    /// @dev HIP-3 dexes 1-7 (those the simulator knows), one listed perp each, USDC moved to every one.
    uint32 internal constant HIP3_DEXES = 7;
    /// @dev Held in the main scenario: 22 perps and 8 tokens, MAX_ACTIVE together.
    uint32 internal constant OPEN_PERPS = 22;
    uint32 internal constant HELD_SPOTS = 8;
    /// @dev Size of the "small" perps of `_build` when `mixedSizes` is set (1e8 × units): 0.8 units, 20 USD.
    uint64 internal constant SMALL_SIZE = 0.8e8;
    /// @dev Marks of the held perps: 0.4% under the 25 USD oracle (under, not over: the simulator's unsigned account
    ///      value underflows once unrealised gains are moved out, which HyperCore's does not).
    uint64 internal constant MARK_RAW = 249_000;
    uint32 internal constant FIRST_SPOT = 300;
    uint64 internal constant LIMIT_PX = 2525e6;

    OpenVault internal vault;
    uint32[] internal perps;
    uint32[] internal listed;
    /// @dev Highest chain estimate of the calls `_call` measured.
    uint256 internal worst;
    /// @dev When set, `_build` opens every odd-numbered perp at SMALL_SIZE (a partial withdrawal's slice of it is
    ///      under the exchange minimum: looked at, read in full, no order).
    bool internal mixedSizes;

    function setUp() public virtual override {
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
        _mockOracles();
        vault = _build(OPEN_PERPS, HELD_SPOTS);
    }

    /// @dev A strict vault listing all 67 markets, with Alice's 20,000 USDC, holding `openPerps` perp positions of
    ///      ~1,000 USD at 5x (opened through the vault's own orders), `heldSpots` tokens worth ~1,000 USD each
    ///      (bought through the vault, then set on the account) and 10 USDC on each HIP-3 dex.
    function _build(uint32 openPerps, uint32 heldSpots) internal returns (OpenVault v) {
        VaultParams memory params = _params(TradingMode.Strict);
        params.markets = listed;
        // The positions use most of the margin (swing pricing: a closing round goes out only while the queue is
        // short of free USDC), so no exposure cap.
        params.maxExposureBps = Constants.NO_EXPOSURE_CAP_BPS;
        vm.prank(leader);
        uint256 gas = gasleft();
        v = OpenVault(payable(factory.createVault{value: CREATION_FEE}(params, SEED)));
        emit log_named_uint("creation listing 67 markets, gas (simulator)", gas - gasleft());
        _nextBlocks(1);
        _start(v);
        _approveVault(v, alice);
        _approveVault(v, bob);
        _nextBlocks(2);
        assertEq(_markets(v).length, listed.length, "every market listed");

        _deposit(v, alice, 20_000e6);
        for (uint32 i = 0; i < openPerps; i++) {
            CoreSimulatorLib.setMarkPx(perps[i], HYPE_ORACLE_RAW);
            CoreSimulatorLib.forcePerpLeverage(address(v), perps[i], 5);
            vm.prank(leader);
            v.placeOrder(perps[i], true, LIMIT_PX, _sizeOf(i), false, 3, 0);
        }
        for (uint32 i = 0; i < heldSpots; i++) {
            vm.prank(leader);
            v.placeOrder(10_000 + FIRST_SPOT + i, true, LIMIT_PX, 1e8, false, 3, 0);
        }
        for (uint32 dex = 1; dex <= HIP3_DEXES; dex++) {
            vm.prank(leader);
            v.moveDexUsdc(dex, 10e6, true);
        }
        _nextBlocks(2);
        for (uint32 i = 0; i < heldSpots; i++) {
            CoreSimulatorLib.forceSpotBalance(address(v), FIRST_SPOT + i, 40e8);
        }
        // The marks stand off the oracle: deposits and withdrawals take the worse side of each held perp.
        for (uint32 i = 0; i < openPerps; i++) {
            CoreSimulatorLib.setMarkPx(perps[i], MARK_RAW);
        }
        _nextBlocks(_creditBlocks() + 1);

        (uint32[] memory active,) = v.activeMarkets(0);
        assertEq(active.length, openPerps, "active perps");
        assertEq(_trackedSpots(v).length, heldSpots, "active spot tokens");
        assertEq(_perpDexes(v).length, 1 + HIP3_DEXES, "the main dex and every HIP-3 dex in each NAV read");
        for (uint32 i = 0; i < openPerps; i++) {
            assertEq(PrecompileLib.position(address(v), perps[i]).szi, int64(_sizeOf(i) / 1e6), "position open");
        }
    }

    /// @dev Order size of the `i`-th perp `_build` opens (1e8 × units): 120 HYPE (3,000 USD, 600 of margin at 5x), so
    ///      30 of them use most of the 20,000 USDC and a large withdrawal is short.
    function _sizeOf(uint32 i) internal view returns (uint64) {
        return mixedSizes && i % 2 == 1 ? SMALL_SIZE : 120e8;
    }

    /// @dev `count` holders deposit 1,000 USDC each and later ask to withdraw about 15 USDC each (slices under the
    ///      exchange minimum: no close, no hold) while HyperCore has nothing free to send and HyperEVM holds no USDC,
    ///      so they wait.
    function _queueWithdrawals(uint256 count) internal {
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
            uint256 shares = 15e6 * PRICE_SCALE / vault.sharePrice();
            vm.prank(holders[i]);
            vault.withdraw(shares, 0, new uint32[](0));
        }
        vm.clearMockedCalls();
    }

    function _mockOracles() internal {
        vm.etch(HLConstants.ORACLE_PX_PRECOMPILE_ADDRESS, type(OracleStub).runtimeCode);
        for (uint256 i = 0; i < perps.length; i++) {
            OracleStub(HLConstants.ORACLE_PX_PRECOMPILE_ADDRESS).set(perps[i], HYPE_ORACLE_RAW);
        }
    }

    /// @dev Sends `data` from `sender` to the vault, after measuring it (see the contract notes), and asserts the
    ///      chain estimate stays within CHAIN_BUDGET. Returns what the real call returned.
    function _call(string memory what, address sender, bytes memory data) internal returns (bytes memory ret) {
        uint256 chain;
        (chain, ret) = _estimate(what, sender, data);
        if (chain > worst) worst = chain;
        assertLe(chain, CHAIN_BUDGET, string.concat(what, " fits 2.5M of a small block"));
    }

    /// @dev Sends `data` from `sender` to the vault, after measuring it (see the contract notes). Returns the chain
    ///      estimate and what the real call returned.
    function _estimate(string memory what, address sender, bytes memory data)
        internal
        returns (uint256 chain, bytes memory ret)
    {
        uint256 start = vm.snapshotState();

        // 1. Record every precompile read and CoreWriter action.
        vm.startStateDiffRecording();
        uint256 simGas = _send(what, sender, data);
        VmSafe.AccountAccess[] memory accesses = vm.stopAndReturnStateDiff();
        vm.revertToState(start);

        // 2. Answer each read with its own result and mock the CoreWriter out; price them at the chain's rates.
        Price memory p = _mockAndPrice(accesses);
        vm.mockCall(CORE_WRITER, abi.encodeWithSignature("sendRawAction(bytes)"), "");
        uint256 evmGas = _send(what, sender, data);
        vm.revertToState(start);
        // The oracle stub keeps its prices in storage, so no mock is left that the scenario needs.
        vm.clearMockedCalls();
        chain = 21_000 + 16 * data.length + evmGas + p.readGas + p.otherGas;

        // 3. The real call.
        vm.prank(sender);
        bool ok;
        (ok, ret) = address(vault).call(data);
        require(ok, string.concat(what, " reverted"));

        emit log_named_uint(string.concat(what, ": gas (simulator)"), simGas);
        emit log_named_uint(string.concat(what, ": EVM gas without HyperCore"), evmGas);
        emit log_named_uint(string.concat(what, ": precompile reads"), p.reads);
        emit log_named_uint(string.concat(what, ": their chain gas"), p.readGas);
        emit log_named_uint(string.concat(what, ": CoreWriter actions"), p.actions);
        emit log_named_uint(string.concat(what, ": USDC transfers"), p.transfers);
        emit log_named_uint(string.concat(what, ": chain gas (estimate)"), chain);
    }

    struct Price {
        uint256 reads;
        uint256 readGas;
        uint256 actions;
        uint256 transfers;
        uint256 otherGas;
    }

    /// @dev Sends `data` from `sender` and returns the gas it used; reverts if the call does.
    function _send(string memory what, address sender, bytes memory data) internal returns (uint256 used) {
        vm.prank(sender);
        uint256 gas = gasleft();
        (bool ok,) = address(vault).call(data);
        used = gas - gasleft();
        require(ok, string.concat(what, " reverted"));
    }

    /// @dev Mocks each precompile read in `accesses` with its own result and returns the chain price of the reads,
    ///      CoreWriter actions, CoreDepositWallet credits and USDC transfers.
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
