// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Test, Vm} from "forge-std/Test.sol";

import {MockCoreDepositWallet} from "../mocks/MockCoreDepositWallet.sol";
import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Random orders against a Strict-mode vault: the leader (and others) send orders with random market, price,
///         size and flags while the oracle moves. Every order that reaches CoreWriter is checked against the rules.
contract StrictHandler is Test {
    uint32 internal constant HYPE_PERP = 150;
    address internal constant CORE_WRITER = 0x3333333333333333333333333333333333333333;
    bytes32 internal constant RAW_ACTION = keccak256("RawAction(address,bytes)");
    uint256 internal constant BPS = 10_000;

    OpenVault public immutable vault;
    address internal immutable leader;
    address internal immutable alice;
    address internal immutable stranger;

    /// @dev Oracle price in HyperCore's raw format (4 decimals for HYPE: 250_000 = 25 USD).
    uint64 public oracleRaw = 250_000;

    /// @dev Set if an order reached CoreWriter that broke a rule (unlisted market, outside the price band, over the
    ///      size cap, not from the leader, or not what the leader asked for).
    bool public ruleBreakingOrderSent;
    /// @dev Set if an order that met every rule was refused.
    bool public validOrderRefused;
    /// @dev Set if an emergency close reached CoreWriter that was not reduce-only IOC within 5% of the oracle, or a
    ///      close within those bounds was refused.
    bool public emergencyRuleBroken;
    /// @dev Set if an order minted the FeeRouter shares not worth the platform trade fee on its notional, or a refused
    ///      order minted any.
    bool public tradeFeeWrong;
    /// @dev Share price right after the last order call, before HyperCore executes it.
    uint256 internal priceAfterCall;
    uint256 public ordersSent;
    uint256 public ordersRefused;
    uint256 public emergencyOrders;

    constructor(OpenVault vault_, address leader_, address alice_) {
        vault = vault_;
        leader = leader_;
        alice = alice_;
        stranger = makeAddr("stranger");
    }

    struct Order {
        uint32 asset;
        bool isBuy;
        uint64 px;
        uint64 sz;
        bool reduceOnly;
        uint8 tif;
    }

    /// @dev The leader sends an order with a random market, price (oracle ±3%), size (up to ~1.5× the cap) and flags.
    function placeOrder(uint256 assetSeed, uint256 pxSeed, uint256 szSeed, uint256 flags) external {
        if (vault.emergency()) return;
        // Let pending transfers and orders land first, so the NAV seen here is the one the vault will see.
        _nextBlocks(1);
        Order memory o = _randomOrder(assetSeed, pxSeed, szSeed, flags);
        (bool navKnown, uint256 cap) = _cap();
        bool allowed = vault.isMarket(o.asset) && _inBand(o.px, vault.priceBandBps())
            && (o.reduceOnly || uint256(o.sz) * o.px / 1e10 <= cap);

        address router = vault.feeRouter();
        uint256 routerShares = vault.balanceOf(router);
        (bool ok, uint256 sent, Order memory got) = _send(leader, o, false);
        _checkTradeFee(ok, o, vault.balanceOf(router) - routerShares);
        if (ok) {
            ordersSent++;
            if (!allowed || sent != 1 || keccak256(abi.encode(got)) != keccak256(abi.encode(o))) {
                ruleBreakingOrderSent = true;
            }
        } else {
            ordersRefused++;
            if (allowed && navKnown) validOrderRefused = true;
        }
    }

    /// @dev The shares an order minted to the FeeRouter are worth platformTradeFeeBps of its notional at the price right
    ///      after the call (before the order fills); a refused order mints none.
    function _checkTradeFee(bool ok, Order memory o, uint256 minted) internal {
        uint256 fee = ok ? uint256(o.sz) * o.px / 1e10 * vault.platformTradeFeeBps() / 10_000 : 0;
        uint256 worth = minted * priceAfterCall / vault.PRICE_SCALE();
        if (worth > fee + 1 || worth + 1 < fee) tradeFeeWrong = true;
    }

    /// @dev Someone other than the leader tries to place an order that would otherwise be valid.
    function outsiderOrder(uint256 who, uint256 szSeed) external {
        Order memory o = Order(HYPE_PERP, true, uint64(_oracleE8()), uint64(bound(szSeed, 1e6, 1e8)), false, 3);
        address caller = who % 3 == 0 ? alice : who % 3 == 1 ? stranger : address(vault.factory());
        (bool ok,,) = _send(caller, o, false);
        if (ok) ruleBreakingOrderSent = true;
    }

    /// @dev The oracle and mark move by up to ±4% from 25 USD.
    function moveOracle(uint256 seed) external {
        oracleRaw = uint64(bound(seed, 240_000, 260_000));
        vm.mockCall(HLConstants.ORACLE_PX_PRECOMPILE_ADDRESS, abi.encode(HYPE_PERP), abi.encode(oracleRaw));
        CoreSimulatorLib.setMarkPx(HYPE_PERP, oracleRaw);
    }

    /// @dev A depositor changes NAV, which moves the size cap.
    function deposit(uint256 amount) external {
        vm.prank(alice);
        try vault.deposit(bound(amount, 1e6, 5000e6), type(uint256).max) {
            _nextBlocks(2);
        } catch {}
    }

    /// @dev The leader stops the vault, rarely.
    function stop(uint256 seed) external {
        if (vault.emergency() || uint256(keccak256(abi.encode(seed, block.number))) % 32 != 0) return;
        // The stop itself closes all of every position of the vault's own markets: reduce-only IOC within the band.
        _nextBlocks(1);
        int64 szi = PrecompileLib.position(address(vault), HYPE_PERP).szi;
        vm.recordLogs();
        vm.prank(leader);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        (uint256 sent, Order memory got) = _ordersFromLogs(vm.getRecordedLogs());
        _nextBlocks(1);
        if (sent == 0) return;
        emergencyOrders += sent;
        uint256 size = uint256(uint64(szi < 0 ? -szi : szi)) * 1e6;
        if (!got.reduceOnly || got.tif != HLConstants.LIMIT_ORDER_TIF_IOC || got.isBuy != (szi < 0)) {
            emergencyRuleBroken = true;
        }
        if (got.sz != size) emergencyRuleBroken = true;
        if (!_inBand(got.px, vault.EMERGENCY_BAND_START_BPS() + 1)) emergencyRuleBroken = true;
    }

    /// @dev Anyone takes an emergency closing step, at a random time. Outside a stop it must revert; in one, every
    ///      order is reduce-only IOC, closes the position's side, at most what is left of it, and
    ///      is priced within the 5% maximum band of the oracle.
    function emergencyClose(uint256 waitSeed) external {
        vm.warp(block.timestamp + bound(waitSeed, 0, 2 hours));
        int64 szi = PrecompileLib.position(address(vault), HYPE_PERP).szi;
        Order memory o;
        o.asset = HYPE_PERP;
        (bool ok, uint256 sent, Order memory got) = _send(stranger, o, true);
        if (!vault.emergency()) {
            if (ok) emergencyRuleBroken = true;
            return;
        }
        if (!ok || sent == 0) return;
        emergencyOrders++;
        uint256 size = uint256(uint64(szi < 0 ? -szi : szi)) * 1e6;
        if (!got.reduceOnly || got.tif != HLConstants.LIMIT_ORDER_TIF_IOC || got.isBuy != (szi < 0)) {
            emergencyRuleBroken = true;
        }
        if (got.sz > size) emergencyRuleBroken = true;
        if (!_inBand(got.px, vault.EMERGENCY_PRICE_BAND_BPS() + 1)) emergencyRuleBroken = true;
    }

    function advance(uint256 blocks) external {
        _nextBlocks(bound(blocks, 1, 3));
    }

    function _randomOrder(uint256 assetSeed, uint256 pxSeed, uint256 szSeed, uint256 flags)
        internal
        view
        returns (Order memory o)
    {
        // Mostly the listed market; sometimes BTC (0) or a market that does not exist.
        uint256 pick = assetSeed % 8;
        o.asset = pick == 6 ? 0 : pick == 7 ? 151 : HYPE_PERP;
        uint256 oracle = _oracleE8();
        // oracle ±3% in 0.0001 USD ticks: the band is ±1%, so about a third of prices are inside it.
        o.px = uint64(bound(pxSeed, oracle * 97 / 100, oracle * 103 / 100)) / 1e4 * 1e4;
        (, uint256 cap) = _cap();
        // Notional up to 1.5× the cap; sz is 1e8 × HYPE with HyperCore's 2 size decimals.
        uint256 maxSz = (cap * 3 / 2 + 1) * 1e10 / o.px;
        o.sz = uint64(bound(szSeed, 1e6, maxSz > 1e6 ? maxSz : 1e6)) / 1e6 * 1e6;
        o.isBuy = flags % 2 == 0;
        o.reduceOnly = (flags >> 1) % 4 == 0;
        o.tif = (flags >> 3) % 2 == 0 ? HLConstants.LIMIT_ORDER_TIF_IOC : HLConstants.LIMIT_ORDER_TIF_GTC;
    }

    /// @dev Sends an order as `caller` and returns whether the call went through, how many limit orders from the
    ///      vault reached CoreWriter during it, and the last of them decoded.
    function _send(address caller, Order memory o, bool emergencyPath)
        internal
        returns (bool ok, uint256 sent, Order memory got)
    {
        // Pending EVM->Core transfers must land before the logs are taken: the simulator reads them from the logs.
        _nextBlocks(1);
        vm.recordLogs();
        vm.prank(caller);
        if (emergencyPath) {
            uint32[] memory markets = new uint32[](1);
            markets[0] = o.asset;
            try vault.emergencyClose(markets) {
                ok = true;
            } catch {}
        } else {
            try vault.placeOrder(o.asset, o.isBuy, o.px, o.sz, o.reduceOnly, o.tif, 0) {
                ok = true;
            } catch {}
            priceAfterCall = vault.sharePrice();
        }
        (sent, got) = _ordersFromLogs(vm.getRecordedLogs());
        // Execute the orders.
        _nextBlocks(1);
    }

    function _ordersFromLogs(Vm.Log[] memory logs) internal view returns (uint256 sent, Order memory got) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != CORE_WRITER || logs[i].topics[0] != RAW_ACTION) continue;
            if (address(uint160(uint256(logs[i].topics[1]))) != address(vault)) continue;
            bytes memory data = abi.decode(logs[i].data, (bytes));
            if (_kind(data) != HLConstants.LIMIT_ORDER_ACTION) continue;
            sent++;
            got = _decodeOrder(data);
        }
    }

    function _kind(bytes memory data) internal pure returns (uint24) {
        return (uint24(uint8(data[1])) << 16) | (uint24(uint8(data[2])) << 8) | uint24(uint8(data[3]));
    }

    function _decodeOrder(bytes memory data) internal pure returns (Order memory o) {
        bytes memory args = new bytes(data.length - 4);
        for (uint256 j = 0; j < args.length; j++) {
            args[j] = data[j + 4];
        }
        (o.asset, o.isBuy, o.px, o.sz, o.reduceOnly, o.tif,) =
            abi.decode(args, (uint32, bool, uint64, uint64, bool, uint8, uint128));
    }

    function _cap() internal view returns (bool known, uint256 cap) {
        try vault.netAssets() returns (int256 nav) {
            known = true;
            cap = nav > 0 ? uint256(nav) * vault.maxOrderNotionalBps() / BPS : 0;
        } catch {}
    }

    /// @dev Oracle price as 1e8 × USD (HYPE has 2 size decimals: raw × 10^4).
    function _oracleE8() internal view returns (uint256) {
        return uint256(oracleRaw) * 1e4;
    }

    function _inBand(uint64 px, uint256 bandBps) internal view returns (bool) {
        uint256 oracle = _oracleE8();
        return px >= oracle * (BPS - bandBps) / BPS && px <= oracle * (BPS + bandBps) / BPS;
    }

    function _nextBlocks(uint256 count) internal {
        for (uint256 i = 0; i < count; i++) {
            MockCoreDepositWallet(HLConstants.CORE_DEPOSIT_WALLET).flush();
            CoreSimulatorLib.nextBlock();
        }
    }
}

