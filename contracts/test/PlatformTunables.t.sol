// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Vm} from "forge-std/Vm.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../src/OpenVault.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {IOpenVault} from "../src/interfaces/IOpenVault.sol";
import {PlatformTunables, TradingMode, VaultParams, Withdrawal} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

/// @notice Owner decisions of 2026-12-25 (docs/design/NO_LIST_CAPS.md, second pass): the exposure cap is a creation
///         parameter (none at 50x or more), every withdrawal closes its share and pays for it, and six platform
///         parameters live in the VaultFactory, bounded in code, evented, and read by every vault when it uses them.
contract PlatformTunablesTest is VaultTestBase {
    bytes32 internal constant RAW_ACTION = keccak256("RawAction(address,bytes)");
    uint64 internal constant PX = 25e8;

    PlatformTunables internal defaults;

    function setUp() public override {
        super.setUp();
        defaults = factory.tunables();
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
    }

    function _set(PlatformTunables memory t) internal {
        vm.prank(owner);
        factory.setTunables(t);
    }

    function _hype() internal pure returns (uint32[] memory markets) {
        markets = new uint32[](1);
        markets[0] = HYPE_PERP;
    }

    /*//////////////////////////////////////////////////////////////
                         Factory: bounds, owner, events
    //////////////////////////////////////////////////////////////*/

    /// @notice The defaults are the constants the vaults used before.
    function test_tunables_defaultsAreTheFormerConstants() public view {
        assertEq(defaults.minWithdrawal, 10e6);
        assertEq(defaults.takerFeeBps, 5);
        assertEq(defaults.maxTraderTtl, 180 days);
        assertEq(defaults.coreCreditBlocks, 10);
    }

    /// @notice Only the owner sets them, and every change emits `TunablesSet` with the new values.
    function test_tunables_ownerOnlyAndEvented() public {
        PlatformTunables memory t = defaults;
        t.takerFeeBps = 7;
        t.coreCreditBlocks = 20;
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        factory.setTunables(t);
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, leader));
        factory.setTunables(t);

        vm.expectEmit(address(factory));
        emit VaultFactory.TunablesSet(t);
        _set(t);
        assertEq(factory.tunables().takerFeeBps, 7);
        assertEq(factory.tunables().coreCreditBlocks, 20);
    }

    /// @notice Each parameter is refused one past either bound and accepted at both bounds.
    function test_tunables_eachWithinItsHardBounds() public {
        _bounds(0, factory.MIN_MIN_WITHDRAWAL(), factory.MAX_MIN_WITHDRAWAL(), "minWithdrawal");
        _bounds(1, 0, factory.MAX_TAKER_FEE_BPS(), "takerFeeBps");
        _bounds(4, factory.MIN_MAX_TRADER_TTL(), factory.MAX_MAX_TRADER_TTL(), "maxTraderTtl");
        _bounds(5, factory.MIN_CORE_CREDIT_BLOCKS(), factory.MAX_CORE_CREDIT_BLOCKS(), "coreCreditBlocks");
        // The bounds the design asked for.
        assertEq(factory.MIN_MIN_WITHDRAWAL(), 1e6);
        assertEq(factory.MAX_MIN_WITHDRAWAL(), 100e6);
        assertEq(factory.MAX_TAKER_FEE_BPS(), 20);
        assertEq(factory.MIN_MAX_TRADER_TTL(), 1 days);
        assertEq(factory.MAX_MAX_TRADER_TTL(), 180 days);
        assertEq(factory.MIN_CORE_CREDIT_BLOCKS(), 5);
        assertEq(factory.MAX_CORE_CREDIT_BLOCKS(), 60);
    }

    function _with(uint256 field, uint256 v) internal view returns (PlatformTunables memory t) {
        t = defaults;
        if (field == 0) t.minWithdrawal = uint32(v);
        else if (field == 1) t.takerFeeBps = uint16(v);
        else if (field == 4) t.maxTraderTtl = uint32(v);
        else t.coreCreditBlocks = uint16(v);
    }

    function _get(uint256 field) internal view returns (uint256) {
        PlatformTunables memory t = factory.tunables();
        if (field == 0) return t.minWithdrawal;
        if (field == 1) return t.takerFeeBps;
        if (field == 4) return t.maxTraderTtl;
        return t.coreCreditBlocks;
    }

    function _bounds(uint256 field, uint256 lo, uint256 hi, string memory name) internal {
        bytes memory refused = abi.encodeWithSelector(VaultFactory.InvalidParams.selector, name);
        PlatformTunables memory t;
        if (lo > 0) {
            t = _with(field, lo - 1);
            vm.prank(owner);
            vm.expectRevert(refused);
            factory.setTunables(t);
        }
        t = _with(field, hi + 1);
        vm.prank(owner);
        vm.expectRevert(refused);
        factory.setTunables(t);
        _set(_with(field, lo));
        assertEq(_get(field), lo);
        _set(_with(field, hi));
        assertEq(_get(field), hi);
        _set(defaults);
    }

    /*//////////////////////////////////////////////////////////////
                   Read by a vault created before the change
    //////////////////////////////////////////////////////////////*/

    /// @notice `coreCreditBlocks`: a depositor's shares wait the window as it is when they withdraw.
    function test_existingVault_readsCoreCreditBlocks() public {
        OpenVault vault = _createVault(TradingMode.Agent);
        vm.prank(alice);
        uint256 shares = vault.deposit(1000e6, type(uint256).max);
        uint256 depositBlock = block.number;
        _set(_with(5, 30));
        _nextBlocks(11);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.NotReady.selector, depositBlock + 30 + 1));
        vault.withdraw(shares, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));
        _nextBlocks(20);
        vm.prank(alice);
        vault.withdraw(shares, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));
    }

    /// @notice `minWithdrawal`: raised to 50 USDC, a 20 USDC withdrawal from an existing vault is refused; lowered to
    ///         1 USDC, a 5 USDC one goes through.
    function test_existingVault_readsMinWithdrawal() public {
        OpenVault vault = _createVault(TradingMode.Agent);
        uint256 shares = _deposit(vault, alice, 1000e6);
        _set(_with(0, 50e6));
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.BelowMinimum.selector, 50e6));
        vault.withdraw(shares / 50, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));
        _set(_with(0, 1e6));
        vm.prank(alice);
        uint256 id = vault.withdraw(shares / 200, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));
        assertGt(vault.withdrawal(id).assets, 4e6);
    }

    /// @notice `takerFeeBps`: an Agent-mode withdrawal that closes pays the taker fee as it is now.
    function test_existingVault_readsTakerFee() public {
        OpenVault vault = _createVault(TradingMode.Agent);
        _deposit(vault, alice, 1000e6);
        _openHypeLong(vault, 20e8);
        _set(_with(1, 20));
        uint256 shares = vault.balanceOf(alice) / 10;
        uint256 supply = vault.totalSupply();
        uint256 price = vault.sharePrice();
        uint32[] memory hype = _hype();
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, WITHDRAW_SLIPPAGE_BPS, hype);
        // 500 USD of HYPE: her 2% band, the 10 bps close fee and the 20 bps taker fee on her share of it.
        uint256 fee = 500e6 * shares / supply * (WITHDRAW_SLIPPAGE_BPS + 10 + 20) / 10_000;
        assertApproxEqAbs(vault.withdrawal(id).assets, shares * price / 1e30 - fee, 2);
    }

    /// @notice `maxTraderTtl`: lowered to a day, an existing vault's leader cannot give a trading key two days.
    function test_existingVault_readsMaxTraderTtl() public {
        OpenVault vault = _createVault(TradingMode.Strict);
        _set(_with(4, 1 days));
        address key = makeAddr("tradingKey");
        uint64 tooLong = uint64(block.timestamp + 2 days);
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.InvalidTraderExpiry.selector, tooLong));
        vault.setTrader(key, tooLong);
        vm.prank(leader);
        vault.setTrader(key, uint64(block.timestamp + 1 days));
        assertEq(vault.trader(), key);
    }

    /*//////////////////////////////////////////////////////////////
                         Exposure cap per vault
    //////////////////////////////////////////////////////////////*/

    function _strictWithExposure(uint32 maxExposureBps) internal returns (OpenVault vault) {
        VaultParams memory p = _params(TradingMode.Strict);
        p.maxOrderNotionalBps = 10_000;
        p.maxExposureBps = maxExposureBps;
        vault = _createVault(p);
        _deposit(vault, alice, 9000e6);
    }

    /// @notice The factory takes 1x to 50x; the vault shows what it was created with.
    function test_maxExposure_boundsAndView() public {
        VaultParams memory p = _params(TradingMode.Strict);
        bytes memory refused = abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "maxExposureBps");
        p.maxExposureBps = 9999;
        vm.prank(leader);
        vm.expectRevert(refused);
        factory.createVault{value: CREATION_FEE}(p, SEED);
        p.maxExposureBps = 500_001;
        vm.prank(leader);
        vm.expectRevert(refused);
        factory.createVault{value: CREATION_FEE}(p, SEED);

        p.maxExposureBps = 10_000;
        assertEq(_createVault(p).maxExposureBps(), 10_000);
        p.maxExposureBps = 500_000;
        assertEq(_createVault(p).maxExposureBps(), 500_000);
        assertEq(factory.NO_EXPOSURE_CAP_BPS(), 500_000);
    }

    /// @notice Below 50x the cap holds: at 2x, a third NAV-sized order in the block is refused.
    function test_maxExposure_enforcedBelowFiftyX() public {
        OpenVault vault = _strictWithExposure(20_000);
        uint64 sz = uint64(uint256(vault.netAssets()) * 99 / 100 * 4 / 1e6 * 1e6);
        vm.startPrank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, sz, false, 3, 0);
        vault.placeOrder(HYPE_PERP, true, PX, sz, false, 3, 0);
        vm.expectPartialRevert(IOpenVault.OrderTooLarge.selector);
        vault.placeOrder(HYPE_PERP, true, PX, sz, false, 3, 0);
        vm.stopPrank();
    }

    /// @notice At 50x the check is skipped: five NAV-sized orders in one block (4.95x, past the old 3x constant) go
    ///         through, and nothing is counted against a cap.
    function test_maxExposure_offAtFiftyX() public {
        OpenVault vault = _strictWithExposure(500_000);
        uint64 sz = uint64(uint256(vault.netAssets()) * 99 / 100 * 4 / 1e6 * 1e6);
        vm.startPrank(leader);
        for (uint256 i = 0; i < 5; i++) {
            vault.placeOrder(HYPE_PERP, true, PX, sz, false, 3, 0);
        }
        vm.stopPrank();
        assertEq(vault.recentOpen(), 0, "no exposure bookkeeping without a cap");
    }

    /*//////////////////////////////////////////////////////////////
                      Small withdrawals close and pay
    //////////////////////////////////////////////////////////////*/

    /// @notice A strict withdrawal of 5% of Alice's shares (about 50 USDC, far inside the free margin) closes its
    ///         share of the position in the call and pays the fixed closing charge: its band, the taker fee and the
    ///         close fee on that share; once the close has landed the next call resolves it in full and pays it.
    ///         (Before 2026-12-25 it closed nothing and paid nothing.)
    function test_smallStrictWithdrawal_closesItsShareAndPays() public {
        OpenVault vault = _createVault(TradingMode.Strict);
        _deposit(vault, alice, 1000e6);
        _open(vault, HYPE_PERP, HYPE_ORACLE_RAW, 26e8, 40e8, true); // 1,000 USD at 5x
        _nextBlocks(_creditBlocks() + 1);
        int64 before = PrecompileLib.position(address(vault), HYPE_PERP).szi;
        uint256 shares = vault.balanceOf(alice) / 20;
        uint256 supply = vault.totalSupply();
        uint256 gross = shares * vault.sharePrice() / 1e30;
        // The slice its close sends: its share of the position (whole size units) at the price the close is banded from.
        uint256 notional = uint256(uint64(before)) * shares / supply * HYPE_ORACLE_RAW;
        uint256 next = vault.nextWithdrawalId();

        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));
        Withdrawal memory w = vault.withdrawal(id);
        assertTrue(_closes(vault, id), "its share is closed");
        // The charge: 200 bps band + 5 bps taker + 10 bps close fee on the slice, kept by the vault.
        assertApproxEqAbs(w.assets, gross - notional * 215 / 10_000, 2);
        _nextBlocks(_creditBlocks() + 1);
        assertEq(
            PrecompileLib.position(address(vault), HYPE_PERP).szi,
            before - int64(int256(uint256(uint64(before)) * shares / supply)),
            "its share sold"
        );
        vault.processWithdrawal(id);
        assertTrue(_resolved(vault, id) && _paid(vault, id), "resolved in full and paid");
        assertEq(vault.nextWithdrawalId(), next + 1, "no other record");
    }

    /// @notice A withdrawal whose slice is under the exchange's 10 USD minimum sends no close: the position stays with
    ///         the holders who remain, and the withdrawer pays the closing charge on the slice as if it were closed
    ///         (outside finding #11: leaving in small parts costs the same as leaving at once); with nothing sent the
    ///         withdrawal resolves in the call.
    function test_smallStrictWithdrawal_subTenDollarSliceSkipped() public {
        OpenVault vault = _createVault(TradingMode.Strict);
        _deposit(vault, alice, 1000e6);
        _open(vault, HYPE_PERP, HYPE_ORACLE_RAW, 26e8, 40e8, true);
        _nextBlocks(_creditBlocks() + 1);
        int64 before = PrecompileLib.position(address(vault), HYPE_PERP).szi;
        // About 15 USDC of a ~2,000 USDC vault: a 7.5 USD slice of the 1,000 USD position.
        uint256 shares = 15e6 * 1e30 / vault.sharePrice();
        uint256 gross = shares * vault.sharePrice() / 1e30;
        uint256 slice = uint256(uint64(before)) * shares / vault.totalSupply() * HYPE_ORACLE_RAW;
        assertLt(slice, 10e6, "under the minimum");

        vm.recordLogs();
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));
        assertApproxEqAbs(vault.withdrawal(id).assets, gross - slice * 215 / 10_000, 2, "charged as if closed");
        assertTrue(_resolved(vault, id), "nothing to wait for");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] != IOpenVault.Withdrawn.selector) continue;
            (,, uint256 closeNotional, uint256 closeFee,) =
                abi.decode(logs[i].data, (uint256, uint256, uint256, uint256, uint256));
            assertEq(closeNotional, slice);
            assertEq(closeFee, slice * 215 / 10_000);
        }
        _nextBlocks(2);
        assertEq(PrecompileLib.position(address(vault), HYPE_PERP).szi, before, "no close sent");
    }
}
