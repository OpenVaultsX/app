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
        assertEq(defaults.closeSlippageCapBps, 300);
        assertEq(defaults.closeRetryDelay, 30 seconds);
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
        _bounds(2, factory.MIN_CLOSE_SLIPPAGE_CAP_BPS(), factory.MAX_CLOSE_SLIPPAGE_CAP_BPS(), "closeSlippageCapBps");
        _bounds(3, factory.MIN_CLOSE_RETRY_DELAY(), factory.MAX_CLOSE_RETRY_DELAY(), "closeRetryDelay");
        _bounds(4, factory.MIN_MAX_TRADER_TTL(), factory.MAX_MAX_TRADER_TTL(), "maxTraderTtl");
        _bounds(5, factory.MIN_CORE_CREDIT_BLOCKS(), factory.MAX_CORE_CREDIT_BLOCKS(), "coreCreditBlocks");
        // The bounds the design asked for.
        assertEq(factory.MIN_MIN_WITHDRAWAL(), 1e6);
        assertEq(factory.MAX_MIN_WITHDRAWAL(), 100e6);
        assertEq(factory.MAX_TAKER_FEE_BPS(), 20);
        assertEq(factory.MIN_CLOSE_SLIPPAGE_CAP_BPS(), 100);
        assertEq(factory.MAX_CLOSE_SLIPPAGE_CAP_BPS(), 500);
        assertEq(factory.MIN_CLOSE_RETRY_DELAY(), 10 seconds);
        assertEq(factory.MAX_CLOSE_RETRY_DELAY(), 10 minutes);
        assertEq(factory.MIN_MAX_TRADER_TTL(), 1 days);
        assertEq(factory.MAX_MAX_TRADER_TTL(), 180 days);
        assertEq(factory.MIN_CORE_CREDIT_BLOCKS(), 5);
        assertEq(factory.MAX_CORE_CREDIT_BLOCKS(), 60);
    }

    function _with(uint256 field, uint256 v) internal view returns (PlatformTunables memory t) {
        t = defaults;
        if (field == 0) t.minWithdrawal = uint32(v);
        else if (field == 1) t.takerFeeBps = uint16(v);
        else if (field == 2) t.closeSlippageCapBps = uint16(v);
        else if (field == 3) t.closeRetryDelay = uint32(v);
        else if (field == 4) t.maxTraderTtl = uint32(v);
        else t.coreCreditBlocks = uint16(v);
    }

    function _get(uint256 field) internal view returns (uint256) {
        PlatformTunables memory t = factory.tunables();
        if (field == 0) return t.minWithdrawal;
        if (field == 1) return t.takerFeeBps;
        if (field == 2) return t.closeSlippageCapBps;
        if (field == 3) return t.closeRetryDelay;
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
        vault.withdraw(shares, 0, new uint32[](0));
        _nextBlocks(20);
        vm.prank(alice);
        vault.withdraw(shares, 0, new uint32[](0));
    }

    /// @notice `minWithdrawal`: raised to 50 USDC, a 20 USDC withdrawal from an existing vault is refused; lowered to
    ///         1 USDC, a 5 USDC one goes through.
    function test_existingVault_readsMinWithdrawal() public {
        OpenVault vault = _createVault(TradingMode.Agent);
        uint256 shares = _deposit(vault, alice, 1000e6);
        _set(_with(0, 50e6));
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.BelowMinimum.selector, 50e6));
        vault.withdraw(shares / 50, 0, new uint32[](0));
        _set(_with(0, 1e6));
        vm.prank(alice);
        uint256 id = vault.withdraw(shares / 200, 0, new uint32[](0));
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
        uint256 id = vault.withdraw(shares, 0, hype);
        // 500 USD of HYPE: the 10 bps close fee and the 20 bps taker fee on her share of it.
        uint256 fee = 500e6 * shares / supply * (10 + 20) / 10_000;
        assertApproxEqAbs(vault.withdrawal(id).assets, shares * price / 1e30 - fee, 2);
    }

    /// @notice `closeSlippageCapBps`: a strict withdrawal's close is priced no further than the cap from the oracle:
    ///         at the default 3% cap its 2% band applies (24.50); with the cap lowered to 1% the close goes at 24.75.
    function test_existingVault_readsCloseSlippageCap() public {
        OpenVault vault = _createVault(TradingMode.Strict);
        _deposit(vault, alice, 1000e6);
        _open(vault, HYPE_PERP, HYPE_ORACLE_RAW, 26e8, 40e8, true);
        _nextBlocks(_creditBlocks() + 1);
        uint256 shares = vault.balanceOf(alice) / 2;

        uint256 snap = vm.snapshotState();
        assertEq(_closeLimit(vault, shares), 24.5e8, "default cap: the vault's 2% band");
        vm.revertToState(snap);
        _set(_with(2, 100));
        assertEq(_closeLimit(vault, shares), 24.75e8, "cap lowered to 1%");
    }

    /// @dev Alice withdraws `shares` (the round goes out in the call) and returns the limit of the close it sent.
    function _closeLimit(OpenVault vault, uint256 shares) internal returns (uint64 limitPx) {
        vm.recordLogs();
        vm.prank(alice);
        vault.withdraw(shares, 0, new uint32[](0));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != CORE_WRITER || logs[i].topics[0] != RAW_ACTION) continue;
            bytes memory data = abi.decode(logs[i].data, (bytes));
            uint24 kind = uint24(uint8(data[1])) << 16 | uint24(uint8(data[2])) << 8 | uint24(uint8(data[3]));
            if (kind != HLConstants.LIMIT_ORDER_ACTION) continue;
            bytes memory args = new bytes(data.length - 4);
            for (uint256 j = 0; j < args.length; j++) {
                args[j] = data[j + 4];
            }
            (,, limitPx,,,,) = abi.decode(args, (uint32, bool, uint64, uint64, bool, uint8, uint128));
        }
        require(limitPx != 0, "no close sent");
    }

    /// @notice `closeRetryDelay`: raised to 10 minutes, a withdrawal's next closing round waits 10 minutes.
    function test_existingVault_readsCloseRetryDelay() public {
        OpenVault vault = _createVault(TradingMode.Agent);
        uint256 shares = _deposit(vault, alice, 1000e6);
        // 300 HYPE at 25 at 5x: most margin in use; an oracle at 30 keeps the closing sell above the book.
        _open(vault, HYPE_PERP, HYPE_ORACLE_RAW, 26e8, 300e8, true);
        _mockOraclePx(HYPE_PERP, 300_000);
        uint32[] memory hype = _hype();
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, hype);
        _settle(vault);
        vault.processWithdrawal(id, new uint32[](0));
        uint256 roundAt = vault.withdrawal(id).roundAt;
        _set(_with(3, 10 minutes));

        // (Since review 2 a retry also waits `coreCreditBlocks` after the last close: free USDC may not show it yet.)
        _nextBlocks(_creditBlocks() + 1);
        vm.warp(roundAt + 30 seconds);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.NotReady.selector, roundAt + 10 minutes));
        vault.closeFor(id, hype);
        vm.warp(roundAt + 10 minutes);
        vault.closeFor(id, hype);
        assertEq(vault.withdrawal(id).round, 2, "the retry round once the new delay passed");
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
    ///         share of the position in the call, pays the close fee, holds back the worst case and gets back what the
    ///         closes did not cost once measured. (Before 2026-12-25 it closed nothing and paid nothing.)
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
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        Withdrawal memory w = vault.withdrawal(id);
        assertEq(w.round, 1, "its share is closed");
        // Close fee 10 bps kept; worst case 200 bps + 5 bps taker held back.
        assertApproxEqAbs(w.assets, gross - notional * 10 / 10_000 - notional * 205 / 10_000, 2);
        assertApproxEqAbs(vault.totalHeld(), notional * 205 / 10_000, 2);
        _nextBlocks(2);
        assertEq(
            PrecompileLib.position(address(vault), HYPE_PERP).szi,
            before - int64(int256(uint256(uint64(before)) * shares / supply)),
            "its share sold"
        );
        vault.processWithdrawal(id, new uint32[](0));
        assertEq(vault.totalHeld(), 0, "measured");
        assertEq(vault.nextWithdrawalId(), next + 2, "what the closes did not cost comes back");
    }

    /// @notice A withdrawal whose slice is under the exchange's 10 USD minimum sends no close: the position stays.
    ///         Was: the close fee was still charged on that slice and the worst case held back until measured. Since
    ///         the review fixes of 2026-12-25 (Info: no fee on notional no close touches) it pays neither: its amount
    ///         is its gross worth and it starts no closing round.
    function test_smallStrictWithdrawal_subTenDollarSliceSkipped() public {
        OpenVault vault = _createVault(TradingMode.Strict);
        _deposit(vault, alice, 1000e6);
        _open(vault, HYPE_PERP, HYPE_ORACLE_RAW, 26e8, 40e8, true);
        _nextBlocks(_creditBlocks() + 1);
        int64 before = PrecompileLib.position(address(vault), HYPE_PERP).szi;
        // About 15 USDC of a ~2,000 USDC vault: a 7.5 USD slice of the 1,000 USD position.
        uint256 shares = 15e6 * 1e30 / vault.sharePrice();
        uint256 gross = shares * vault.sharePrice() / 1e30;

        vm.recordLogs();
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        assertEq(vault.totalHeld(), 0, "nothing held back");
        assertEq(vault.withdrawal(id).assets, gross, "no close fee either");
        assertEq(vault.withdrawal(id).round, 0, "no closing round");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] != IOpenVault.Withdrawn.selector) continue;
            (,, uint256 closeNotional, uint256 closeFee,) =
                abi.decode(logs[i].data, (uint256, uint256, uint256, uint256, uint256));
            assertEq(closeNotional, 0);
            assertEq(closeFee, 0);
        }
        _nextBlocks(2);
        assertEq(PrecompileLib.position(address(vault), HYPE_PERP).szi, before, "no close sent");
    }
}