contract StrictInvariantTest is VaultTestBase {
    StrictHandler internal handler;
    OpenVault internal vault;

    /// @dev Platform fee on order notional for this campaign; a subclass runs it with the fee on.
    function _tradeFeeBps() internal pure virtual returns (uint16) {
        return 0;
    }

    function setUp() public override {
        super.setUp();
        if (_tradeFeeBps() > 0) {
            vm.prank(owner);
            factory.setPlatformTradeFee(_tradeFeeBps());
        }
        vault = _createVault(TradingMode.Strict);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 5);
        handler = new StrictHandler(vault, leader, alice);

        bytes4[] memory selectors = new bytes4[](7);
        selectors[0] = StrictHandler.placeOrder.selector;
        selectors[1] = StrictHandler.placeOrder.selector;
        selectors[2] = StrictHandler.outsiderOrder.selector;
        selectors[3] = StrictHandler.moveOracle.selector;
        selectors[4] = StrictHandler.deposit.selector;
        selectors[5] = StrictHandler.stop.selector;
        selectors[6] = StrictHandler.emergencyClose.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
        targetContract(address(handler));
    }

    /// @notice The handler reaches both outcomes: some random orders go through, some are refused.
    function test_handlerSendsAndRefusesOrders() public {
        for (uint256 i = 0; i < 40; i++) {
            handler.placeOrder(i, uint256(keccak256(abi.encode(i))), uint256(keccak256(abi.encode(i, 1))), i);
        }
        assertGt(handler.ordersSent(), 0);
        assertGt(handler.ordersRefused(), 0);
        assertFalse(handler.ruleBreakingOrderSent());
        assertFalse(handler.validOrderRefused());
    }

    /// @notice The emergency path: anyone takes contract-sized closing steps within the band.
    function test_handlerReachesEmergencyCloses() public {
        handler.placeOrder(0, 25e8, 10e8, 2); // an in-band IOC buy of 10 HYPE
        for (uint256 seed = 0; !vault.emergency(); seed++) {
            handler.stop(seed);
        }
        for (uint256 i = 0; i < 20; i++) {
            handler.emergencyClose(uint256(keccak256(abi.encode(i))));
        }
        assertGt(handler.emergencyOrders(), 0);
        assertFalse(handler.emergencyRuleBroken());
    }

    /// @notice Strict mode: every order that reached CoreWriter came from the leader, was on a listed market, within
    ///         priceBandBps of the oracle and (unless reduce-only) under maxOrderNotionalBps of NAV, exactly as asked;
    ///         orders breaking any rule never reach it.
    function invariant_strictOrdersFollowTheRules() public view {
        assertFalse(handler.ruleBreakingOrderSent(), "an order outside the rules reached CoreWriter");
    }

    /// @notice Strict mode: an order that meets every rule is never refused.
    function invariant_validStrictOrdersGoThrough() public view {
        assertFalse(handler.validOrderRefused(), "a valid order was refused");
    }

    /// @notice In an emergency the only orders anyone can send are reduce-only IOC within 5% of the oracle.
    function invariant_emergencyOrdersReduceOnlyNearOracle() public view {
        assertFalse(handler.emergencyRuleBroken(), "an emergency order broke the reduce-only / 5% rule");
    }

    /// @notice Each sent order mints the FeeRouter exactly the platform trade fee in shares, a refused one nothing.
    function invariant_tradeFeeMatchesNotional() public view {
        assertFalse(handler.tradeFeeWrong(), "trade fee shares differ from the fee on the order's notional");
    }
}

/// @notice The same campaign with the platform trade fee at its cap: the fee never changes which orders pass.
contract StrictInvariantWithTradeFeeTest is StrictInvariantTest {
    function _tradeFeeBps() internal pure override returns (uint16) {
        return 10;
    }
}
